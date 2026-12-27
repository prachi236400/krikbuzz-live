import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';

const CHANNEL = 'krikbuzz:ws:events:v1';
const MAX_PENDING_MESSAGES = 1000;

interface RedisEnvelope {
  eventId: string;
  originId: string;
  matchId: string;
  payload: object;
}

export class RedisPubSub {
  private readonly originId = randomUUID();
  private readonly publisher;
  private readonly subscriber;
  private readonly pendingMessages: string[] = [];
  private subscribed = false;
  private flushing = false;
  private warnedUnavailable = false;
  private lastErrorLogAt = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly seenEventIds = new Set<string>();

  constructor(
    url: string,
    private readonly onMessage: (matchId: string, payload: Record<string, unknown>) => void,
    private readonly onReady: () => void
  ) {
    const options = {
      url,
      disableOfflineQueue: true,
      socket: {
        reconnectStrategy: (retries: number) => Math.min(250 * 2 ** Math.min(retries, 5), 5000),
      },
    };
    this.publisher = createClient(options);
    this.subscriber = this.publisher.duplicate();

    this.publisher.on('error', (error) => {
      this.logError('publisher', error);
    });
    this.subscriber.on('error', (error) => {
      this.logError('subscriber', error);
    });
    this.publisher.on('ready', () => {
      this.warnedUnavailable = false;
      void this.flushPendingMessages();
    });
    this.subscriber.on('ready', () => {
      if (this.subscribed) this.onReady();
    });
    this.subscriber.on('end', () => {
      this.subscribed = false;
    });

    void this.connect();
  }

  public get isReady(): boolean {
    return this.publisher.isReady && this.subscriber.isReady && this.subscribed;
  }

  public publish(matchId: string, payload: object): void {
    const envelope: RedisEnvelope = {
      eventId: randomUUID(),
      originId: this.originId,
      matchId,
      payload,
    };
    if (this.pendingMessages.length >= MAX_PENDING_MESSAGES) {
      this.pendingMessages.shift();
      console.error('Redis publish queue reached its limit; oldest event dropped.');
    }
    this.pendingMessages.push(JSON.stringify(envelope));
    void this.flushPendingMessages();
  }

  public close(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.publisher.destroy();
    this.subscriber.destroy();
  }

  private async connect(): Promise<void> {
    try {
      await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
      await this.subscriber.subscribe(CHANNEL, (message) => this.receive(message));
      this.subscribed = true;
      this.onReady();
      void this.flushPendingMessages();
    } catch (error) {
      console.error('Redis Pub/Sub initialization failed; reconnecting automatically:', error);
    }
  }

  private receive(message: string): void {
    let envelope: RedisEnvelope;
    try {
      envelope = JSON.parse(message) as RedisEnvelope;
    } catch {
      console.error('Ignoring malformed Redis WebSocket event.');
      return;
    }

    if (
      typeof envelope.eventId !== 'string' ||
      typeof envelope.originId !== 'string' ||
      envelope.originId === this.originId ||
      typeof envelope.matchId !== 'string' ||
      !envelope.payload ||
      typeof envelope.payload !== 'object'
    ) {
      return;
    }
    if (this.seenEventIds.has(envelope.eventId)) return;
    this.seenEventIds.add(envelope.eventId);
    if (this.seenEventIds.size > 10_000) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest) this.seenEventIds.delete(oldest);
    }

    this.onMessage(envelope.matchId, envelope.payload as Record<string, unknown>);
  }

  private async flushPendingMessages(): Promise<void> {
    if (this.flushing || !this.publisher.isReady) {
      if (!this.publisher.isReady && this.pendingMessages.length > 0 && !this.warnedUnavailable) {
        console.warn('Redis is unavailable; buffering WebSocket events and continuing locally.');
        this.warnedUnavailable = true;
      }
      return;
    }

    this.flushing = true;
    try {
      while (this.publisher.isReady && this.pendingMessages.length > 0) {
        await this.publisher.publish(CHANNEL, this.pendingMessages[0]);
        this.pendingMessages.shift();
      }
    } catch (error) {
      console.error('Redis publish failed; queued events will be retried:', error);
      if (!this.retryTimer) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flushPendingMessages();
        }, 500);
      }
    } finally {
      this.flushing = false;
    }
  }

  private logError(role: string, error: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt < 10_000) return;
    this.lastErrorLogAt = now;
    console.error(`Redis ${role} error:`, error.message);
  }
}
