import { env } from '../config/env.js';
import { Ball } from '../models/Ball.js';
import {
  buildFallbackCommentary,
  generateBallCommentary,
  type BallForCommentary,
  type CommentaryResult,
  type GeminiFailureReason,
} from './geminiService.js';

export type CommentaryReadyHandler = (event: {
  matchId: string;
  seq: number;
  commentary: string;
  status: 'ready' | 'failed';
}) => void;

export type CommentaryGenerator = typeof generateBallCommentary;
export type CommentaryPersister = (
  ball: BallForCommentary,
  commentary: string | null,
  status: 'ready' | 'failed'
) => Promise<void>;

interface CommentaryQueueItem {
  ball: BallForCommentary;
  onReady?: CommentaryReadyHandler;
  generate: CommentaryGenerator;
}

export interface CommentaryQueueOptions {
  maxQueueSize: number;
  requestIntervalMs: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
  generate?: CommentaryGenerator;
  persist?: CommentaryPersister;
  fallback?: (ball: BallForCommentary) => string;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

function log(event: string, fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ component: 'commentary_queue', event, ...fields }));
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

const persistCommentary: CommentaryPersister = async (ball, commentary, status) => {
  const result = await Ball.updateOne(
    { matchId: ball.matchId, seq: ball.seq },
    { $set: { commentary, commentaryStatus: status } }
  );
  if (result.matchedCount === 0) {
    throw new Error('Persisted ball was not found for commentary update.');
  }
};

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export class CommentaryQueue {
  private readonly queue: CommentaryQueueItem[] = [];
  private readonly idleWaiters: Array<() => void> = [];
  private readonly generateDefault: CommentaryGenerator;
  private readonly persist: CommentaryPersister;
  private readonly fallback: (ball: BallForCommentary) => string;
  private readonly now: () => number;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private readonly maxQueueSize: number;
  private readonly requestIntervalMs: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitCooldownMs: number;
  private workerRunning = false;
  private pendingFallbackWrites = 0;
  private lastRequestStartedAt: number | null = null;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;
  private circuitOpenReason: GeminiFailureReason | 'open' | null = null;

  constructor(options: CommentaryQueueOptions) {
    this.maxQueueSize = options.maxQueueSize;
    this.requestIntervalMs = options.requestIntervalMs;
    this.circuitFailureThreshold = options.circuitFailureThreshold;
    this.circuitCooldownMs = options.circuitCooldownMs;
    this.generateDefault = options.generate ?? generateBallCommentary;
    this.persist = options.persist ?? persistCommentary;
    this.fallback = options.fallback ?? buildFallbackCommentary;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? sleep;
  }

  public enqueue(
    ball: BallForCommentary,
    onReady?: CommentaryReadyHandler,
    generate: CommentaryGenerator = this.generateDefault
  ): void {
    if (this.queue.length >= this.maxQueueSize) {
      log('queue_overflow', {
        matchId: ball.matchId,
        seq: ball.seq,
        maxQueueSize: this.maxQueueSize,
        queueDepth: this.queue.length,
      });
      void this.persistFallback(ball, onReady, 'queue_full');
      return;
    }

    this.queue.push({ ball, onReady, generate });
    log('enqueued', {
      matchId: ball.matchId,
      seq: ball.seq,
      queueDepth: this.queue.length,
    });
    this.startWorker();
  }

  public waitForIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  public getState(): {
    active: boolean;
    queueDepth: number;
    consecutiveFailures: number;
    circuitOpenUntil: number;
    circuitOpenReason: GeminiFailureReason | 'open' | null;
  } {
    return {
      active: this.workerRunning,
      queueDepth: this.queue.length,
      consecutiveFailures: this.consecutiveFailures,
      circuitOpenUntil: this.circuitOpenUntil,
      circuitOpenReason: this.circuitOpenReason,
    };
  }

  private startWorker(): void {
    if (this.workerRunning) return;
    this.workerRunning = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        await this.process(item);
      }
    } catch (error) {
      log('worker_error', { errorType: getErrorType(error) });
    } finally {
      this.workerRunning = false;
      if (this.queue.length > 0) this.startWorker();
      this.resolveIdleWaiters();
    }
  }

  private async process(item: CommentaryQueueItem): Promise<void> {
    const { ball, onReady } = item;
    const circuitWaitMs = this.circuitOpenUntil - this.now();
    if (circuitWaitMs > 0 || this.circuitOpenUntil === Number.POSITIVE_INFINITY) {
      await this.persistFallback(ball, onReady, 'circuit_open');
      return;
    }
    if (this.circuitOpenUntil !== 0) {
      this.circuitOpenUntil = 0;
      this.circuitOpenReason = null;
      this.consecutiveFailures = 0;
      log('circuit_half_open', { matchId: ball.matchId, seq: ball.seq });
    }

    const pacingWaitMs =
      this.lastRequestStartedAt === null
        ? 0
        : Math.max(0, this.lastRequestStartedAt + this.requestIntervalMs - this.now());
    if (pacingWaitMs > 0) await this.wait(pacingWaitMs);

    this.lastRequestStartedAt = this.now();
    let result: CommentaryResult;
    try {
      result = await item.generate(ball);
    } catch (error) {
      this.recordFailure(ball, 'api_error', undefined);
      await this.persistFallback(ball, onReady, 'provider_error', error);
      return;
    }

    if (result.source === 'gemini') {
      this.consecutiveFailures = 0;
      this.circuitOpenUntil = 0;
      this.circuitOpenReason = null;
    } else if (result.degradedReason) {
      this.recordFailure(ball, result.degradedReason, result.retryAfterMs);
    }

    const commentary = result.text.trim() || this.fallback(ball);
    const persisted = await this.persistResult(ball, commentary, 'ready', onReady);
    if (!persisted) return;
    log('commentary_persisted', {
      matchId: ball.matchId,
      seq: ball.seq,
      source: result.source,
      ...(result.degradedReason ? { degradedReason: result.degradedReason } : {}),
    });
  }

  private recordFailure(
    ball: BallForCommentary,
    reason: GeminiFailureReason,
    retryAfterMs?: number
  ): void {
    this.consecutiveFailures += 1;
    const quotaFailure = reason === 'rate_limited';
    const unconfigured = reason === 'unconfigured';
    if (
      quotaFailure ||
      unconfigured ||
      retryAfterMs !== undefined ||
      this.consecutiveFailures >= this.circuitFailureThreshold
    ) {
      const cooldownMs = Math.max(this.circuitCooldownMs, retryAfterMs ?? 0);
      this.circuitOpenUntil = unconfigured
        ? Number.POSITIVE_INFINITY
        : this.now() + cooldownMs;
      this.circuitOpenReason = reason;
      log('circuit_opened', {
        matchId: ball.matchId,
        seq: ball.seq,
        reason,
        consecutiveFailures: this.consecutiveFailures,
        retryAfterMs: retryAfterMs ?? null,
        cooldownMs: unconfigured ? null : cooldownMs,
      });
      return;
    }
    log('provider_failure', {
      matchId: ball.matchId,
      seq: ball.seq,
      reason,
      consecutiveFailures: this.consecutiveFailures,
      retryAfterMs: retryAfterMs ?? null,
    });
  }

  private async persistFallback(
    ball: BallForCommentary,
    onReady: CommentaryReadyHandler | undefined,
    reason: 'queue_full' | 'circuit_open' | 'provider_error',
    error?: unknown
  ): Promise<void> {
    this.pendingFallbackWrites += 1;
    try {
      const persisted = await this.persistResult(ball, this.fallback(ball), 'ready', onReady);
      if (persisted) {
        log('fallback_persisted', {
          matchId: ball.matchId,
          seq: ball.seq,
          reason,
          ...(reason === 'provider_error'
            ? { errorType: getErrorType(error) }
            : {}),
        });
      }
    } catch (persistError) {
      log('fallback_persist_failed', {
        matchId: ball.matchId,
        seq: ball.seq,
        reason,
        errorType: getErrorType(persistError),
      });
    } finally {
      this.pendingFallbackWrites -= 1;
      this.resolveIdleWaiters();
    }
  }

  private async persistResult(
    ball: BallForCommentary,
    commentary: string,
    status: 'ready' | 'failed',
    onReady?: CommentaryReadyHandler
  ): Promise<boolean> {
    try {
      await this.persist(ball, commentary, status);
      this.notify(onReady, {
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
        status,
      });
      return true;
    } catch (error) {
      log('commentary_persist_failed', {
        matchId: ball.matchId,
        seq: ball.seq,
        errorType: getErrorType(error),
      });
      try {
        await this.persist(ball, null, 'failed');
      } catch (statusError) {
        log('commentary_status_persist_failed', {
          matchId: ball.matchId,
          seq: ball.seq,
          errorType: getErrorType(statusError),
        });
      }
      this.notify(onReady, {
        matchId: ball.matchId,
        seq: ball.seq,
        commentary: '',
        status: 'failed',
      });
      return false;
    }
  }

  private notify(
    onReady: CommentaryReadyHandler | undefined,
    event: Parameters<CommentaryReadyHandler>[0]
  ): void {
    try {
      onReady?.(event);
    } catch (error) {
      log('callback_failed', {
        matchId: event.matchId,
        seq: event.seq,
        errorType: getErrorType(error),
      });
    }
  }

  private isIdle(): boolean {
    return !this.workerRunning && this.queue.length === 0 && this.pendingFallbackWrites === 0;
  }

  private resolveIdleWaiters(): void {
    if (!this.isIdle()) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

const commentaryQueue = new CommentaryQueue({
  maxQueueSize: env.COMMENTARY_QUEUE_MAX_SIZE,
  requestIntervalMs: env.COMMENTARY_REQUEST_INTERVAL_MS,
  circuitFailureThreshold: env.COMMENTARY_CIRCUIT_FAILURE_THRESHOLD,
  circuitCooldownMs: env.COMMENTARY_CIRCUIT_COOLDOWN_MS,
});

export function enqueueBallCommentary(
  ball: BallForCommentary,
  onReady?: CommentaryReadyHandler,
  generate: CommentaryGenerator = generateBallCommentary
): void {
  commentaryQueue.enqueue(ball, onReady, generate);
}

export function waitForCommentaryQueueIdle(): Promise<void> {
  return commentaryQueue.waitForIdle();
}
