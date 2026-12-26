import http from 'node:http';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { enqueueBallCommentary } from './services/commentaryQueue.js';
import { setSimulatorHooks } from './services/matchService.js';
import { scoreCompletedOver } from './services/predictionService.js';
import { seedDatabase } from './services/seed.js';
import { startSimulator, stopSimulator } from './services/simulator.js';
import { MatchWebSocketHub } from './ws/wsServer.js';

async function bootstrap(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  console.log(`MongoDB connected: ${env.MONGODB_URI}`);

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

  setSimulatorHooks({
    onBallCreated: (payload) => {
      wsHub.broadcastBall(payload.matchId, payload);
    },
    onOverCompleted: async (matchId, completedOver) => {
      const summary = await scoreCompletedOver(
        matchId,
        completedOver.cycle,
        completedOver.innings,
        completedOver.over
      );
      if (summary.scoredCount > 0) {
        wsHub.broadcast(matchId, {
          type: 'leaderboard',
          matchId,
          entries: summary.leaderboard,
          scoredOver: {
            innings: summary.innings,
            over: summary.over,
            actualRuns: summary.actualRuns,
            actualBucket: summary.actualBucket,
          },
        });
      }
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

  if (env.SIMULATOR_ENABLED) {
    startSimulator(env.DEMO_MATCH_ID, env.SIMULATOR_INTERVAL_MS);
  }

  server.listen(env.PORT, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`);
    console.log(`WebSocket endpoint ready at ws://localhost:${env.PORT}/ws?matchId=${env.DEMO_MATCH_ID}&since=0`);
  });

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    stopSimulator();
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
