import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import {
  ensureDemoMatch,
  generateNextBall,
  setSimulatorHooks,
} from '../src/services/matchService.js';
import {
  MatchWebSocketHub,
  type MatchWebSocketHubOptions,
} from '../src/ws/wsServer.js';

interface RecordedClient {
  ws: WebSocket;
  balls: Array<{ type: string; seq: number; [key: string]: unknown }>;
  allMessages: Array<Record<string, unknown>>;
  waitForBallCount: (target: number, timeoutMs?: number) => Promise<void>;
  waitForMessage: (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs?: number
  ) => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
}

const MATCH_ID = 'ws-test-match';

function assertStrictBallContractAndSequence(
  balls: Array<{ type: string; seq: number }>,
  expectedStartSeq: number,
  expectedEndSeq: number
): void {
  const expected: number[] = [];
  for (let s = expectedStartSeq; s <= expectedEndSeq; s++) {
    expected.push(s);
  }
  assert.equal(
    balls.length,
    expected.length,
    `Expected ${expected.length} balls (${expectedStartSeq}..${expectedEndSeq}), got ${balls.length}: [${balls.map((b) => b.seq).join(', ')}]`
  );
  for (let i = 0; i < balls.length; i++) {
    assert.equal(balls[i].type, 'ball', `Message at index ${i} must have type 'ball'`);
    assert.equal(
      typeof balls[i].seq,
      'number',
      `Message at index ${i} must have numeric seq`
    );
    assert.equal(
      Number.isInteger(balls[i].seq),
      true,
      `Message at index ${i} must have integer seq`
    );
    assert.equal(
      balls[i].seq,
      expected[i],
      `Expected seq ${expected[i]} at index ${i}, got ${balls[i].seq}`
    );
  }
}

async function openClient(
  port: number,
  matchId: string,
  since?: number | string
): Promise<RecordedClient> {
  const query =
    since === undefined
      ? `matchId=${encodeURIComponent(matchId)}`
      : `matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(String(since))}`;
  const url = `ws://127.0.0.1:${port}/ws?${query}`;
  const ws = new WebSocket(url);

  const balls: Array<{ type: string; seq: number; [key: string]: unknown }> = [];
  const allMessages: Array<Record<string, unknown>> = [];
  const listeners: Array<() => void> = [];

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  ws.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
    allMessages.push(parsed);
    if (parsed.type === 'ball') {
      balls.push(parsed as { type: string; seq: number; [key: string]: unknown });
    }
    notify();
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });

  const waitForBallCount = (target: number, timeoutMs = 4000) =>
    new Promise<void>((resolve, reject) => {
      if (balls.length >= target) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Timed out waiting for ${target} balls (received ${balls.length}: [${balls.map((b) => b.seq).join(', ')}])`
          )
        );
      }, timeoutMs);
      const check = () => {
        if (balls.length >= target) {
          cleanup();
          resolve();
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        const idx = listeners.indexOf(check);
        if (idx >= 0) listeners.splice(idx, 1);
      };
      listeners.push(check);
    });

  const waitForMessage = (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 4000
  ) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const existing = allMessages.find(predicate);
      if (existing) {
        resolve(existing);
        return;
      }
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for matching WebSocket message'));
      }, timeoutMs);
      const check = () => {
        const match = allMessages.find(predicate);
        if (match) {
          cleanup();
          resolve(match);
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        const idx = listeners.indexOf(check);
        if (idx >= 0) listeners.splice(idx, 1);
      };
      listeners.push(check);
    });

  const close = () =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.once('close', () => resolve());
      ws.close();
    });

  return { ws, balls, allMessages, waitForBallCount, waitForMessage, close };
}

async function startTestServer(options?: MatchWebSocketHubOptions) {
  const app = createApp();
  const server = http.createServer(app);
  const wsHub = new MatchWebSocketHub(server, options);
  setSimulatorHooks({
    onBallCreated: (payload) => {
      wsHub.broadcastBall(payload.matchId, payload);
    },
    onOverCompleted: undefined,
    onCommentaryRequested: undefined,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return { server, wsHub, port };
}

async function stopTestServer(server: http.Server, wsHub: MatchWebSocketHub) {
  await wsHub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('WebSocket gapless replay and live delivery', () => {
  before(async () => {
    await connectDatabase(env.MONGODB_TEST_URI);
  });

  beforeEach(async () => {
    await Ball.deleteMany({ matchId: MATCH_ID });
    await Match.deleteMany({ matchId: MATCH_ID });
    await ensureDemoMatch(MATCH_ID);
  });

  after(async () => {
    await Ball.deleteMany({ matchId: MATCH_ID });
    await Match.deleteMany({ matchId: MATCH_ID });
    await disconnectDatabase();
  });

  it('replays historical balls in ascending order and transitions seamlessly to live balls', async () => {
    const { server, wsHub, port } = await startTestServer();
    try {
      for (let i = 0; i < 5; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: i % 4 });
      }

      const clientAll = await openClient(port, MATCH_ID, 0);
      const clientPartial = await openClient(port, MATCH_ID, 2);

      await clientAll.waitForMessage((m) => m.type === 'replay_complete');
      await clientPartial.waitForMessage((m) => m.type === 'replay_complete');

      assertStrictBallContractAndSequence(clientAll.balls, 1, 5);
      assertStrictBallContractAndSequence(clientPartial.balls, 3, 5);

      // Now emit live deliveries 6..8
      for (let i = 0; i < 3; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 1 });
      }

      await clientAll.waitForBallCount(8);
      await clientPartial.waitForBallCount(6);

      assertStrictBallContractAndSequence(clientAll.balls, 1, 8);
      assertStrictBallContractAndSequence(clientPartial.balls, 3, 8);

      await clientAll.close();
      await clientPartial.close();
    } finally {
      await stopTestServer(server, wsHub);
    }
  });

  it('handles live balls arriving mid-replay without loss or duplicates (race window test)', async () => {
    let injectedDuringReplay = false;
    let liveClient!: RecordedClient;

    const { server, wsHub, port } = await startTestServer({
      onBeforeDrainQueue: async ({ since, dbLastSeq }) => {
        if (since === 2 && !injectedDuringReplay) {
          injectedDuringReplay = true;
          assert.equal(dbLastSeq, 5, 'Expected DB replay to finish at seq 5 before injection');

          // Inject live balls 6, 7, 8 WHILE the replaying client is paused mid-replay!
          const b6 = await generateNextBall(MATCH_ID, { runsOffBat: 4 });
          await generateNextBall(MATCH_ID, { runsOffBat: 1 });
          await generateNextBall(MATCH_ID, { runsOffBat: 6 });

          // Also re-broadcast seq 5 to confirm deduplication guard works
          wsHub.broadcastBall(MATCH_ID, {
            ...b6.ball,
            seq: 5,
            matchState: b6.match,
          });

          // Verify liveClient ALREADY received 6, 7, 8 immediately without being blocked by the replaying client!
          await liveClient.waitForBallCount(8);
          assertStrictBallContractAndSequence(liveClient.balls, 1, 8);
        }
      },
    });

    try {
      liveClient = await openClient(port, MATCH_ID, 0);
      await liveClient.waitForMessage((m) => m.type === 'replay_complete');

      // Generate initial balls 1..5
      for (let i = 0; i < 5; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 1 });
      }
      await liveClient.waitForBallCount(5);

      // Connect replayingClient at since=2 -> pauses after DB replay (3,4,5) while 6,7,8 arrive live
      const replayingClient = await openClient(port, MATCH_ID, 2);
      const replayDone = await replayingClient.waitForMessage((m) => m.type === 'replay_complete');
      assert.equal(injectedDuringReplay, true);
      assert.equal(replayDone.lastSeq, 8);

      // Verify replaying client got 3..8 with zero gaps and zero duplicates
      assertStrictBallContractAndSequence(replayingClient.balls, 3, 8);

      // Continue live deliveries 9..11 and ensure both clients stay in lockstep
      for (let i = 0; i < 3; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 2 });
      }
      await liveClient.waitForBallCount(11);
      await replayingClient.waitForBallCount(9);

      assertStrictBallContractAndSequence(liveClient.balls, 1, 11);
      assertStrictBallContractAndSequence(replayingClient.balls, 3, 11);

      await liveClient.close();
      await replayingClient.close();
    } finally {
      await stopTestServer(server, wsHub);
    }
  });

  it('fills unexpected sequence gap between DB replay and queued live ball', async () => {
    let injected = false;
    const { server, wsHub, port } = await startTestServer({
      onBeforeDrainQueue: async ({ dbLastSeq }) => {
        if (!injected && dbLastSeq === 3) {
          injected = true;
          // Persist ball 4 and ball 5 normally, but simulate ball 4's WS broadcast being missed
          // by only pushing ball 5 directly into the hub before drain!
          setSimulatorHooks({ onBallCreated: undefined });
          await generateNextBall(MATCH_ID, { runsOffBat: 1 }); // seq 4 persisted in DB only
          const b5 = await generateNextBall(MATCH_ID, { runsOffBat: 4 }); // seq 5 persisted in DB
          wsHub.broadcastBall(MATCH_ID, { ...b5.ball, matchState: b5.match });
          // Restore hook for subsequent live balls
          setSimulatorHooks({
            onBallCreated: (payload) => wsHub.broadcastBall(payload.matchId, payload),
          });
        }
      },
    });

    try {
      for (let i = 0; i < 3; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 1 });
      }

      const client = await openClient(port, MATCH_ID, 0);
      await client.waitForMessage((m) => m.type === 'replay_complete');
      assert.equal(injected, true);
      assertStrictBallContractAndSequence(client.balls, 1, 5);

      await generateNextBall(MATCH_ID, { runsOffBat: 6 });
      await client.waitForBallCount(6);
      assertStrictBallContractAndSequence(client.balls, 1, 6);

      await client.close();
    } finally {
      await stopTestServer(server, wsHub);
    }
  });

  it('handles multi-client disconnect, missed deliveries, reconnect, and abrupt drop without blocking others', async () => {
    const { server, wsHub, port } = await startTestServer();
    try {
      const steady = await openClient(port, MATCH_ID, 0);
      const flaky = await openClient(port, MATCH_ID, 0);
      const abrupt = await openClient(port, MATCH_ID, 0);

      await Promise.all([
        steady.waitForMessage((m) => m.type === 'replay_complete'),
        flaky.waitForMessage((m) => m.type === 'replay_complete'),
        abrupt.waitForMessage((m) => m.type === 'replay_complete'),
      ]);

      // Deliver balls 1..3 while all 3 clients are connected
      for (let i = 0; i < 3; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 1 });
      }
      await Promise.all([
        steady.waitForBallCount(3),
        flaky.waitForBallCount(3),
        abrupt.waitForBallCount(3),
      ]);

      const flakyLastSeq = flaky.balls[flaky.balls.length - 1].seq;
      assert.equal(flakyLastSeq, 3);

      // Cleanly disconnect flaky client AND abruptly terminate abrupt client
      await flaky.close();
      abrupt.ws.terminate();
      await delay(50);

      // Deliver balls 4..9 while flaky & abrupt are gone
      for (let i = 0; i < 6; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: i % 3 });
      }
      await steady.waitForBallCount(9);
      assertStrictBallContractAndSequence(steady.balls, 1, 9);

      // Flaky client reconnects with its last seen seq (3) while a third client joins at since=6
      const reconnected = await openClient(port, MATCH_ID, flakyLastSeq);
      const lateJoiner = await openClient(port, MATCH_ID, 6);

      await Promise.all([
        reconnected.waitForMessage((m) => m.type === 'replay_complete'),
        lateJoiner.waitForMessage((m) => m.type === 'replay_complete'),
      ]);

      assertStrictBallContractAndSequence(reconnected.balls, 4, 9);
      assertStrictBallContractAndSequence(lateJoiner.balls, 7, 9);

      // Live balls 10..12 must reach all active clients cleanly
      for (let i = 0; i < 3; i++) {
        await generateNextBall(MATCH_ID, { runsOffBat: 4 });
      }

      await Promise.all([
        steady.waitForBallCount(12),
        reconnected.waitForBallCount(9),
        lateJoiner.waitForBallCount(6),
      ]);

      assertStrictBallContractAndSequence(steady.balls, 1, 12);
      assertStrictBallContractAndSequence(reconnected.balls, 4, 12);
      assertStrictBallContractAndSequence(lateJoiner.balls, 7, 12);

      // Combined history of flaky (1..3) + reconnected (4..12) has zero gaps and zero duplicates
      assertStrictBallContractAndSequence([...flaky.balls, ...reconnected.balls], 1, 12);

      assert.equal(wsHub.getClientCount(MATCH_ID), 3);

      await steady.close();
      await reconnected.close();
      await lateJoiner.close();
      await delay(50);
      assert.equal(wsHub.getClientCount(MATCH_ID), 0);
    } finally {
      await stopTestServer(server, wsHub);
    }
  });

  it('handles unknown matchId, ping/pong, and invalid since parameters safely', async () => {
    const { server, wsHub, port } = await startTestServer();
    try {
      await generateNextBall(MATCH_ID, { runsOffBat: 1 });
      await generateNextBall(MATCH_ID, { runsOffBat: 2 });

      // Invalid since should safely default to 0
      const invalidSince = await openClient(port, MATCH_ID, 'not-a-number');
      await invalidSince.waitForMessage((m) => m.type === 'replay_complete');
      assertStrictBallContractAndSequence(invalidSince.balls, 1, 2);

      // Ping -> Pong
      invalidSince.ws.send(JSON.stringify({ type: 'ping' }));
      const pong = await invalidSince.waitForMessage((m) => m.type === 'pong');
      assert.equal(pong.type, 'pong');
      await invalidSince.close();

      // Unknown matchId returns error message and closes with 1008
      const missingClient = await openClient(port, 'does-not-exist', 0);
      const errMsg = await missingClient.waitForMessage((m) => m.type === 'error');
      assert.equal(errMsg.code, 'MATCH_NOT_FOUND');
      await missingClient.close();
    } finally {
      await stopTestServer(server, wsHub);
    }
  });

  it('keeps local WebSocket delivery working while configured Redis is unavailable', async () => {
    const { server, wsHub, port } = await startTestServer({
      redisUrl: 'redis://127.0.0.1:1',
    });
    let client: RecordedClient | undefined;
    try {
      client = await openClient(port, MATCH_ID, 0);
      await client.waitForMessage((message) => message.type === 'replay_complete');
      await generateNextBall(MATCH_ID, { runsOffBat: 2 });
      await client.waitForBallCount(1);

      assert.equal(wsHub.isRedisReady(), false);
      assertStrictBallContractAndSequence(client.balls, 1, 1);
    } finally {
      if (client) await client.close();
      await stopTestServer(server, wsHub);
    }
  });
});
