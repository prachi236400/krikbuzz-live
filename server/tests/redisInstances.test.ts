import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { createClient } from 'redis';
import { WebSocket } from 'ws';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { ensureDemoMatch } from '../src/services/matchService.js';

const redisTestUrl = process.env.REDIS_TEST_URL ?? '';
const matchId = `redis-integration-${process.pid}-${Date.now()}`;
const harnessPath = fileURLToPath(new URL('./redisInstanceHarness.ts', import.meta.url));

interface Instance {
  child: ChildProcess;
  port: number;
}

interface BallClient {
  ws: WebSocket;
  balls: Array<{ type: string; seq: number }>;
  waitForMessage: (type: string) => Promise<void>;
  waitForBallCount: (count: number) => Promise<void>;
  close: () => Promise<void>;
}

async function startInstance(): Promise<Instance> {
  const child = spawn(process.execPath, ['--import', 'tsx', harnessPath], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      MONGODB_URI: env.MONGODB_TEST_URI,
      REDIS_URL: redisTestUrl,
      REDIS_TEST_MATCH_ID: matchId,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    output += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    output += chunk;
  });

  const startedAt = Date.now();
  while (Date.now() - startedAt < 15_000) {
    const ready = output.match(/REDIS_TEST_READY:(\d+)/);
    if (ready) return { child, port: Number(ready[1]) };
    if (child.exitCode !== null) throw new Error(`Redis test instance exited: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill();
  throw new Error(`Redis test instance startup timed out: ${output}`);
}

async function waitForRedis(port: number, expectedReady = true): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 10_000) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ready`);
      const body = (await response.json()) as { redisReady: boolean };
      if (body.redisReady === expectedReady) return;
    } catch {
      // The test process may be checking while the child finishes binding.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Redis Pub/Sub did not become ready on test instance port ${port}.`);
}

async function killRedisConnections(type: 'NORMAL' | 'PUBSUB'): Promise<void> {
  const client = createClient({ url: redisTestUrl });
  client.on('error', () => {});
  await client.connect();
  await client.sendCommand(['CLIENT', 'KILL', 'TYPE', type, 'SKIPME', 'YES']);
  await client.quit();
}

async function openClient(port: number, since = 0): Promise<BallClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${matchId}&since=${since}`);
  const balls: Array<{ type: string; seq: number }> = [];
  const messages: Array<Record<string, unknown>> = [];
  const waiters = new Set<() => void>();
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString()) as Record<string, unknown>;
    messages.push(message);
    if (message.type === 'ball') balls.push(message as { type: string; seq: number });
    for (const waiter of waiters) waiter();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  const waitFor = (predicate: (message: Record<string, unknown>) => boolean) =>
    new Promise<void>((resolve, reject) => {
      if (messages.some(predicate)) return resolve();
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error('Timed out waiting for Redis-backed WebSocket delivery.'));
      }, 5000);
      const check = () => {
        if (!messages.some(predicate)) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
    });

  return {
    ws,
    balls,
    waitForMessage: (type) => waitFor((message) => message.type === type),
    waitForBallCount: (count) => waitFor(() => balls.length >= count),
    close: async () => {
      if (ws.readyState === WebSocket.CLOSED) return;
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    },
  };
}

async function simulate(port: number, runsOffBat: number): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}/simulate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runsOffBat }),
  });
  assert.equal(response.status, 200, await response.text());
}

async function stopInstance(instance: Instance): Promise<void> {
  if (instance.child.exitCode !== null) return;
  const exited = once(instance.child, 'exit');
  instance.child.kill('SIGTERM');
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  if (instance.child.exitCode === null) instance.child.kill('SIGKILL');
}

describe(
  'Redis Pub/Sub across independent Node.js instances',
  { skip: !redisTestUrl || 'Set REDIS_TEST_URL to a disposable Redis instance to run this integration test.' },
  () => {
    let first: Instance;
    let second: Instance;

    before(async () => {
      await connectDatabase(env.MONGODB_TEST_URI);
      await Ball.deleteMany({ matchId });
      await Match.deleteMany({ matchId });
      await ensureDemoMatch(matchId);
      first = await startInstance();
      second = await startInstance();
      await Promise.all([waitForRedis(first.port), waitForRedis(second.port)]);
    });

    after(async () => {
      if (first) await stopInstance(first);
      if (second) await stopInstance(second);
      await Ball.deleteMany({ matchId });
      await Match.deleteMany({ matchId });
      await disconnectDatabase();
    });

    it('fans out ordered balls across processes and recovers publisher, subscriber, and client reconnects', async () => {
      const firstClient = await openClient(first.port);
      let secondClient = await openClient(second.port);
      try {
        await Promise.all([
          firstClient.waitForMessage('replay_complete'),
          secondClient.waitForMessage('replay_complete'),
        ]);
        for (let seq = 1; seq <= 4; seq++) {
          await simulate(first.port, seq % 4);
          await Promise.all([
            firstClient.waitForBallCount(seq),
            secondClient.waitForBallCount(seq),
          ]);
        }

        assert.deepEqual(firstClient.balls.map((ball) => ball.seq), [1, 2, 3, 4]);
        assert.deepEqual(secondClient.balls.map((ball) => ball.seq), [1, 2, 3, 4]);

        await killRedisConnections('NORMAL');
        await Promise.all([waitForRedis(first.port, false), waitForRedis(second.port, false)]);
        await simulate(first.port, 1);
        await simulate(first.port, 2);
        await Promise.all([waitForRedis(first.port), waitForRedis(second.port)]);
        await Promise.all([
          firstClient.waitForBallCount(6),
          secondClient.waitForBallCount(6),
        ]);

        await killRedisConnections('PUBSUB');
        await Promise.all([waitForRedis(first.port, false), waitForRedis(second.port, false)]);
        await simulate(first.port, 3);
        await Promise.all([waitForRedis(first.port), waitForRedis(second.port)]);
        await Promise.all([
          firstClient.waitForBallCount(7),
          secondClient.waitForBallCount(7),
        ]);

        await secondClient.close();
        await simulate(first.port, 1);
        await simulate(first.port, 2);

        secondClient = await openClient(second.port, 7);
        await secondClient.waitForMessage('replay_complete');
        assert.deepEqual(secondClient.balls.map((ball) => ball.seq), [8, 9]);

        await simulate(first.port, 3);
        await Promise.all([
          firstClient.waitForBallCount(10),
          secondClient.waitForBallCount(3),
        ]);
        await new Promise((resolve) => setTimeout(resolve, 200));

        assert.deepEqual(firstClient.balls.map((ball) => ball.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.deepEqual(secondClient.balls.map((ball) => ball.seq), [8, 9, 10]);
        for (const client of [firstClient, secondClient]) {
          assert.ok(client.balls.every((ball) => ball.type === 'ball'));
          assert.equal(new Set(client.balls.map((ball) => ball.seq)).size, client.balls.length);
        }
      } finally {
        await firstClient.close();
        await secondClient.close();
      }
    });
  }
);
