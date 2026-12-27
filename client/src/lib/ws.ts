import type {
  BallEvent,
  ChatMessageItem,
  LeaderboardEntry,
  MatchInningsSummary,
  MatchState,
  WsConnectionStatus,
} from '../types';
import {
  buildMatchWebSocketUrl,
  getConfiguredWebSocketUrl,
  isProductionBuild,
} from './backendUrls';

export interface MatchWsCallbacks {
  onStatusChange: (status: WsConnectionStatus) => void;
  onSnapshot: (match: MatchState) => void;
  onBall: (ball: BallEvent) => void;
  onCommentary: (event: { seq: number; commentary: string; status: string }) => void;
  onChat: (message: ChatMessageItem) => void;
  onLeaderboard: (
    entries: LeaderboardEntry[],
    scoredOver?: { innings: number; over: number; actualRuns: number; actualBucket: string }
  ) => void;
  onInningsSummary: (summary: MatchInningsSummary) => void;
  onError: (message: string) => void;
}

export class MatchWebSocketClient {
  private ws: WebSocket | null = null;
  private lastSeq = 0;
  private stopped = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private stableConnectionTimer: number | null = null;
  private readonly matchId: string;
  private readonly callbacks: MatchWsCallbacks;

  constructor(matchId: string, initialSince: number, callbacks: MatchWsCallbacks) {
    this.matchId = matchId;
    this.lastSeq = Math.max(0, initialSince);
    this.callbacks = callbacks;
  }

  public start(): void {
    this.stopped = false;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearStableConnectionTimer();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatusChange('offline');
  }

  public updateLastSeq(seq: number): void {
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  private buildUrl(): string {
    return buildMatchWebSocketUrl({
      configuredUrl: getConfiguredWebSocketUrl(),
      fallbackOrigin: window.location.origin,
      matchId: this.matchId,
      since: this.lastSeq,
      production: isProductionBuild(),
    });
  }

  private connect(): void {
    if (this.stopped) return;

    this.callbacks.onStatusChange(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

    const socket = new WebSocket(this.buildUrl());
    this.ws = socket;

    socket.onopen = () => {
      this.callbacks.onStatusChange('replaying');
    };

    socket.onmessage = (event) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      switch (data.type) {
        case 'snapshot':
          if (data.match) {
            this.callbacks.onSnapshot(data.match as MatchState);
          }
          break;
        case 'ball': {
          const ball = data as unknown as BallEvent;
          if (ball.seq > this.lastSeq) {
            this.lastSeq = ball.seq;
            this.callbacks.onBall(ball);
          }
          break;
        }
        case 'replay_complete':
          if (typeof data.lastSeq === 'number' && data.lastSeq > this.lastSeq) {
            this.lastSeq = data.lastSeq;
          }
          this.startStableConnectionTimer();
          this.callbacks.onStatusChange('live');
          break;
        case 'commentary':
          this.callbacks.onCommentary({
            seq: Number(data.seq),
            commentary: String(data.commentary ?? ''),
            status: String(data.status ?? 'ready'),
          });
          break;
        case 'innings_summary':
          if (data.summary && typeof data.summary === 'object') {
            this.callbacks.onInningsSummary(data.summary as MatchInningsSummary);
          }
          break;
        case 'chat':
          if (data.message) {
            this.callbacks.onChat(data.message as ChatMessageItem);
          }
          break;
        case 'leaderboard':
          if (Array.isArray(data.entries)) {
            this.callbacks.onLeaderboard(
              data.entries as LeaderboardEntry[],
              data.scoredOver as
                | { innings: number; over: number; actualRuns: number; actualBucket: string }
                | undefined
            );
          }
          break;
        case 'error':
          this.callbacks.onError(String(data.error ?? 'WebSocket error'));
          break;
        default:
          break;
      }
    };

    socket.onclose = () => {
      if (this.stopped) return;
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose handles reconnect cleanly
    };
  }

  private scheduleReconnect(): void {
    this.clearStableConnectionTimer();
    this.callbacks.onStatusChange('reconnecting');
    const delayMs = Math.min(10000, Math.round(1000 * Math.pow(1.6, this.reconnectAttempt)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private startStableConnectionTimer(): void {
    this.clearStableConnectionTimer();
    this.stableConnectionTimer = window.setTimeout(() => {
      this.reconnectAttempt = 0;
      this.stableConnectionTimer = null;
    }, 30000);
  }

  private clearStableConnectionTimer(): void {
    if (this.stableConnectionTimer !== null) {
      window.clearTimeout(this.stableConnectionTimer);
      this.stableConnectionTimer = null;
    }
  }
}
