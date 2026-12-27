import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CommentaryQueue,
  type CommentaryPersister,
} from '../src/services/commentaryQueue.js';
import type { BallForCommentary, CommentaryResult } from '../src/services/geminiService.js';

function makeBall(seq: number): BallForCommentary {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: seq,
    ballLabel: `0.${seq}`,
    battingTeam: 'MUM',
    bowlingTeam: 'BLR',
    batter: 'A. Sharma',
    bowler: 'Y. Chahal',
    runsOffBat: seq === 1 ? 6 : 1,
    extras: 0,
    extraType: null,
    totalRuns: seq === 1 ? 6 : 1,
    isLegal: true,
    isWicket: false,
    dismissal: null,
    eventType: seq === 1 ? 'six' : 'run',
    inningsScore: { runs: seq, wickets: 0, legalBalls: seq, overs: `0.${seq}`, runRate: seq },
    commentary: null,
    commentaryStatus: 'pending',
    createdAt: new Date(seq * 1000).toISOString(),
  };
}

function makePersister(
  persisted: Array<{ seq: number; commentary: string | null; status: string }>
): CommentaryPersister {
  return async (ball, commentary, status) => {
    persisted.push({ seq: ball.seq, commentary, status });
  };
}

function result(
  text: string,
  source: CommentaryResult['source'] = 'gemini',
  degradedReason?: CommentaryResult['degradedReason'],
  retryAfterMs?: number
): CommentaryResult {
  return { text, source, degradedReason, retryAfterMs };
}

function makeQueue(
  persist: CommentaryPersister,
  overrides: Partial<ConstructorParameters<typeof CommentaryQueue>[0]> = {}
): CommentaryQueue {
  return new CommentaryQueue({
    maxQueueSize: 10,
    requestIntervalMs: 0,
    circuitFailureThreshold: 3,
    circuitCooldownMs: 1000,
    persist,
    fallback: (ball) => `${ball.ballLabel} fallback from stored ball data.`,
    ...overrides,
  });
}

describe('bounded async commentary queue', () => {
  it('runs Gemini generators one at a time in FIFO order', async () => {
    const persisted: Array<{ seq: number; commentary: string | null; status: string }> = [];
    const queue = makeQueue(makePersister(persisted));
    const generationOrder: number[] = [];
    let active = 0;
    let maximumActive = 0;
    const generate = async (ball: BallForCommentary): Promise<CommentaryResult> => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      generationOrder.push(ball.seq);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return result(`AI commentary ${ball.seq}.`);
    };

    queue.enqueue(makeBall(1), undefined, generate);
    queue.enqueue(makeBall(2), undefined, generate);
    queue.enqueue(makeBall(3), undefined, generate);
    await queue.waitForIdle();

    assert.equal(maximumActive, 1);
    assert.deepEqual(generationOrder, [1, 2, 3]);
    assert.deepEqual(persisted.map((entry) => entry.seq), [1, 2, 3]);
  });

  it('persists deterministic commentary for overflow balls without losing FIFO jobs', async () => {
    const persisted: Array<{ seq: number; commentary: string | null; status: string }> = [];
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      const release = () => resolve();
      releaseFirst = release;
    });
    const generated: number[] = [];
    const queue = makeQueue(makePersister(persisted), { maxQueueSize: 1 });
    const generate = async (ball: BallForCommentary): Promise<CommentaryResult> => {
      generated.push(ball.seq);
      if (ball.seq === 1) await firstStarted;
      return result(`AI commentary ${ball.seq}.`);
    };

    queue.enqueue(makeBall(1), undefined, generate);
    queue.enqueue(makeBall(2), undefined, generate);
    queue.enqueue(makeBall(3), undefined, generate);
    releaseFirst();
    await queue.waitForIdle();

    assert.deepEqual(generated, [1, 2]);
    assert.deepEqual(
      persisted.map(({ seq, status }) => [seq, status]),
      [[3, 'ready'], [1, 'ready'], [2, 'ready']]
    );
    assert.match(persisted.find((entry) => entry.seq === 3)?.commentary ?? '', /fallback from stored ball data/);
  });

  it('opens the circuit immediately on 429, observes provider retry time, and recovers after cooldown', async () => {
    const persisted: Array<{ seq: number; commentary: string | null; status: string }> = [];
    let now = 1000;
    let calls = 0;
    const queue = makeQueue(makePersister(persisted), {
      now: () => now,
      circuitCooldownMs: 2000,
      generate: async () => {
        calls += 1;
        return calls === 1
          ? result('Fallback text', 'fallback', 'rate_limited', 5000)
          : result('Recovered Gemini commentary.');
      },
    });

    queue.enqueue(makeBall(1));
    queue.enqueue(makeBall(2));
    await queue.waitForIdle();

    assert.equal(calls, 1);
    assert.equal(queue.getState().circuitOpenUntil, 6000);
    assert.equal(queue.getState().circuitOpenReason, 'rate_limited');
    assert.match(persisted.find((entry) => entry.seq === 2)?.commentary ?? '', /fallback from stored ball data/);

    now = 6001;
    queue.enqueue(makeBall(3));
    await queue.waitForIdle();

    assert.equal(calls, 2);
    assert.equal(queue.getState().circuitOpenUntil, 0);
    assert.equal(persisted.find((entry) => entry.seq === 3)?.commentary, 'Recovered Gemini commentary.');
  });

  it('opens the circuit after repeated provider failures and persists fallbacks', async () => {
    const persisted: Array<{ seq: number; commentary: string | null; status: string }> = [];
    let calls = 0;
    const queue = makeQueue(makePersister(persisted), {
      circuitFailureThreshold: 2,
      generate: async () => {
        calls += 1;
        return result(`Fallback ${calls}.`, 'fallback', 'timeout');
      },
    });

    queue.enqueue(makeBall(1));
    queue.enqueue(makeBall(2));
    queue.enqueue(makeBall(3));
    await queue.waitForIdle();

    assert.equal(calls, 2);
    assert.equal(queue.getState().circuitOpenReason, 'timeout');
    assert.equal(persisted.length, 3);
    assert.ok(persisted.every((entry) => entry.status === 'ready' && entry.commentary));
  });

  it('paces provider starts and persists deterministic fallback when generation throws', async () => {
    const persisted: Array<{ seq: number; commentary: string | null; status: string }> = [];
    let now = 100;
    const waits: number[] = [];
    const starts: number[] = [];
    const queue = makeQueue(makePersister(persisted), {
      requestIntervalMs: 250,
      now: () => now,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
        now += milliseconds;
      },
      generate: async (ball) => {
        starts.push(now);
        if (ball.seq === 1) throw new Error('provider unavailable');
        return result(`AI commentary ${ball.seq}.`);
      },
    });

    queue.enqueue(makeBall(1));
    queue.enqueue(makeBall(2));
    await queue.waitForIdle();

    assert.deepEqual(waits, [250]);
    assert.deepEqual(starts, [100, 350]);
    assert.equal(persisted[0].status, 'ready');
    assert.match(persisted[0].commentary ?? '', /fallback from stored ball data/);
  });

  it('contains persistence failures and reports failed status without an unhandled rejection', async () => {
    const callbackEvents: string[] = [];
    const queue = makeQueue(async () => {
      throw new Error('database unavailable');
    });

    queue.enqueue(
      makeBall(1),
      (event) => callbackEvents.push(event.status),
      async () => result('AI commentary.')
    );
    await queue.waitForIdle();

    assert.deepEqual(callbackEvents, ['failed']);
    assert.equal(queue.getState().active, false);
  });
});
