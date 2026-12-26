import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  askTheMatch,
  generateBallCommentary,
  moderateChatMessage,
  type BallForCommentary,
  type MatchAIContext,
} from '../src/services/geminiService.js';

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
  wickets: [],
  recentBalls: [],
  totalBallsCurrentCycle: 30,
  totalBallsStoredAllTime: 30,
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
  });

  it('moderates chat via deterministic rule layer and Gemini JSON classification', async () => {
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

  it('grounds Ask the Match answers in DB context and refuses unanswerable questions', async () => {
    const grounded = await askTheMatch(sampleContext, 'Who is the top batter?', {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse('A. Sharma leads with 24 runs off 15 balls.'),
    });
    assert.equal(grounded.source, 'gemini');
    assert.equal(grounded.refused, false);
    assert.match(grounded.answer, /A\. Sharma/);

    // Gemini explicit REFUSAL: prefix converted into refused: true (question not in fast regex)
    const aiRefusal = await askTheMatch(sampleContext, 'Which end is the bowler running in from?', {
      apiKey: 'test-key',
      fetchImpl: mockGeminiTextResponse('REFUSAL: Stored match data does not record the bowling end.'),
    });
    assert.equal(aiRefusal.source, 'gemini');
    assert.equal(aiRefusal.refused, true);
    assert.match(aiRefusal.answer, /bowling end/i);

    // Obviously out-of-scope topic refused immediately before spending Gemini quota
    let calledForWeather = false;
    const weatherRefusal = await askTheMatch(sampleContext, 'What is the weather forecast?', {
      apiKey: 'test-key',
      fetchImpl: async () => {
        calledForWeather = true;
        return new Response('', { status: 200 });
      },
    });
    assert.equal(weatherRefusal.refused, true);
    assert.equal(calledForWeather, false);

    // Rate-limited Gemini falls back to DB-grounded answer without fabricating stats
    const degraded = await askTheMatch(sampleContext, 'What is the current score?', {
      apiKey: 'test-key',
      fetchImpl: async () => new Response('Rate limited', { status: 429 }),
    });
    assert.equal(degraded.source, 'fallback');
    assert.equal(degraded.degradedReason, 'rate_limited');
    assert.equal(degraded.refused, false);
    assert.match(degraded.answer, /42\/2/);

    // Empty match cycle refuses immediately before spending Gemini quota
    let calledOnEmpty = false;
    const emptyRefusal = await askTheMatch(
      { ...sampleContext, totalBallsCurrentCycle: 0 },
      'What is the current score?',
      {
        apiKey: 'test-key',
        fetchImpl: async () => {
          calledOnEmpty = true;
          return new Response('', { status: 200 });
        },
      }
    );
    assert.equal(emptyRefusal.refused, true);
    assert.equal(calledOnEmpty, false);
  });
});
