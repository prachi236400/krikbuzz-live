import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import supertest from 'supertest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { resetChatRateLimits } from '../src/middleware/rateLimit.js';
import { Ball } from '../src/models/Ball.js';
import { ChatMessage } from '../src/models/ChatMessage.js';
import { LeaderboardEntry } from '../src/models/LeaderboardEntry.js';
import { Match } from '../src/models/Match.js';
import { MatchInningsSummary } from '../src/models/MatchInningsSummary.js';
import { Prediction } from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { createInitialInningsState } from '../src/services/cricketEngine.js';
import {
  enqueueBallCommentary,
  type CommentaryGenerator,
  waitForCommentaryQueueIdle,
} from '../src/services/commentaryQueue.js';
import {
  ensureDemoMatch,
  generateNextBall,
  recoverPendingBallTransitions,
  setSimulatorHooks,
} from '../src/services/matchService.js';
import {
  enqueueInningsSummary,
  type SerializedInningsSummary,
} from '../src/services/inningsSummaryService.js';
import type {
  InningsHighlightsGenerator,
} from '../src/services/geminiService.js';
import {
  reconcilePendingPredictions,
  scoreCompletedOver,
} from '../src/services/predictionService.js';
import { ensureAdminUser } from '../src/services/seed.js';
import { MatchWebSocketHub } from '../src/ws/wsServer.js';

const MATCH_ID = 'demo';

const testCommentaryGenerator: CommentaryGenerator = async (ball) => ({
  text: `Test commentary for ${ball.ballLabel}.`,
  source: 'gemini',
});

async function clearTestData() {
  await Promise.all([
    Ball.deleteMany({ matchId: MATCH_ID }),
    ChatMessage.deleteMany({ matchId: MATCH_ID }),
    LeaderboardEntry.deleteMany({ matchId: MATCH_ID }),
    Match.deleteMany({ matchId: MATCH_ID }),
    Prediction.deleteMany({ matchId: MATCH_ID }),
    MatchInningsSummary.deleteMany({ matchId: MATCH_ID }),
    User.deleteMany({ email: { $in: ['fan1@test.com', 'exact@test.com', 'adj@test.com', 'miss@test.com', 'late@test.com', 'c1@test.com', 'c2@test.com', 'partial@test.com', 'chase@test.com', 'broadcast@test.com', 'moderation@test.com'] } }),
  ]);
  resetChatRateLimits();
}

describe('Krikbuzz Live REST API integration', () => {
  const app = createApp();
  const request = supertest(app);

  before(async () => {
    await connectDatabase(env.MONGODB_TEST_URI);
  });

  beforeEach(async () => {
    await waitForCommentaryQueueIdle();
    await clearTestData();
    await ensureDemoMatch(MATCH_ID);
    await ensureAdminUser();
    setSimulatorHooks({
      onBallCreated: undefined,
      onBallPersistedBeforeMatchCommit: undefined,
      onOverCompleted: async (matchId, completedOver) => {
        await scoreCompletedOver(
          matchId,
          completedOver.cycle,
          completedOver.innings,
          completedOver.over
        );
      },
      onInningsEnded: undefined,
      onCommentaryRequested: (ball) => {
        enqueueBallCommentary(ball, undefined, testCommentaryGenerator);
      },
    });
  });

  after(async () => {
    await waitForCommentaryQueueIdle();
    await clearTestData();
    await disconnectDatabase();
  });

  it('automatically summarizes a completed innings from stored ball data and deduplicates retries', async () => {
    let generatorCalls = 0;
    const generator: InningsHighlightsGenerator = async (stats) => {
      generatorCalls += 1;
      assert.equal(stats.runs, 12);
      assert.equal(stats.wickets, 0);
      assert.equal(stats.legalBalls, 6);
      assert.equal(stats.topBatter?.runs, 12);
      assert.equal(stats.topBatter?.balls, 6);
      assert.equal(stats.topBowler?.runsConceded, 12);
      assert.equal(stats.turningPoint?.totalRuns, 6);
      assert.equal(stats.turningPoint?.ballLabel, '0.3');
      return {
        status: 'ready',
        highlights: [
          `${stats.battingTeam} closed at ${stats.runs}/${stats.wickets} in ${stats.overs} overs.`,
          `${stats.topBatter!.name} scored ${stats.topBatter!.runs} from ${stats.topBatter!.balls} balls.`,
          `${stats.topBowler!.name} took ${stats.topBowler!.wickets} wickets for ${stats.topBowler!.runsConceded} runs. Turning point at ${stats.turningPoint!.ballLabel}: ${stats.turningPoint!.batter} scored ${stats.turningPoint!.totalRuns}, score ${stats.turningPoint!.inningsRuns}/${stats.turningPoint!.inningsWickets}.`,
        ],
      };
    };
    const updates: SerializedInningsSummary[] = [];
    setSimulatorHooks({
      onInningsEnded: (matchId, cycle, innings) => {
        enqueueInningsSummary({ matchId, cycle, innings }, (summary) => updates.push(summary), generator);
      },
    });
    await Match.updateOne({ matchId: MATCH_ID }, { $set: { maxOvers: 1 } });

    for (const runsOffBat of [4, 2, 6, 0, 0, 0]) {
      await generateNextBall(MATCH_ID, { runsOffBat });
    }

    let summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    for (let attempt = 0; attempt < 50 && summary?.status !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    }

    assert.ok(summary);
    assert.equal(summary.status, 'ready');
    assert.equal(summary.highlights.length, 3);
    assert.equal(summary.runs, 12);
    assert.equal(summary.wickets, 0);
    assert.equal(summary.overs, '1.0');
    assert.equal(summary.topBatter?.runs, 12);
    assert.equal(summary.topBatter?.balls, 6);
    assert.equal(summary.topBowler?.runsConceded, 12);
    assert.equal(summary.turningPoint?.ballLabel, '0.3');
    assert.equal(updates.at(-1)?.status, 'ready');
    assert.equal((await Match.findOne({ matchId: MATCH_ID }))?.currentInnings, 2);

    enqueueInningsSummary({ matchId: MATCH_ID, cycle: 1, innings: 1 }, undefined, generator);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(generatorCalls, 1);

    const response = await request.get(`/api/matches/${MATCH_ID}/innings-summaries`).expect(200);
    assert.equal(response.body.summaries.length, 1);
    assert.equal(response.body.summaries[0].highlights.length, 3);
  });

  it('persists verified scorecard facts but publishes no AI highlights when Gemini is unavailable', async () => {
    const generator: InningsHighlightsGenerator = async () => ({
      status: 'unavailable',
      highlights: [],
    });
    setSimulatorHooks({
      onInningsEnded: (matchId, cycle, innings) => {
        enqueueInningsSummary({ matchId, cycle, innings }, undefined, generator);
      },
    });
    await Match.updateOne({ matchId: MATCH_ID }, { $set: { maxOvers: 1 } });
    for (let ball = 0; ball < 6; ball += 1) {
      await generateNextBall(MATCH_ID, { runsOffBat: ball === 0 ? 4 : 0 });
    }

    let summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    for (let attempt = 0; attempt < 50 && summary?.status !== 'unavailable'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    }

    assert.ok(summary);
    assert.equal(summary.status, 'unavailable');
    assert.deepEqual(summary.highlights, []);
    assert.equal(summary.runs, 4);
    assert.equal(summary.topBatter?.runs, 4);
  });

  it('does not wait for slow summary generation before returning the innings-ending delivery', async () => {
    let releaseGenerator!: () => void;
    let markGenerationStarted!: () => void;
    const generationStarted = new Promise<void>((resolve) => {
      markGenerationStarted = resolve;
    });
    const generator: InningsHighlightsGenerator = async () => {
      markGenerationStarted();
      await new Promise<void>((resolve) => {
        releaseGenerator = resolve;
      });
      return { status: 'unavailable', highlights: [] };
    };
    setSimulatorHooks({
      onInningsEnded: (matchId, cycle, innings) => {
        enqueueInningsSummary({ matchId, cycle, innings }, undefined, generator);
      },
    });
    await Match.updateOne({ matchId: MATCH_ID }, { $set: { maxOvers: 1 } });
    for (let ball = 0; ball < 5; ball += 1) {
      await generateNextBall(MATCH_ID, { runsOffBat: 0 });
    }

    const startedAt = Date.now();
    await generateNextBall(MATCH_ID, { runsOffBat: 0 });
    assert.ok(Date.now() - startedAt < 500);
    await generationStarted;
    assert.equal(
      (await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 }))?.status,
      'generating'
    );
    releaseGenerator();
    let completed = await MatchInningsSummary.findOne({
      matchId: MATCH_ID,
      cycle: 1,
      innings: 1,
    });
    for (let attempt = 0; attempt < 50 && completed?.status !== 'unavailable'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      completed = await MatchInningsSummary.findOne({
        matchId: MATCH_ID,
        cycle: 1,
        innings: 1,
      });
    }
    assert.equal(completed?.status, 'unavailable');
  });

  it('summarizes an all-out innings that ends before the over is complete', async () => {
    const generator: InningsHighlightsGenerator = async () => ({
      status: 'unavailable',
      highlights: [],
    });
    setSimulatorHooks({
      onInningsEnded: (matchId, cycle, innings) => {
        enqueueInningsSummary({ matchId, cycle, innings }, undefined, generator);
      },
    });
    for (let wicket = 0; wicket < 10; wicket += 1) {
      await generateNextBall(MATCH_ID, { isWicket: true, dismissal: 'bowled' });
    }

    let summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    for (let attempt = 0; attempt < 50 && summary?.status !== 'unavailable'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      summary = await MatchInningsSummary.findOne({ matchId: MATCH_ID, cycle: 1, innings: 1 });
    }

    assert.ok(summary);
    assert.equal(summary.status, 'unavailable');
    assert.equal(summary.wickets, 10);
    assert.equal(summary.legalBalls, 10);
    assert.equal(summary.overs, '1.4');
    assert.equal(summary.turningPoint?.isWicket, true);
  });

  it('GET /api/health returns healthy status and serves built SPA at /', async () => {
    const health = await request.get('/api/health').expect(200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.database, 'connected');
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.equal(health.headers['x-powered-by'], undefined);

    const matches = await request.get('/api/matches').expect(200);
    assert.ok(matches.body.matches.some((match: { matchId: string }) => match.matchId === MATCH_ID));
    const balls = await request.get(`/api/matches/${MATCH_ID}/balls?since=0`).expect(200);
    assert.equal(balls.body.matchId, MATCH_ID);
    assert.ok(Array.isArray(balls.body.balls));
    const summaries = await request.get(`/api/matches/${MATCH_ID}/innings-summaries`).expect(200);
    assert.equal(summaries.body.matchId, MATCH_ID);
    assert.ok(Array.isArray(summaries.body.summaries));

    const root = await request.get('/').expect(200);
    assert.match(root.text, /Krikbuzz Live/);
  });

  it('recovers an inserted ball when interrupted before the Match state commit', async () => {
    let injectedFailure = false;
    setSimulatorHooks({
      onBallPersistedBeforeMatchCommit: () => {
        if (injectedFailure) return;
        injectedFailure = true;
        throw new Error('simulated process interruption');
      },
    });

    await assert.rejects(
      generateNextBall(MATCH_ID, { runsOffBat: 4 }),
      /simulated process interruption/
    );
    const interruptedMatch = await Match.findOne({ matchId: MATCH_ID });
    assert.equal(interruptedMatch?.nextSeq, 1);
    assert.equal(interruptedMatch?.pendingBallTransition?.seq, 1);
    assert.equal(await Ball.countDocuments({ matchId: MATCH_ID, seq: 1 }), 1);

    setSimulatorHooks({ onBallPersistedBeforeMatchCommit: undefined });
    assert.equal(await recoverPendingBallTransitions(), 1);

    const recoveredMatch = await Match.findOne({ matchId: MATCH_ID });
    assert.equal(recoveredMatch?.nextSeq, 2);
    assert.equal(recoveredMatch?.inningsState.runs, 4);
    assert.equal(recoveredMatch?.pendingBallTransition, null);
    assert.equal(await Ball.countDocuments({ matchId: MATCH_ID, seq: 1 }), 1);

    const next = await generateNextBall(MATCH_ID, { runsOffBat: 2 });
    assert.equal(next.ball.seq, 2);
    assert.equal(next.match.lastSeq, 2);
  });

  it('enforces signup/login validation, fan role on signup, and admin-only simulate', async () => {
    // Public signup must ignore any client-supplied role:'admin'
    const signup = await request
      .post('/api/auth/signup')
      .send({ name: 'Fan One', email: 'fan1@test.com', password: 'password123', role: 'admin' })
      .expect(201);

    assert.equal(signup.body.user.role, 'fan');
    assert.ok(signup.body.token);
    const fanToken = signup.body.token as string;
    const persistedFan = await User.findOne({ email: 'fan1@test.com' })
      .select('+passwordHash')
      .lean();
    assert.ok(persistedFan);
    assert.notEqual(persistedFan.passwordHash, 'password123');
    assert.equal(await bcrypt.compare('password123', persistedFan.passwordHash), true);

    // Duplicate email rejected with 409
    await request
      .post('/api/auth/signup')
      .send({ name: 'Fan One Dup', email: 'fan1@test.com', password: 'password123' })
      .expect(409);

    // Bad password rejected with 401
    await request
      .post('/api/auth/login')
      .send({ email: 'fan1@test.com', password: 'wrong' })
      .expect(401);

    // /me works with token, fails without
    await request.get('/api/auth/me').expect(401);
    const me = await request
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fanToken}`)
      .expect(200);
    assert.equal(me.body.user.email, 'fan1@test.com');
    await request
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${fanToken}tampered`)
      .expect(401);

    // Simulate: 401 unauthenticated, 403 fan, 201 admin
    await request.post(`/api/matches/${MATCH_ID}/simulate`).send({}).expect(401);
    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({})
      .expect(403);

    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    assert.equal(adminLogin.body.user.role, 'admin');
    const adminToken = adminLogin.body.token as string;

    const sim = await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 4 })
      .expect(201);
    assert.equal(sim.body.ball.seq, 1);
    assert.equal(sim.body.ball.runsOffBat, 4);

    // Verify GET /api/matches and GET /api/matches/demo/balls?since=0
    const matchesRes = await request.get('/api/matches').expect(200);
    assert.equal(matchesRes.body.matches[0].matchId, MATCH_ID);
    assert.equal(matchesRes.body.matches[0].inningsState.runs, 4);

    const ballsRes = await request.get(`/api/matches/${MATCH_ID}/balls?since=0`).expect(200);
    assert.equal(ballsRes.body.balls.length, 1);
    assert.equal(ballsRes.body.balls[0].seq, 1);

    const ballsSince1 = await request.get(`/api/matches/${MATCH_ID}/balls?since=1`).expect(200);
    assert.equal(ballsSince1.body.balls.length, 0);

    // Demoted admin with a still-valid JWT must be blocked (403) server-side
    await User.updateOne({ email: env.ADMIN_EMAIL.toLowerCase() }, { $set: { role: 'fan' } });
    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 1 })
      .expect(403);
    await User.updateOne({ email: env.ADMIN_EMAIL.toLowerCase() }, { $set: { role: 'admin' } });
  });

  it('enforces one prediction per over, buckets 0-5/6-10/11+, locks when over starts, scores 10/3/0, and ranks leaderboard', async () => {
    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;

    const exactFan = await request
      .post('/api/auth/signup')
      .send({ name: 'Exact Fan', email: 'exact@test.com', password: 'password123' })
      .expect(201);
    const adjFan = await request
      .post('/api/auth/signup')
      .send({ name: 'Adj Fan', email: 'adj@test.com', password: 'password123' })
      .expect(201);
    const missFan = await request
      .post('/api/auth/signup')
      .send({ name: 'Miss Fan', email: 'miss@test.com', password: 'password123' })
      .expect(201);

    // Invalid bucket outside 0-5 / 6-10 / 11+ must fail validation (400)
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${exactFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '7-9' })
      .expect(400);

    // Over 1 has not begun yet -> predictions open (actual over 1 total will be 4 runs => bucket '0-5')
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${exactFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(201);

    // Duplicate prediction for same fan, innings & over must fail with 409
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${exactFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(409);

    // Same user CAN predict a different innings (innings 2, over 1)
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${exactFan.body.token}`)
      .send({ innings: 2, over: 1, bucket: '6-10' })
      .expect(201);

    // Adjacent bucket '6-10' vs actual '0-5' -> 3 pts
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${adjFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(201);

    // Non-adjacent bucket '11+' vs actual '0-5' -> 0 pts
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${missFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' })
      .expect(201);

    // Pre-place Over 2 predictions (actual over 2 total will be 12 runs => bucket '11+')
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${missFan.body.token}`)
      .send({ innings: 1, over: 2, bucket: '11+' }) // exact: +10
      .expect(201);
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${adjFan.body.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' }) // adjacent: +3
      .expect(201);

    // Bowl a wide at 0.0 -> over 1 has now begun, even though legalBalls is still 0!
    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ extraType: 'wd', extras: 1 })
      .expect(201);

    const lateFan = await request
      .post('/api/auth/signup')
      .send({ name: 'Late Fan', email: 'late@test.com', password: 'password123' })
      .expect(201);

    // Late prediction for locked over 1 must return 409
    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${lateFan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(409);

    // Finish over 1: 1 wide + [0, 1, 0, 1, 0, 1] = 4 runs -> bucket '0-5'
    for (const r of [0, 1, 0, 1, 0, 1]) {
      await request
        .post(`/api/matches/${MATCH_ID}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: r })
        .expect(201);
    }

    // Verify leaderboard after Over 1
    const lb1 = await request.get(`/api/matches/${MATCH_ID}/leaderboard`).expect(200);
    const lb2 = await request.get(`/api/leaderboard?matchId=${MATCH_ID}`).expect(200);
    assert.deepEqual(lb1.body.leaderboard, lb2.body.leaderboard);
    assert.equal(lb1.body.leaderboard[0].userName, 'Exact Fan');
    assert.equal(lb1.body.leaderboard[0].points, 10);
    assert.equal(lb1.body.leaderboard[0].exactHits, 1);
    assert.equal(lb1.body.leaderboard[1].userName, 'Adj Fan');
    assert.equal(lb1.body.leaderboard[1].points, 3);
    assert.equal(lb1.body.leaderboard[1].adjacentHits, 1);
    assert.equal(lb1.body.leaderboard[2].userName, 'Miss Fan');
    assert.equal(lb1.body.leaderboard[2].points, 0);

    // Finish over 2: [2, 2, 2, 2, 2, 2] = 12 runs -> bucket '11+'
    for (const r of [2, 2, 2, 2, 2, 2]) {
      await request
        .post(`/api/matches/${MATCH_ID}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: r })
        .expect(201);
    }

    // Cumulative leaderboard after Over 2:
    // Exact Fan: 10 (1 exact) | Miss Fan: 10 (1 exact) | Adj Fan: 6 (2 adjacent)
    const lbAfterOver2 = await request.get(`/api/matches/${MATCH_ID}/leaderboard`).expect(200);
    assert.equal(lbAfterOver2.body.leaderboard.length, 3);
    const byName = new Map<string, { points: number; exactHits: number; adjacentHits: number }>(
      lbAfterOver2.body.leaderboard.map((e: { userName: string; points: number; exactHits: number; adjacentHits: number }) => [e.userName, e])
    );
    assert.equal(byName.get('Exact Fan')?.points, 10);
    assert.equal(byName.get('Miss Fan')?.points, 10);
    assert.equal(byName.get('Miss Fan')?.exactHits, 1);
    assert.equal(byName.get('Adj Fan')?.points, 6);
    assert.equal(byName.get('Adj Fan')?.adjacentHits, 2);

    // Persisted prediction records reflect exact/adjacent/miss points and actualRuns
    const exactPreds = await request
      .get(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${exactFan.body.token}`)
      .expect(200);
    const inn1Ov1 = exactPreds.body.predictions.find(
      (p: { innings: number; over: number }) => p.innings === 1 && p.over === 1
    );
    assert.equal(inn1Ov1.status, 'scored');
    assert.equal(inn1Ov1.actualRuns, 4);
    assert.equal(inn1Ov1.actualBucket, '0-5');
    assert.equal(inn1Ov1.points, 10);
  });

  it('scores an innings-ending partial over and voids predictions for overs never played', async () => {
    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;
    const fan = await request
      .post('/api/auth/signup')
      .send({ name: 'Partial Fan', email: 'partial@test.com', password: 'password123' })
      .expect(201);
    const fanToken = fan.body.token as string;

    for (const over of [1, 2]) {
      await request
        .post(`/api/matches/${MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: 1, over, bucket: '0-5' })
        .expect(201);
    }

    const match = await Match.findOne({ matchId: MATCH_ID });
    assert.ok(match);
    match.inningsState.wickets = 9;
    match.markModified('inningsState');
    await match.save();

    for (const runsOffBat of [1, 1, 1, 1, 0]) {
      await request
        .post(`/api/matches/${MATCH_ID}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat })
        .expect(201);
    }
    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isWicket: true, dismissal: 'bowled' })
      .expect(201);

    const result = await request
      .get(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .expect(200);
    const partialOver = result.body.predictions.find(
      (prediction: { innings: number; over: number }) => prediction.innings === 1 && prediction.over === 1
    );
    const neverPlayed = result.body.predictions.find(
      (prediction: { innings: number; over: number }) => prediction.innings === 1 && prediction.over === 2
    );
    assert.equal(partialOver.status, 'scored');
    assert.equal(partialOver.actualRuns, 4);
    assert.equal(partialOver.actualBucket, '0-5');
    assert.equal(partialOver.points, 10);
    assert.equal(neverPlayed.status, 'void');
    assert.equal(neverPlayed.points, 0);

    const leaderboard = await LeaderboardEntry.findOne({ matchId: MATCH_ID, userId: fan.body.user.id }).lean();
    assert.equal(leaderboard?.points, 10);
    assert.equal(leaderboard?.exactHits, 1);
    assert.equal(leaderboard?.totalPredictions, 1);

    await scoreCompletedOver(MATCH_ID, 1, 1, 1);
    const retriedLeaderboard = await LeaderboardEntry.findOne({
      matchId: MATCH_ID,
      userId: fan.body.user.id,
    }).lean();
    assert.equal(retriedLeaderboard?.points, 10);
    assert.equal(retriedLeaderboard?.totalPredictions, 1);
  });

  it('scores the completed chase over and voids unplayed overs in both innings', async () => {
    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;
    const fan = await request
      .post('/api/auth/signup')
      .send({ name: 'Chase Fan', email: 'chase@test.com', password: 'password123' })
      .expect(201);
    const fanToken = fan.body.token as string;

    for (const prediction of [
      { innings: 1, over: 20, bucket: '11+' },
      { innings: 2, over: 1, bucket: '0-5' },
      { innings: 2, over: 2, bucket: '6-10' },
    ]) {
      await request
        .post(`/api/matches/${MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fanToken}`)
        .send(prediction)
        .expect(201);
    }

    const match = await Match.findOne({ matchId: MATCH_ID });
    assert.ok(match);
    match.currentInnings = 2;
    match.target = 1;
    match.firstInningsSummary = {
      innings: 1,
      battingTeam: match.teams.a.code,
      bowlingTeam: match.teams.b.code,
      runs: 0,
      wickets: 10,
      legalBalls: 1,
      overs: '0.1',
      runRate: 0,
      extras: 0,
      completed: true,
    };
    match.inningsState = createInitialInningsState(match.teams.b, match.teams.a);
    match.markModified('inningsState');
    match.markModified('firstInningsSummary');
    await match.save();

    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 1 })
      .expect(201);

    const result = await request
      .get(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${fanToken}`)
      .expect(200);
    const byInningsAndOver = new Map(
      result.body.predictions.map(
        (prediction: { innings: number; over: number; status: string; actualRuns: number | null; points: number }) =>
          [`${prediction.innings}-${prediction.over}`, prediction]
      )
    );
    assert.equal(byInningsAndOver.get('2-1')?.status, 'scored');
    assert.equal(byInningsAndOver.get('2-1')?.actualRuns, 1);
    assert.equal(byInningsAndOver.get('2-1')?.points, 10);
    assert.equal(byInningsAndOver.get('1-20')?.status, 'void');
    assert.equal(byInningsAndOver.get('1-20')?.points, 0);
    assert.equal(byInningsAndOver.get('2-2')?.status, 'void');
    assert.equal(byInningsAndOver.get('2-2')?.points, 0);
  });

  it('recovers completed-over settlements after interruption and deduplicates leaderboard points', async () => {
    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;
    const fan = await request
      .post('/api/auth/signup')
      .send({ name: 'Recovery Fan', email: 'partial@test.com', password: 'password123' })
      .expect(201);
    const userId = fan.body.user.id as string;

    await request
      .post(`/api/matches/${MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(201);

    setSimulatorHooks({ onOverCompleted: undefined });
    for (let i = 0; i < 6; i++) {
      await request
        .post(`/api/matches/${MATCH_ID}/simulate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runsOffBat: 1 })
        .expect(201);
    }

    const [recovered, concurrentRetry] = await Promise.all([
      scoreCompletedOver(MATCH_ID, 1, 1, 1),
      scoreCompletedOver(MATCH_ID, 1, 1, 1),
    ]);
    assert.equal(recovered.scoredCount + concurrentRetry.scoredCount, 1);
    assert.equal(recovered.actualRuns, 6);
    assert.equal(concurrentRetry.actualRuns, 6);
    const retried = await scoreCompletedOver(MATCH_ID, 1, 1, 1);
    assert.equal(retried.scoredCount, 0);
    const leaderboard = await LeaderboardEntry.findOne({ matchId: MATCH_ID, userId }).lean();
    assert.equal(leaderboard?.points, 10);
    assert.equal(leaderboard?.totalPredictions, 1);
  });

  it('broadcasts the updated leaderboard after an over prediction is settled', async () => {
    let wsHub!: MatchWebSocketHub;
    const server = http.createServer(app);
    wsHub = new MatchWebSocketHub(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH_ID}&since=0`);
    const messages: Array<Record<string, unknown>> = [];
    const messageListeners: Array<() => void> = [];
    ws.on('message', (raw) => {
      messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      for (const listener of [...messageListeners]) listener();
    });

    const waitForMessage = (
      predicate: (message: Record<string, unknown>) => boolean
    ): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const existing = messages.find(predicate);
        if (existing) {
          resolve(existing);
          return;
        }
        const timeout = setTimeout(() => {
          const index = messageListeners.indexOf(check);
          if (index >= 0) messageListeners.splice(index, 1);
          reject(new Error('Timed out waiting for WebSocket message'));
        }, 4000);
        const check = () => {
          const matching = messages.find(predicate);
          if (!matching) return;
          clearTimeout(timeout);
          const index = messageListeners.indexOf(check);
          if (index >= 0) messageListeners.splice(index, 1);
          resolve(matching);
        };
        messageListeners.push(check);
      });

    setSimulatorHooks({
      onBallCreated: (payload) => wsHub.broadcastBall(payload.matchId, payload),
      onOverCompleted: async (matchId) => {
        const result = await reconcilePendingPredictions(matchId);
        if (result.changedCount > 0) {
          wsHub.broadcast(matchId, {
            type: 'leaderboard',
            matchId,
            entries: result.leaderboard,
            scoredOver: {
              innings: 1,
              over: 1,
              actualRuns: 6,
              actualBucket: '6-10',
            },
          });
        }
      },
    });

    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      await waitForMessage((message) => message.type === 'replay_complete');

      const fan = await request
        .post('/api/auth/signup')
        .send({ name: 'Broadcast Fan', email: 'broadcast@test.com', password: 'password123' })
        .expect(201);
      await request
        .post(`/api/matches/${MATCH_ID}/predictions`)
        .set('Authorization', `Bearer ${fan.body.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' })
        .expect(201);

      const adminLogin = await request
        .post('/api/auth/login')
        .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
        .expect(200);
      for (let i = 0; i < 6; i++) {
        await request
          .post(`/api/matches/${MATCH_ID}/simulate`)
          .set('Authorization', `Bearer ${adminLogin.body.token}`)
          .send({ runsOffBat: 1 })
          .expect(201);
      }

      const update = await waitForMessage((message) => message.type === 'leaderboard');
      const entries = update.entries as Array<{ userId: string; points: number }>;
      assert.equal(entries.find((entry) => entry.userId === fan.body.user.id)?.points, 10);
      assert.deepEqual(update.scoredOver, {
        innings: 1,
        over: 1,
        actualRuns: 6,
        actualBucket: '6-10',
      });
    } finally {
      ws.close();
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('broadcasts approved chat messages in real time, rate limits 5/10s (429), and blocks abuse (422) without broadcasting', async () => {
    let wsHub!: MatchWebSocketHub;
    const liveApp = createApp({
      onChatMessage: (matchId, message) => {
        wsHub.broadcast(matchId, { type: 'chat', matchId, message });
      },
      moderateChatMessage: async (text) => ({
        allowed: !text.toLowerCase().includes('fucking trash'),
        reason: text.toLowerCase().includes('fucking trash')
          ? 'Message blocked by chat moderation.'
          : null,
        source: 'rule',
      }),
    });
    const server = http.createServer(liveApp);
    wsHub = new MatchWebSocketHub(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const liveRequest = supertest(liveApp);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH_ID}&since=0`);
    const receivedChat: Array<{ text: string; userName: string }> = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; message?: { text: string; userName: string } };
      if (msg.type === 'chat' && msg.message) {
        receivedChat.push(msg.message);
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    try {
      const fan1 = await liveRequest
        .post('/api/auth/signup')
        .send({ name: 'Chatter 1', email: 'c1@test.com', password: 'password123' })
        .expect(201);
      const fan2 = await liveRequest
        .post('/api/auth/signup')
        .send({ name: 'Chatter 2', email: 'c2@test.com', password: 'password123' })
        .expect(201);

      // 5 clean messages succeed and broadcast in real time
      for (let i = 1; i <= 5; i++) {
        await liveRequest
          .post(`/api/matches/${MATCH_ID}/chat`)
          .set('Authorization', `Bearer ${fan1.body.token}`)
          .send({ text: `Great shot #${i}!` })
          .expect(201);
      }

      // 6th message within 10s returns 429 with Retry-After
      const rl = await liveRequest
        .post(`/api/matches/${MATCH_ID}/chat`)
        .set('Authorization', `Bearer ${fan1.body.token}`)
        .send({ text: 'One too many!' })
        .expect(429);
      assert.equal(rl.body.code, 'RATE_LIMITED');
      assert.ok(Number(rl.headers['retry-after']) >= 1);

      // Separate user is unaffected; abuse returns HTTP 422 and is NOT stored or broadcast
      const blocked = await liveRequest
        .post(`/api/matches/${MATCH_ID}/chat`)
        .set('Authorization', `Bearer ${fan2.body.token}`)
        .send({ text: 'You are fucking trash' })
        .expect(422);
      assert.equal(blocked.body.code, 'MODERATION_BLOCKED');

      // Clean message from fan2 still succeeds and broadcasts
      await liveRequest
        .post(`/api/matches/${MATCH_ID}/chat`)
        .set('Authorization', `Bearer ${fan2.body.token}`)
        .send({ text: 'What a cover drive!' })
        .expect(201);

      await new Promise((resolve) => setTimeout(resolve, 100));

      const stored = await ChatMessage.find({ matchId: MATCH_ID }).lean();
      assert.equal(stored.length, 6);
      assert.equal(receivedChat.length, 6);
      assert.equal(receivedChat.some((m) => m.text.includes('trash')), false);
      assert.equal(receivedChat[5].text, 'What a cover drive!');
    } finally {
      ws.close();
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects chat when configured moderation is unavailable without saving or broadcasting', async () => {
    const fan = await request
      .post('/api/auth/signup')
      .send({ name: 'Moderation Fan', email: 'moderation@test.com', password: 'password123' })
      .expect(201);
    let broadcasts = 0;
    const unavailableApp = createApp({
      onChatMessage: () => {
        broadcasts += 1;
      },
      moderateChatMessage: async () => ({
        allowed: false,
        reason: 'Chat moderation is temporarily unavailable.',
        source: 'fallback',
        degradedReason: 'timeout',
      }),
    });

    await supertest(unavailableApp)
      .post(`/api/matches/${MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ text: 'Great shot!' })
      .expect(503)
      .expect(({ body }) => {
        assert.equal(body.code, 'MODERATION_UNAVAILABLE');
      });

    assert.equal(await ChatMessage.countDocuments({ matchId: MATCH_ID }), 0);
    assert.equal(broadcasts, 0);

    const geminiBlockedApp = createApp({
      onChatMessage: () => {
        broadcasts += 1;
      },
      moderateChatMessage: async () => ({
        allowed: false,
        reason: 'Targeted harassment is not allowed.',
        source: 'gemini',
      }),
    });
    await supertest(geminiBlockedApp)
      .post(`/api/matches/${MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ text: 'Subtle abusive message' })
      .expect(422)
      .expect(({ body }) => assert.equal(body.code, 'MODERATION_BLOCKED'));
    assert.equal(await ChatMessage.countDocuments({ matchId: MATCH_ID }), 0);
    assert.equal(broadcasts, 0);
  });

  it('broadcasts each ball before slow async commentary and persists comments by matching seq', async () => {
    const releases = new Map<number, () => void>();
    const broadcastSeqs: number[] = [];
    const commentaryEvents: Array<{ seq: number; commentary: string; status: string }> = [];
    setSimulatorHooks({
      onBallCreated: (ball) => {
        broadcastSeqs.push(ball.seq);
      },
      onCommentaryRequested: (ball) => {
        const gate = new Promise<void>((resolve) => releases.set(ball.seq, resolve));
        enqueueBallCommentary(
          ball,
          (event) => commentaryEvents.push(event),
          async (input) => {
            await gate;
            return {
              text: `Commentary for sequence ${input.seq}.`,
              source: 'gemini',
            };
          }
        );
      },
    });

    const startedAt = Date.now();
    const first = await generateNextBall(MATCH_ID, { runsOffBat: 4 });
    const second = await generateNextBall(MATCH_ID, { runsOffBat: 1 });
    assert.ok(Date.now() - startedAt < 500);
    assert.deepEqual(broadcastSeqs, [first.ball.seq, second.ball.seq]);

    const beforeGeneration = await Ball.find({ matchId: MATCH_ID, seq: { $in: [1, 2] } })
      .sort({ seq: 1 })
      .lean();
    assert.deepEqual(beforeGeneration.map((ball) => ball.commentaryStatus), ['pending', 'pending']);

    releases.get(first.ball.seq)?.();
    releases.get(second.ball.seq)?.();
    const deadline = Date.now() + 3000;
    let persisted = beforeGeneration;
    while (Date.now() < deadline && persisted.some((ball) => ball.commentaryStatus === 'pending')) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      persisted = await Ball.find({ matchId: MATCH_ID, seq: { $in: [1, 2] } })
        .sort({ seq: 1 })
        .lean();
    }

    assert.deepEqual(
      persisted.map((ball) => [ball.seq, ball.commentary, ball.commentaryStatus]),
      [
        [first.ball.seq, `Commentary for sequence ${first.ball.seq}.`, 'ready'],
        [second.ball.seq, `Commentary for sequence ${second.ball.seq}.`, 'ready'],
      ]
    );
    assert.deepEqual(
      [...commentaryEvents]
        .sort((a, b) => a.seq - b.seq)
        .map((event) => [event.seq, event.commentary, event.status]),
      [
        [first.ball.seq, `Commentary for sequence ${first.ball.seq}.`, 'ready'],
        [second.ball.seq, `Commentary for sequence ${second.ball.seq}.`, 'ready'],
      ]
    );
  });

  it('keeps the simulator and ball broadcast working and persists fallback commentary when generation fails', async () => {
    const broadcastSeqs: number[] = [];
    setSimulatorHooks({
      onBallCreated: (ball) => broadcastSeqs.push(ball.seq),
      onCommentaryRequested: (ball) => {
        enqueueBallCommentary(ball, undefined, async () => {
          throw new Error('Simulated Gemini failure');
        });
      },
    });

    const result = await generateNextBall(MATCH_ID, { runsOffBat: 2 });
    assert.deepEqual(broadcastSeqs, [result.ball.seq]);

    const deadline = Date.now() + 3000;
    let stored = await Ball.findOne({ matchId: MATCH_ID, seq: result.ball.seq }).lean();
    while (Date.now() < deadline && stored?.commentaryStatus === 'pending') {
      await new Promise((resolve) => setTimeout(resolve, 10));
      stored = await Ball.findOne({ matchId: MATCH_ID, seq: result.ball.seq }).lean();
    }
    assert.equal(stored?.commentaryStatus, 'ready');
    assert.match(stored?.commentary ?? '', /2 runs taken/);
  });

  it('generates grounded Ask the Match answers, refuses unanswerable questions, and writes async commentary', async () => {
    const adminLogin = await request
      .post('/api/auth/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
      .expect(200);
    const adminToken = adminLogin.body.token as string;

    await request
      .post(`/api/matches/${MATCH_ID}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runsOffBat: 6 })
      .expect(201);

    await waitForCommentaryQueueIdle();
    const ball = await Ball.findOne({ matchId: MATCH_ID, seq: 1 }).lean();
    assert.equal(ball?.commentaryStatus, 'ready');
    assert.ok(ball?.commentary && ball.commentary.length > 5);

    const scoreAnswer = await request
      .post(`/api/matches/${MATCH_ID}/ask`)
      .send({ question: 'What is the current score and run rate?' })
      .expect(200);
    assert.equal(scoreAnswer.body.refused, false);
    assert.match(scoreAnswer.body.answer, /6\/0/);
    assert.equal(scoreAnswer.body.groundedOn.score, '6/0');

    const refusal = await request
      .post(`/api/matches/${MATCH_ID}/ask`)
      .send({ question: 'What is the weather forecast at the stadium today?' })
      .expect(200);
    assert.equal(refusal.body.refused, true);
    assert.match(refusal.body.answer, /cannot|can't|does not contain/i);
  });
});
