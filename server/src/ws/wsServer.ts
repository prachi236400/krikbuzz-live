import type http from 'node:http';
import { URL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { env } from '../config/env.js';
import { isClientOriginAllowed, parseClientOrigins } from '../config/origin.js';
import { Ball, type IBall } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { RedisPubSub } from './redisPubSub.js';
import type { SerializedInningsSummary } from '../services/inningsSummaryService.js';
import {
  serializeBall,
  serializeMatch,
  type BallBroadcastPayload,
} from '../services/matchService.js';

export type SerializedBallMessage = ReturnType<typeof serializeBall>;

export type WsOutboundMessage =
  | BallBroadcastPayload
  | SerializedBallMessage
  | { type: 'snapshot'; matchId: string; match: ReturnType<typeof serializeMatch>; replaying: boolean }
  | { type: 'replay_complete'; matchId: string; lastSeq: number; replayedCount: number }
  | { type: 'commentary'; matchId: string; seq: number; commentary: string; status: string }
  | { type: 'innings_summary'; matchId: string; summary: SerializedInningsSummary }
  | { type: 'chat'; matchId: string; message: Record<string, unknown> }
  | {
      type: 'leaderboard';
      matchId: string;
      entries: Array<Record<string, unknown>>;
      scoredOver?: { innings: number; over: number; actualRuns: number; actualBucket: string };
    }
  | { type: 'pong'; timestamp: string }
  | { type: 'error'; error: string; code: string };

interface ClientState {
  socket: WebSocket;
  matchId: string;
  replaying: boolean;
  catchUpRequired: boolean;
  lastSentSeq: number;
  queue: WsOutboundMessage[];
  isAlive: boolean;
}

export interface MatchWebSocketHubOptions {
  redisUrl?: string;
  /**
   * Optional hook invoked strictly during replay (after reading the MongoDB history
   * and before draining the buffered live queue). Used by automated tests to
   * deterministically inject live deliveries inside the replay-vs-live race window.
   */
  onBeforeDrainQueue?: (info: { matchId: string; since: number; dbLastSeq: number }) => Promise<void>;
}

const REPLAY_BATCH_SIZE = 500;
const HEARTBEAT_INTERVAL_MS = 30000;

export class MatchWebSocketHub {
  private readonly wss: WebSocketServer;
  private readonly clientsByMatch = new Map<string, Set<ClientState>>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly options: MatchWebSocketHubOptions;
  private readonly redis: RedisPubSub | null;
  private readonly remoteBallQueues = new Map<string, Promise<void>>();

  constructor(server: http.Server, options: MatchWebSocketHubOptions = {}) {
    this.options = options;
    const redisUrl = options.redisUrl ?? env.REDIS_URL;
    this.redis = redisUrl
      ? new RedisPubSub(
          redisUrl,
          (matchId, payload) => this.receiveRedisMessage(matchId, payload),
          () => void this.catchUpConnectedClients()
        )
      : null;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      } catch {
        socket.destroy();
        return;
      }

      if (parsedUrl.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const allowedOrigins = parseClientOrigins(env.CLIENT_ORIGIN);
      if (!isClientOriginAllowed(request.headers.origin, allowedOrigins, env.NODE_ENV)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const matchId = (parsedUrl.searchParams.get('matchId') ?? env.DEMO_MATCH_ID).trim();
      const rawSince = parsedUrl.searchParams.get('since');
      const parsedSince = rawSince !== null && rawSince.trim() !== '' ? Number(rawSince) : 0;
      const since = Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : 0;

      this.wss.handleUpgrade(request, socket, head, (ws) => {
        void this.handleConnection(ws, matchId, since);
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const clients of Array.from(this.clientsByMatch.values())) {
        for (const client of Array.from(clients)) {
          if (!client.isAlive) {
            try {
              client.socket.terminate();
            } catch {
              // ignore terminate errors on already-closed sockets
            }
            this.removeClient(client);
            continue;
          }
          client.isAlive = false;
          if (client.socket.readyState === WebSocket.OPEN) {
            try {
              client.socket.ping();
            } catch {
              this.removeClient(client);
            }
          } else {
            this.removeClient(client);
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  public close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const clients of Array.from(this.clientsByMatch.values())) {
      for (const client of Array.from(clients)) {
        try {
          client.socket.close(1001, 'Server shutting down');
        } catch {
          // ignore
        }
      }
    }
    this.clientsByMatch.clear();
    this.redis?.close();
    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  public getClientCount(matchId?: string): number {
    if (matchId) return this.clientsByMatch.get(matchId)?.size ?? 0;
    let total = 0;
    for (const set of this.clientsByMatch.values()) {
      total += set.size;
    }
    return total;
  }

  public broadcastBall(matchId: string, payload: BallBroadcastPayload): void {
    this.broadcastBallLocally(matchId, payload);
    this.redis?.publish(matchId, payload);
  }

  public isRedisReady(): boolean {
    return this.redis?.isReady ?? false;
  }

  private broadcastBallLocally(matchId: string, payload: BallBroadcastPayload): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients) return;

    // Iterate over a snapshot so removing a disconnected client never disrupts delivery to others
    for (const client of Array.from(clients)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.replaying) {
        client.queue.push(payload);
        continue;
      }
      this.sendBallIfNew(client, payload);
    }
  }

  public broadcast(matchId: string, payload: WsOutboundMessage): void {
    if (payload.type === 'ball') {
      this.broadcastBall(matchId, payload as BallBroadcastPayload);
      return;
    }
    this.broadcastMessageLocally(matchId, payload);
    this.redis?.publish(matchId, payload);
  }

  private broadcastMessageLocally(matchId: string, payload: WsOutboundMessage): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients) return;

    for (const client of Array.from(clients)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.replaying) {
        client.queue.push(payload);
        continue;
      }
      this.safeSend(client, payload);
    }
  }

  private receiveRedisMessage(matchId: string, payload: Record<string, unknown>): void {
    if (payload.matchId !== matchId || typeof payload.type !== 'string') return;
    if (payload.type === 'ball') {
      if (!Number.isInteger(payload.seq) || (payload.seq as number) < 1) return;
      const ball = payload as unknown as BallBroadcastPayload;
      const previous = this.remoteBallQueues.get(matchId) ?? Promise.resolve();
      const current = previous
        .catch((error) => {
          console.error(`Earlier Redis ball delivery failed for match '${matchId}':`, error);
        })
        .then(() => this.broadcastRemoteBall(matchId, ball));
      this.remoteBallQueues.set(matchId, current);
      void current
        .catch((error) => {
          console.error(`Redis ball delivery failed for match '${matchId}':`, error);
        })
        .finally(() => {
          if (this.remoteBallQueues.get(matchId) === current) {
            this.remoteBallQueues.delete(matchId);
          }
        });
      return;
    }
    this.broadcastMessageLocally(matchId, payload as unknown as WsOutboundMessage);
  }

  private async broadcastRemoteBall(matchId: string, payload: BallBroadcastPayload): Promise<void> {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients) return;

    for (const client of Array.from(clients)) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.replaying) {
        client.queue.push(payload);
        continue;
      }
      if (payload.seq > client.lastSentSeq + 1) {
        await this.catchUpClient(client);
      }
      this.sendBallIfNew(client, payload);
    }
  }

  private async catchUpConnectedClients(): Promise<void> {
    for (const clients of Array.from(this.clientsByMatch.values())) {
      await Promise.all(
        Array.from(clients, (client) => {
          if (client.replaying) {
            client.catchUpRequired = true;
            return Promise.resolve();
          }
          return this.catchUpClient(client);
        })
      );
    }
  }

  private async catchUpClient(client: ClientState): Promise<void> {
    if (client.replaying || client.socket.readyState !== WebSocket.OPEN) return;
    client.replaying = true;
    try {
      do {
        client.catchUpRequired = false;
        await this.replayFromDatabase(client, client.lastSentSeq);
        while (client.queue.length > 0 && client.socket.readyState === WebSocket.OPEN) {
          const queued = client.queue.splice(0);
          const balls = queued
            .filter((msg): msg is BallBroadcastPayload => msg.type === 'ball')
            .sort((a, b) => a.seq - b.seq);
          const otherMessages = queued.filter((msg) => msg.type !== 'ball');

          for (const ball of balls) {
            if (ball.seq > client.lastSentSeq + 1) {
              await this.replayFromDatabase(client, client.lastSentSeq);
            }
            this.sendBallIfNew(client, ball);
          }
          for (const message of otherMessages) {
            this.safeSend(client, message);
          }
        }
      } while (client.catchUpRequired && client.socket.readyState === WebSocket.OPEN);
    } catch (error) {
      console.error(`WebSocket live catch-up failed for '${client.matchId}':`, error);
    } finally {
      client.replaying = false;
    }
  }

  private async handleConnection(ws: WebSocket, matchId: string, since: number): Promise<void> {
    const client: ClientState = {
      socket: ws,
      matchId,
      replaying: true,
      catchUpRequired: false,
      lastSentSeq: since,
      queue: [],
      isAlive: true,
    };

    // Register client in replaying mode BEFORE any await so no live delivery can slip into a gap
    this.addClient(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      try {
        const text = data.toString();
        const parsed = JSON.parse(text) as { type?: string };
        if (parsed.type === 'ping') {
          this.safeSend(client, { type: 'pong', timestamp: new Date().toISOString() });
        }
      } catch {
        this.safeSend(client, {
          type: 'error',
          error: 'Invalid WebSocket message format',
          code: 'INVALID_MESSAGE',
        });
      }
    });

    ws.on('close', () => {
      client.replaying = false;
      client.queue.length = 0;
      this.removeClient(client);
    });

    ws.on('error', () => {
      client.replaying = false;
      client.queue.length = 0;
      this.removeClient(client);
    });

    try {
      const match = await Match.findOne({ matchId });
      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      if (!match) {
        this.safeSend(client, {
          type: 'error',
          error: `Match '${matchId}' not found`,
          code: 'MATCH_NOT_FOUND',
        });
        ws.close(1008, 'Match not found');
        this.removeClient(client);
        return;
      }

      this.safeSend(client, {
        type: 'snapshot',
        matchId,
        match: serializeMatch(match),
        replaying: true,
      });

      // Step 1: Paginated ordered replay from MongoDB for every ball with seq > since
      let replayedCount = await this.replayFromDatabase(client, since);

      // Optional deterministic test hook to simulate live arrivals inside the race window
      if (this.options.onBeforeDrainQueue && ws.readyState === WebSocket.OPEN) {
        await this.options.onBeforeDrainQueue({
          matchId,
          since,
          dbLastSeq: client.lastSentSeq,
        });
      }

      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      // Step 2: Check for any gap between DB cursor and the earliest queued live ball
      const queuedBalls = client.queue
        .filter((msg): msg is BallBroadcastPayload => msg.type === 'ball')
        .sort((a, b) => a.seq - b.seq);
      const nonBallMessages = client.queue.filter((msg) => msg.type !== 'ball');
      client.queue.length = 0;

      if (queuedBalls.length > 0 && queuedBalls[0].seq > client.lastSentSeq + 1) {
        // Fill any unexpected gap from MongoDB before draining live queue
        replayedCount += await this.replayFromDatabase(client, client.lastSentSeq);
        // Any additional live balls that arrived while filling the gap are now in client.queue
        while (client.queue.length > 0) {
          const extra = client.queue.shift()!;
          if (extra.type === 'ball') {
            queuedBalls.push(extra as BallBroadcastPayload);
          } else {
            nonBallMessages.push(extra);
          }
        }
        queuedBalls.sort((a, b) => a.seq - b.seq);
      }

      // Step 3: Drain buffered balls strictly in ascending seq order without duplicates.
      // Because safeSend is synchronous, finishing this drain and flipping replaying=false
      // happens in a single JS event-loop tick with no possibility of interleaving broadcasts.
      for (const ball of queuedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (this.sendBallIfNew(client, ball)) {
          replayedCount += 1;
        }
      }

      for (const msg of nonBallMessages) {
        if (ws.readyState !== WebSocket.OPEN) break;
        this.safeSend(client, msg);
      }

      client.replaying = false;
      if (client.catchUpRequired) {
        client.catchUpRequired = false;
        await this.catchUpClient(client);
      }

      if (ws.readyState === WebSocket.OPEN) {
        this.safeSend(client, {
          type: 'replay_complete',
          matchId,
          lastSeq: client.lastSentSeq,
          replayedCount,
        });
      }
    } catch (err) {
      console.error(`WebSocket replay error for match '${matchId}':`, err);
      this.safeSend(client, {
        type: 'error',
        error: 'Failed to replay missed balls',
        code: 'REPLAY_FAILED',
      });
      try {
        ws.close(1011, 'Replay failed');
      } catch {
        // ignore
      }
      this.removeClient(client);
    }
  }

  private async replayFromDatabase(client: ClientState, startAfterSeq: number): Promise<number> {
    let replayedCount = 0;
    let cursor = startAfterSeq;

    while (client.socket.readyState === WebSocket.OPEN) {
      const batch = await Ball.find({ matchId: client.matchId, seq: { $gt: cursor } })
        .sort({ seq: 1 })
        .limit(REPLAY_BATCH_SIZE)
        .lean();

      if (batch.length === 0) break;

      for (const rawBall of batch) {
        if (client.socket.readyState !== WebSocket.OPEN) break;
        const serialized = serializeBall(rawBall as unknown as IBall);
        if (serialized.seq > client.lastSentSeq) {
          const sent = this.safeSend(client, serialized);
          if (sent) {
            client.lastSentSeq = serialized.seq;
            replayedCount += 1;
          }
        }
        cursor = Math.max(cursor, serialized.seq);
      }

      if (batch.length < REPLAY_BATCH_SIZE) break;
    }

    return replayedCount;
  }

  private sendBallIfNew(client: ClientState, payload: BallBroadcastPayload): boolean {
    if (payload.seq <= client.lastSentSeq) {
      return false;
    }
    const sent = this.safeSend(client, payload);
    if (sent) {
      client.lastSentSeq = payload.seq;
    }
    return sent;
  }

  private safeSend(client: ClientState, payload: WsOutboundMessage): boolean {
    if (client.socket.readyState !== WebSocket.OPEN) {
      this.removeClient(client);
      return false;
    }
    try {
      client.socket.send(JSON.stringify(payload));
      return true;
    } catch {
      this.removeClient(client);
      try {
        client.socket.terminate();
      } catch {
        // ignore
      }
      return false;
    }
  }

  private addClient(client: ClientState): void {
    let set = this.clientsByMatch.get(client.matchId);
    if (!set) {
      set = new Set<ClientState>();
      this.clientsByMatch.set(client.matchId, set);
    }
    set.add(client);
  }

  private removeClient(client: ClientState): void {
    const set = this.clientsByMatch.get(client.matchId);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      this.clientsByMatch.delete(client.matchId);
    }
  }
}
