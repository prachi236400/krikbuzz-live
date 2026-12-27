import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  askTheMatch,
  generateBallCommentary,
  generateInningsHighlights,
  moderateChatMessage,
  type BallForCommentary,
  type MatchAIContext,
} from '../src/services/geminiService.js';
import type { InningsSummaryStats } from '../src/models/MatchInningsSummary.js';

const sampleBall: BallForCommentary = {
  type: 'ball',
  seq: 7,
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  over: 2,
  ballInOver: 1,
  ballLabel: '1.1',
  battingTeam: 'MUM',
  bowlingTeam: 'BLR',
  batter: 'A. Sharma',
  bowler: 'Y. Chahal',
  runsOffBat: 6,
  extras: 0,
  extraType: null,
  totalRuns: 6,
  isLegal: true,
  isWicket: false,
  dismissal: null,
  eventType: 'six',
  inningsScore: {
    runs: 99,
    wickets: 3,
    legalBalls: 7,
    overs: '1.1',
    runRate: 84.86,
  },
  commentary: null,
  commentaryStatus: 'pending',
  createdAt: new Date().toISOString(),
};

const sampleContext: MatchAIContext = {
  matchId: 'demo',
  title: 'Mumbai Mavericks vs Bengaluru Blazers',
  venue: 'Wankhede Demo Arena',
  format: 'T20',
  status: 'live',
  cycle: 1,
  currentInnings: 1,
  target: null,
  result: null,
  firstInningsSummary: null,
  currentInningsState: {
    battingTeam: 'MUM',
    bowlingTeam: 'BLR',
    runs: 42,
    wickets: 2,
    overs: '5.0',
    legalBalls: 30,
    runRate: 8.4,
    extras: 3,
    striker: 'A. Sharma',
    nonStriker: 'S. Iyer',
    bowler: 'Y. Chahal',
  },
  topBatters: [
    { name: 'A. Sharma', team: 'MUM', runs: 24, balls: 15, fours: 2, sixes: 2, isOut: false, dismissal: null },
  ],
  topBowlers: [
    { name: 'Y. Chahal', team: 'BLR', legalBalls: 12, runsConceded: 14, wickets: 2 },
  ],
  overByOver: [{ innings: 1, over: 1, runs: 8, wickets: 0 }],
  wickets: [
    { innings: 1, ballLabel: '2.3W', batter: 'R. Verma', bowler: 'Y. Chahal', dismissal: 'caught' },
    { innings: 1, ballLabel: '4.1W', batter: 'S. Iyer', bowler: 'Y. Chahal', dismissal: 'bowled' },
  ],
  recentBalls: [],
  totalBallsCurrentCycle: 30,
  totalBallsStoredAllTime: 30,
};

const inningsStats: InningsSummaryStats = {
  innings: 1,
  battingTeam: 'Mumbai Mavericks',
  bowlingTeam: 'Bengaluru Blazers',
  runs: 12,
  wickets: 0,
  legalBalls: 6,
  overs: '1.0',
  topBatter: { name: 'A. Sharma', runs: 12, balls: 6 },
  topBowler: { name: 'V. Nair', wickets: 0, runsConceded: 12, legalBalls: 6 },
  turningPoint: {
    ballLabel: '1.3',
    batter: 'A. Sharma',
    bowler: 'V. Nair',
    totalRuns: 6,
    isWicket: false,
    dismissal: null,
    inningsRuns: 12,
    inningsWickets: 0,
  },
};

function mockGeminiTextResponse(text: string): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
}

describe('Gemini AI service guardrails', () => {
  it('accepts exactly three grounded innings highlights and rejects invented statistics or names', async () => {
    const valid = await generateInningsHighlights(inningsStats, {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse(
        JSON.stringify({
          scoreHighlight: 'Mumbai Mavericks closed at 12/0 in 1.0 overs.',
          batterHighlight: 'A. Sharma scored 12 from 6 balls.',
          turningPointHighlight:
            'V. Nair took 0 wickets for 12 runs. Turning point at 1.3: A. Sharma scored 6, score 12/0.',
        })
      ),
    });
    assert.equal(valid.status, 'ready');
    assert.equal(valid.highlights.length, 3);

    const invented = await generateInningsHighlights(inningsStats, {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse(
        JSON.stringify({
          scoreHighlight: 'Mumbai Mavericks closed at 99/0 in 1.0 overs.',
          batterHighlight: 'R. Dhoni scored 12 from 6 balls.',
          turningPointHighlight:
            'V. Nair took 0 wickets for 12 runs. Turning point at 1.3: A. Sharma scored 6, score 12/0.',
        })
      ),
    });
    assert.equal(invented.status, 'failed');
    assert.deepEqual(invented.highlights, []);
  });

  it('reports Gemini timeouts as unavailable without manufacturing summary highlights', async () => {
    const timeout = await generateInningsHighlights(inningsStats, {
      apiKey: 'test-key',
      timeoutMs: 10,
      fetchImpl: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    });
    assert.equal(timeout.status, 'unavailable');
    assert.deepEqual(timeout.highlights, []);
  });

  it('sends API key strictly in x-goog-api-key header, sends ONLY ball data, and normalizes to one line', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Massive six!\nLaunched high over long-on off Y. Chahal.' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await generateBallCommentary(sampleBall, {
      apiKey: 'secret-test-key-12345',
      fetchImpl: fakeFetch,
    });

    assert.equal(result.source, 'gemini');
    // Key must NEVER appear in the URL query string
    assert.equal(capturedUrl.includes('secret-test-key-12345'), false);
    assert.equal(capturedHeaders['x-goog-api-key'], 'secret-test-key-12345');
    // Must be collapsed strictly to a single line
    assert.equal(result.text.includes('\n'), false);
    assert.equal(result.text, 'Massive six! Launched high over long-on off Y. Chahal.');
    // Commentary prompt must NOT leak inningsScore / match totals (99/3)
    assert.equal(capturedBody.includes('inningsScore'), false);
    assert.equal(capturedBody.includes('84.86'), false);
    assert.equal(capturedBody.includes('A. Sharma'), true);
    assert.equal(capturedBody.includes('Y. Chahal'), true);
  });

  it('handles Gemini HTTP 429 rate limits, HTTP 500 failures, and timeouts gracefully with fallback', async () => {
    const rateLimited = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      fetchImpl: async () => new Response('Quota exceeded', { status: 429 }),
    });
    assert.equal(rateLimited.source, 'fallback');
    assert.equal(rateLimited.degradedReason, 'rate_limited');
    assert.match(rateLimited.text, /SIX!/);

    const serverErr = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      fetchImpl: async () => new Response('Server error', { status: 500 }),
    });
    assert.equal(serverErr.source, 'fallback');
    assert.equal(serverErr.degradedReason, 'api_error');

    const slowFetch: typeof fetch = async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const timedOut = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      timeoutMs: 25,
      fetchImpl: slowFetch,
    });
    assert.equal(timedOut.source, 'fallback');
    assert.equal(timedOut.degradedReason, 'timeout');

    const unconfigured = await generateBallCommentary(sampleBall, { apiKey: '' });
    assert.equal(unconfigured.source, 'fallback');
    assert.equal(unconfigured.degradedReason, 'unconfigured');
    assert.ok(unconfigured.text.split(/\s+/).length <= 22);
  });

  it('exposes provider retry delay from Retry-After headers and Gemini retryInfo', async () => {
    const headerDelay = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response('Quota exceeded', {
          status: 429,
          headers: { 'Retry-After': '3' },
        }),
    });
    assert.equal(headerDelay.retryAfterMs, 3000);

    const bodyDelay = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12s' }],
            },
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '3',
            },
          }
        ),
    });
    assert.equal(bodyDelay.retryAfterMs, 12000);

    const exhaustedQuota = await generateBallCommentary(sampleBall, {
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              status: 'RESOURCE_EXHAUSTED',
              details: [
                { reason: 'QUOTA_EXCEEDED', retryDelay: '9s' },
              ],
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(exhaustedQuota.degradedReason, 'rate_limited');
    assert.equal(exhaustedQuota.retryAfterMs, 9000);
  });

  it('moderates chat via deterministic rules and Gemini JSON classification', async () => {
    let calledGemini = false;
    const trackingFetch: typeof fetch = async () => {
      calledGemini = true;
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"allowed": true, "reason": null}' }] } }] }),
        { status: 200 }
      );
    };

    // Rule layer blocks explicit abuse immediately without wasting Gemini quota
    const ruleBlocked = await moderateChatMessage('You are fucking awful', {
      apiKey: 'test-key',
      fetchImpl: trackingFetch,
    });
    assert.equal(ruleBlocked.allowed, false);
    assert.equal(ruleBlocked.source, 'rule');
    assert.equal(calledGemini, false);

    // Subtle harassment caught by Gemini layer
    const aiBlocked = await moderateChatMessage('Nobody wants you in this country', {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse('```json\n{"allowed": false, "reason": "Xenophobic harassment"}\n```'),
    });
    assert.equal(aiBlocked.allowed, false);
    assert.equal(aiBlocked.source, 'gemini');
    assert.equal(aiBlocked.reason, 'Xenophobic harassment');

    // Normal cricket banter allowed
    const allowed = await moderateChatMessage('What a terrible shot, bowler had him fooled!', {
      apiKey: 'test-key',
      fetchImpl: trackingFetch,
    });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.source, 'gemini');
    assert.equal(calledGemini, true);
  });

  it('fails closed when configured Gemini moderation times out, errors, or returns invalid data', async () => {
    const timeout = await moderateChatMessage('Great shot!', {
      apiKey: 'test-key',
      timeoutMs: 10,
      fetchImpl: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    });
    assert.equal(timeout.allowed, false);
    assert.equal(timeout.degradedReason, 'timeout');

    const serverError = await moderateChatMessage('Great shot!', {
      apiKey: 'test-key',
      fetchImpl: async () => new Response('Unavailable', { status: 503 }),
    });
    assert.equal(serverError.allowed, false);
    assert.equal(serverError.degradedReason, 'api_error');

    const rateLimited = await moderateChatMessage('Great shot!', {
      apiKey: 'test-key',
      fetchImpl: async () => new Response('Rate limited', { status: 429 }),
    });
    assert.equal(rateLimited.allowed, false);
    assert.equal(rateLimited.degradedReason, 'rate_limited');

    const invalid = await moderateChatMessage('Great shot!', {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse('not JSON'),
    });
    assert.equal(invalid.allowed, false);
    assert.equal(invalid.degradedReason, 'invalid_response');

    const unconfigured = await moderateChatMessage('Great shot!', { apiKey: '' });
    assert.equal(unconfigured.allowed, true);
    assert.equal(unconfigured.degradedReason, 'unconfigured');
  });

  it('answers Ask the Match only from stored facts and refuses unsupported questions', async () => {
    const grounded = await askTheMatch(sampleContext, 'Who is the top batter?');
    assert.equal(grounded.source, 'database');
    assert.equal(grounded.refused, false);
    assert.match(grounded.answer, /A\. Sharma/);
    assert.match(grounded.answer, /24 runs off 15 balls/);

    const currentScore = await askTheMatch(sampleContext, 'What is the current score and run rate?');
    assert.match(currentScore.answer, /42\/2/);
    assert.match(currentScore.answer, /RR 8\.4/);

    const topBowler = await askTheMatch(sampleContext, 'Who is the top bowler?');
    assert.match(topBowler.answer, /Y\. Chahal/);
    assert.match(topBowler.answer, /2 wickets for 14 runs/);

    const wickets = await askTheMatch(sampleContext, 'How many wickets have fallen?');
    assert.match(wickets.answer, /2 wickets recorded/);

    const weatherRefusal = await askTheMatch(sampleContext, 'What is the weather forecast?');
    assert.equal(weatherRefusal.refused, true);
    assert.match(weatherRefusal.answer, /does not contain/i);

    const emptyRefusal = await askTheMatch(
      { ...sampleContext, totalBallsCurrentCycle: 0 },
      'What is the current score?'
    );
    assert.equal(emptyRefusal.refused, true);
    assert.match(emptyRefusal.answer, /No deliveries have been recorded/);
  });
});
