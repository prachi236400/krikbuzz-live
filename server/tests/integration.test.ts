import assert from 'node:assert/strict';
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
import { Prediction } from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { enqueueBallCommentary } from '../src/services/commentaryQueue.js';
import {
  ensureDemoMatch,
  setSimulatorHooks,
} from '../src/services/matchService.js';
import { scoreCompletedOver } from '../src/services/predictionService.js';
import { ensureAdminUser } from '../src/services/seed.js';
import { MatchWebSocketHub } from '../src/ws/wsServer.js';

const MATCH_ID = 'demo';

async function clearTestData() {
  await Promise.all([
    Ball.deleteMany({ matchId: MATCH_ID }),
    ChatMessage.deleteMany({ matchId: MATCH_ID }),
    LeaderboardEntry.deleteMany({ matchId: MATCH_ID }),
    Match.deleteMany({ matchId: MATCH_ID }),
    Prediction.deleteMany({ matchId: MATCH_ID }),
    User.deleteMany({ email: { $in: ['fan1@test.com', 'exact@test.com', 'adj@test.com', 'miss@test.com', 'late@test.com', 'c1@test.com', 'c2@test.com'] } }),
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
    await clearTestData();
    await ensureDemoMatch(MATCH_ID);
    await ensureAdminUser();
    setSimulatorHooks({
      onBallCreated: undefined,
      onOverCompleted: async (matchId, completedOver) => {
        await scoreCompletedOver(
          matchId,
          completedOver.cycle,
          completedOver.innings,
          completedOver.over
        );
      },
      onCommentaryRequested: (ball) => {
        enqueueBallCommentary(ball);
      },
    });
  });

  after(async () => {
    await clearTestData();
    await disconnectDatabase();
  });

  it('GET /api/health returns healthy status and serves built SPA at /', async () => {
    const health = await request.get('/api/health').expect(200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.database, 'connected');
    assert.equal(health.headers['x-powered-by'], undefined);

    const root = await request.get('/').expect(200);
    assert.match(root.text, /Krikbuzz Live/);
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

  it('broadcasts approved chat messages in real time, rate limits 5/10s (429), and blocks abuse (422) without broadcasting', async () => {
    let wsHub!: MatchWebSocketHub;
    const liveApp = createApp({
      onChatMessage: (matchId, message) => {
        wsHub.broadcast(matchId, { type: 'chat', matchId, message });
      },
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

    // Allow detached setImmediate commentary worker to finish
    await new Promise((resolve) => setTimeout(resolve, 150));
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
