import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { env } from '../config/env.js';

const MATCH_ID = 'demo';
const CLIENT_COUNT = 50;
const DISCONNECT_COUNT = 10;
const FIRST_LIVE_BALLS = 8;
const OFFLINE_BALLS = 4;
const TIMEOUT_MS = 45000;

interface BallMessage {
  type: 'ball';
  seq: number;
  createdAt: string;
}

interface LoadClient {
  socket: WebSocket | null;
  sequences: number[];
  liveLatencies: number[];
  lastSeq: number;
  replayComplete: boolean;
  errors: string[];
}

function getLocalHttpUrl(): URL {
  const url = new URL(
    process.env.WS_LOAD_TEST_HTTP_URL ?? `http://127.0.0.1:${env.PORT}`
  );
  assert.ok(
    ['localhost', '127.0.0.1', '::1'].includes(url.hostname),
    'WebSocket load testing is restricted to a local server; deployed URLs are not allowed.'
  );
  assert.equal(url.protocol, 'http:', 'Use the local HTTP server URL.');
  return url;
}

async function getDemoLastSeq(baseUrl: URL): Promise<number> {
  const response = await fetch(new URL(`/api/matches/${MATCH_ID}`, baseUrl));
  assert.equal(response.status, 200, 'The local demo match must be available.');
  const body = (await response.json()) as { match?: { lastSeq?: unknown } };
  const lastSeq = body.match?.lastSeq;
  assert.ok(typeof lastSeq === 'number', 'Demo match response must include lastSeq.');
  return lastSeq;
}

function connectClient(client: LoadClient, baseUrl: URL, since: number): Promise<void> {
  const socketUrl = new URL('/ws', baseUrl);
  socketUrl.protocol = 'ws:';
  socketUrl.searchParams.set('matchId', MATCH_ID);
  socketUrl.searchParams.set('since', String(since));
  client.replayComplete = false;
  const socket = new WebSocket(socketUrl);
  client.socket = socket;

  return new Promise<void>((resolve, reject) => {
    let opened = false;
    let completed = false;
    const timeout = setTimeout(() => {
      reject(new Error('Timed out waiting for WebSocket replay_complete.'));
      socket.terminate();
    }, TIMEOUT_MS);

    const finish = () => {
      if (!opened || !completed) return;
      clearTimeout(timeout);
      resolve();
    };

    socket.on('open', () => {
      opened = true;
      finish();
    });
    socket.on('message', (raw) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        client.errors.push('Received malformed JSON.');
        return;
      }

      if (message.type === 'ball') {
        if (!Number.isInteger(message.seq)) {
          client.errors.push(`Ball has non-integer seq: ${String(message.seq)}`);
          return;
        }
        const seq = message.seq as number;
        if (seq <= client.lastSeq) {
          client.errors.push(`Non-increasing seq ${seq} after ${client.lastSeq}.`);
        }
        client.lastSeq = seq;
        client.sequences.push(seq);
        const latency = Date.now() - Date.parse(String(message.createdAt));
        if (!Number.isFinite(latency)) {
          client.errors.push(`Ball ${seq} has invalid createdAt.`);
        } else if (client.replayComplete) {
          client.liveLatencies.push(latency);
        }
      }

      if (message.type === 'replay_complete') {
        if (message.lastSeq !== client.lastSeq) {
          client.errors.push(
            `Replay cursor ${String(message.lastSeq)} does not match last ball ${client.lastSeq}.`
          );
        }
        client.replayComplete = true;
        completed = true;
        finish();
      }
      if (message.type === 'error') {
        client.errors.push(`Server error: ${String(message.error)}`);
      }
    });
    socket.on('error', (error) => {
      if (!opened) {
        clearTimeout(timeout);
        reject(error);
      } else {
        client.errors.push(`Socket error: ${error.message}`);
      }
    });
    socket.on('close', () => {
      if (!completed) {
        clearTimeout(timeout);
        reject(new Error('Socket closed before replay completed.'));
      }
    });
  });
}

async function waitForSeq(client: LoadClient, seq: number): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (client.lastSeq < seq) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for seq ${seq}; last received ${client.lastSeq}.`);
    }
    await delay(10);
  }
}

async function closeClient(client: LoadClient): Promise<void> {
  const socket = client.socket;
  if (!socket || socket.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
  client.socket = null;
}

function percentile(samples: number[], value: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(value * sorted.length) - 1)];
}

async function run(): Promise<void> {
  const baseUrl = getLocalHttpUrl();
  const healthResponse = await fetch(new URL('/api/health', baseUrl));
  assert.equal(healthResponse.status, 200, 'Local server health check failed.');
  const health = (await healthResponse.json()) as { service?: string; database?: string };
  assert.equal(health.service, 'krikbuzz-live', 'Refusing to load-test an unknown local service.');
  assert.equal(health.database, 'connected', 'The local server database must be connected.');

  const startSeq = await getDemoLastSeq(baseUrl);
  const clients: LoadClient[] = Array.from({ length: CLIENT_COUNT }, () => ({
    socket: null,
    sequences: [],
    liveLatencies: [],
    lastSeq: startSeq,
    replayComplete: false,
    errors: [],
  }));
  const disconnectedClients = clients.slice(CLIENT_COUNT - DISCONNECT_COUNT);

  try {
    await Promise.all(clients.map((client) => connectClient(client, baseUrl, startSeq)));
    const initialTarget = startSeq + FIRST_LIVE_BALLS;
    await Promise.all(clients.map((client) => waitForSeq(client, initialTarget)));

    await Promise.all(disconnectedClients.map(closeClient));
    const connectedClients = clients.slice(0, CLIENT_COUNT - DISCONNECT_COUNT);
    const offlineTarget = Math.max(...connectedClients.map((client) => client.lastSeq)) + OFFLINE_BALLS;
    await Promise.all(connectedClients.map((client) => waitForSeq(client, offlineTarget)));

    await Promise.all(
      disconnectedClients.map((client) => connectClient(client, baseUrl, client.lastSeq))
    );

    const currentTarget = await getDemoLastSeq(baseUrl);
    await Promise.all(clients.map((client) => waitForSeq(client, currentTarget + 1)));
    const finalTarget = await getDemoLastSeq(baseUrl);
    await Promise.all(clients.map((client) => waitForSeq(client, finalTarget)));

    const expectedSequences = Array.from(
      { length: finalTarget - startSeq },
      (_, index) => startSeq + index + 1
    );
    let totalMessages = 0;
    let missingMessages = 0;
    let duplicateMessages = 0;

    for (const [index, client] of clients.entries()) {
      assert.equal(client.errors.length, 0, `Client ${index + 1}: ${client.errors.join('; ')}`);
      const received = client.sequences.filter((seq) => seq > startSeq && seq <= finalTarget);
      totalMessages += received.length;
      const counts = new Map<number, number>();
      for (const seq of received) counts.set(seq, (counts.get(seq) ?? 0) + 1);
      for (const seq of expectedSequences) {
        const count = counts.get(seq) ?? 0;
        if (count === 0) missingMessages += 1;
        if (count > 1) duplicateMessages += count - 1;
      }
      assert.deepEqual(
        received,
        expectedSequences,
        `Client ${index + 1} did not receive a contiguous, duplicate-free sequence.`
      );
    }

    const latencySamples = clients.flatMap((client) => client.liveLatencies);
    assert.ok(latencySamples.length > 0, 'No live delivery latency samples were recorded.');
    const maxLatency = Math.max(...latencySamples);
    assert.ok(maxLatency < 1000, `Maximum live delivery latency was ${maxLatency}ms (limit: 1000ms).`);

    console.log(
      JSON.stringify(
        {
          target: 'local real server',
          httpUrl: baseUrl.origin,
          matchId: MATCH_ID,
          clients: CLIENT_COUNT,
          reconnectedClients: DISCONNECT_COUNT,
          sequenceRange: [startSeq + 1, finalTarget],
          totalMessages,
          missingMessages,
          duplicateMessages,
          liveLatencySamples: latencySamples.length,
          latencyMs: {
            p50: percentile(latencySamples, 0.5),
            p95: percentile(latencySamples, 0.95),
            maximum: maxLatency,
          },
        },
        null,
        2
      )
    );
  } finally {
    await Promise.all(clients.map(closeClient));
  }
}

run().catch((error: unknown) => {
  console.error('WebSocket load test failed:', error);
  process.exitCode = 1;
});
