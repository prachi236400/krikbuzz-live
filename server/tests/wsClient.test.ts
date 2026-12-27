import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MatchWebSocketClient } from '../../client/src/lib/ws.js';

interface ScheduledTimer {
  id: number;
  callback: () => void;
  delayMs: number;
  cleared: boolean;
}

class FakeWebSocket {
  public static instances: FakeWebSocket[] = [];
  public onopen: (() => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public onmessage: ((event: { data: string }) => void) | null = null;
  public readyState = 0;
  public readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public closeFromServer(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  public sendReplayComplete(lastSeq: number): void {
    this.onmessage?.({ data: JSON.stringify({ type: 'replay_complete', lastSeq }) });
  }

  public sendBall(seq: number): void {
    this.onmessage?.({ data: JSON.stringify({ type: 'ball', seq }) });
  }

  public sendInningsSummary(summary: { id: string }): void {
    this.onmessage?.({ data: JSON.stringify({ type: 'innings_summary', summary }) });
  }

  public close(): void {
    this.readyState = 3;
  }
}

describe('browser WebSocket reconnect backoff', () => {
  it('increases delays across short-lived connections and resets after a stable live session', () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
    const timers: ScheduledTimer[] = [];
    let nextTimerId = 1;

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { protocol: 'http:', host: 'localhost:5173', origin: 'http://localhost:5173' },
        setTimeout: (callback: () => void, delayMs: number) => {
          const timer = { id: nextTimerId++, callback, delayMs, cleared: false };
          timers.push(timer);
          return timer.id;
        },
        clearTimeout: (id: number) => {
          const timer = timers.find((item) => item.id === id);
          if (timer) timer.cleared = true;
        },
      },
    });
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      value: FakeWebSocket,
    });

    const statuses: string[] = [];
    const summaryIds: string[] = [];
    const receivedSeqs: number[] = [];
    const client = new MatchWebSocketClient('demo', 7, {
      onStatusChange: (status) => statuses.push(status),
      onSnapshot: () => {},
      onBall: (ball) => receivedSeqs.push(ball.seq),
      onCommentary: () => {},
      onChat: () => {},
      onLeaderboard: () => {},
      onInningsSummary: (summary) => summaryIds.push(summary.id),
      onError: () => {},
    });

    try {
      client.start();
      assert.equal(FakeWebSocket.instances[0].url, 'ws://localhost:5173/ws?matchId=demo&since=7');
      FakeWebSocket.instances[0].sendInningsSummary({ id: 'summary-1' });
      FakeWebSocket.instances[0].sendBall(8);
      assert.deepEqual(summaryIds, ['summary-1']);
      assert.deepEqual(receivedSeqs, [8]);

      FakeWebSocket.instances[0].closeFromServer();
      assert.equal(timers[0].delayMs, 1000);
      timers[0].callback();
      assert.equal(FakeWebSocket.instances[1].url, 'ws://localhost:5173/ws?matchId=demo&since=8');

      FakeWebSocket.instances[1].closeFromServer();
      assert.equal(timers[1].delayMs, 1600);
      timers[1].callback();

      FakeWebSocket.instances[2].open();
      FakeWebSocket.instances[2].sendReplayComplete(7);
      FakeWebSocket.instances[2].closeFromServer();
      assert.equal(timers[3].delayMs, 2560);

      timers[3].callback();
      FakeWebSocket.instances[3].open();
      assert.equal(FakeWebSocket.instances[3].url, 'ws://localhost:5173/ws?matchId=demo&since=8');
      FakeWebSocket.instances[3].sendBall(9);
      FakeWebSocket.instances[3].sendReplayComplete(9);
      assert.deepEqual(receivedSeqs, [8, 9]);
      const stabilityTimer = timers.find((timer) => timer.delayMs === 30000 && !timer.cleared);
      assert.ok(stabilityTimer);
      stabilityTimer.callback();
      FakeWebSocket.instances[3].closeFromServer();
      assert.equal(timers[5].delayMs, 1000);
      assert.ok(statuses.includes('reconnecting'));
    } finally {
      client.stop();
      if (originalWindow) {
        Object.defineProperty(globalThis, 'window', originalWindow);
      } else {
        Reflect.deleteProperty(globalThis, 'window');
      }
      if (originalWebSocket) {
        Object.defineProperty(globalThis, 'WebSocket', originalWebSocket);
      } else {
        Reflect.deleteProperty(globalThis, 'WebSocket');
      }
      FakeWebSocket.instances = [];
    }
  });
});
