import http from 'node:http';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { enqueueBallCommentary } from './services/commentaryQueue.js';
import {
  enqueueWicketPush,
  initializePushNotifications,
  recoverPendingWicketPushes,
} from './services/pushNotificationService.js';
import {
  enqueueInningsSummary,
  recoverPendingInningsSummaries,
} from './services/inningsSummaryService.js';
import { recoverPendingBallTransitions, setSimulatorHooks } from './services/matchService.js';
import {
  getPendingPredictionMatchIds,
  reconcilePendingPredictions,
} from './services/predictionService.js';
import { seedDatabase } from './services/seed.js';
import { startSimulator, stopSimulator } from './services/simulator.js';
import { MatchWebSocketHub } from './ws/wsServer.js';

async function bootstrap(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  console.log('MongoDB connected.');
  const pushEnabled = initializePushNotifications();
  console.log(`Browser wicket notifications ${pushEnabled ? 'enabled' : 'disabled'}`);

  const seedResult = await seedDatabase();
  console.log(`Seed ready (match=${seedResult.matchId}, admin=${seedResult.adminEmail})`);

  let wsHub!: MatchWebSocketHub;
  const app = createApp({
    onChatMessage: (matchId, message) => {
      wsHub.broadcast(matchId, { type: 'chat', matchId, message });
    },
  });
  const server = http.createServer(app);
  wsHub = new MatchWebSocketHub(server);

  const reconcileAndBroadcast = async (matchId: string): Promise<void> => {
    const result = await reconcilePendingPredictions(matchId);
    if (result.changedCount === 0) return;
    const scoredOver = result.settledOvers.find((over) => over.scoredCount > 0);
    wsHub.broadcast(matchId, {
      type: 'leaderboard',
      matchId,
      entries: result.leaderboard,
      ...(scoredOver
        ? {
            scoredOver: {
              innings: scoredOver.innings,
              over: scoredOver.over,
              actualRuns: scoredOver.actualRuns,
              actualBucket: scoredOver.actualBucket,
            },
          }
        : {}),
    });
  };

  const reconcileAllPending = async (): Promise<void> => {
    const matchIds = await getPendingPredictionMatchIds();
    for (const matchId of matchIds) {
      await reconcileAndBroadcast(matchId);
    }
  };

  setSimulatorHooks({
    onBallCreated: (payload) => {
      wsHub.broadcastBall(payload.matchId, payload);
    },
    onWicketPersisted: (matchId, seq) => {
      enqueueWicketPush(matchId, seq);
    },
    onOverCompleted: async (matchId) => {
      await reconcileAndBroadcast(matchId);
    },
    onInningsEnded: (matchId, cycle, innings) => {
      enqueueInningsSummary({ matchId, cycle, innings }, (summary) => {
        wsHub.broadcast(matchId, { type: 'innings_summary', matchId, summary });
      });
    },
    onCommentaryRequested: (ball) => {
      enqueueBallCommentary(ball, (event) => {
        wsHub.broadcast(event.matchId, {
          type: 'commentary',
          matchId: event.matchId,
          seq: event.seq,
          commentary: event.commentary,
          status: event.status,
        });
      });
    },
  });

  await recoverPendingBallTransitions();
  await reconcileAllPending().catch((err) => {
    console.error('Prediction reconciliation failed during startup:', err);
  });
  await recoverPendingInningsSummaries((summary) => {
    wsHub.broadcast(summary.matchId, {
      type: 'innings_summary',
      matchId: summary.matchId,
      summary,
    });
  }).catch((err) => {
    console.error('Innings summary recovery failed during startup:', err);
  });
  await recoverPendingWicketPushes().catch((err) => {
    console.error('Wicket push recovery failed during startup:', err);
  });
  const reconciliationTimer = setInterval(() => {
    void reconcileAllPending().catch((err) => {
      console.error('Prediction reconciliation failed:', err);
    });
  }, 30000);
  const pushRecoveryTimer = setInterval(() => {
    void recoverPendingWicketPushes().catch((err) => {
      console.error('Wicket push recovery failed:', err);
    });
  }, 30000);

  if (env.SIMULATOR_ENABLED) {
    startSimulator(env.DEMO_MATCH_ID, env.SIMULATOR_INTERVAL_MS);
  }

  server.listen(env.PORT, () => {
    console.log(`Krikbuzz Live server listening on port ${env.PORT}`);
    console.log(`WebSocket endpoint ready at /ws?matchId=${env.DEMO_MATCH_ID}&since=0`);
  });

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    stopSimulator();
    clearInterval(reconciliationTimer);
    clearInterval(pushRecoveryTimer);
    await wsHub.close();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
