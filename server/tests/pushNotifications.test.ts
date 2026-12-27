import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import supertest from 'supertest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { PushSubscription } from '../src/models/PushSubscription.js';
import { User } from '../src/models/User.js';
import { WicketPushNotification } from '../src/models/WicketPushNotification.js';
import { signToken } from '../src/middleware/auth.js';
import {
  deliverWicketPush,
  type PushSender,
  type WicketPushPayload,
} from '../src/services/pushNotificationService.js';
import { ensureDemoMatch, generateNextBall, setSimulatorHooks } from '../src/services/matchService.js';

const MATCH_ID = 'push-notifications-test';
const request = supertest(createApp());
const subscriptionData = (endpoint: string) => ({
  endpoint,
  expirationTime: null,
  keys: {
    p256dh: 'B'.repeat(65),
    auth: 'C'.repeat(22),
  },
});

describe('wicket push notifications', () => {
  let userId: string;
  let token: string;

  before(async () => {
    await connectDatabase(env.MONGODB_TEST_URI);
  });

  beforeEach(async () => {
    await Promise.all([
      Ball.deleteMany({ matchId: MATCH_ID }),
      Match.deleteMany({ matchId: MATCH_ID }),
      PushSubscription.deleteMany({}),
      WicketPushNotification.deleteMany({ matchId: MATCH_ID }),
      User.deleteMany({ email: 'push-test@krikbuzz.local' }),
    ]);
    setSimulatorHooks({
      onBallCreated: undefined,
      onWicketPersisted: undefined,
      onOverCompleted: undefined,
      onInningsEnded: undefined,
      onCommentaryRequested: undefined,
    });
    await ensureDemoMatch(MATCH_ID);
    const user = await User.create({
      name: 'Push Test Fan',
      email: 'push-test@krikbuzz.local',
      passwordHash: 'test-password-hash',
      role: 'fan',
    });
    userId = String(user._id);
    token = signToken({
      id: userId,
      name: user.name,
      email: user.email,
      role: user.role,
    });
  });

  after(async () => {
    await Promise.all([
      Ball.deleteMany({ matchId: MATCH_ID }),
      Match.deleteMany({ matchId: MATCH_ID }),
      PushSubscription.deleteMany({}),
      WicketPushNotification.deleteMany({ matchId: MATCH_ID }),
      User.deleteMany({ email: 'push-test@krikbuzz.local' }),
    ]);
    await disconnectDatabase();
  });

  it('authenticates, saves, checks, and removes subscriptions without returning subscription secrets', async () => {
    const subscription = subscriptionData('https://fcm.googleapis.com/device/fan-1');
    const vapidKeyResponse = await request.get('/api/push/vapid-public-key');
    if (env.VAPID_PUBLIC_KEY) {
      assert.equal(vapidKeyResponse.status, 200);
      assert.deepEqual(vapidKeyResponse.body, { publicKey: env.VAPID_PUBLIC_KEY });
      assert.equal(JSON.stringify(vapidKeyResponse.body).includes(env.VAPID_PRIVATE_KEY), false);
    } else {
      assert.equal(vapidKeyResponse.status, 503);
    }

    await request
      .post('/api/push/subscriptions')
      .send(subscription)
      .expect(401);

    await request
      .post('/api/push/subscriptions/status')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint: subscription.endpoint })
      .expect(200, { enabled: false });

    const saved = await request
      .post('/api/push/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send(subscription)
      .expect(201);
    assert.deepEqual(saved.body, { enabled: true });
    assert.equal(JSON.stringify(saved.body).includes(subscription.endpoint), false);
    assert.equal(JSON.stringify(saved.body).includes(subscription.keys.auth), false);

    await request
      .post('/api/push/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send(subscription)
      .expect(201);
    assert.equal(await PushSubscription.countDocuments({ userId }), 1);

    await request
      .post('/api/push/subscriptions/status')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint: subscription.endpoint })
      .expect(200, { enabled: true });

    await request
      .delete('/api/push/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint: subscription.endpoint })
      .expect(200, { enabled: false });
    assert.equal(await PushSubscription.countDocuments({ userId }), 0);

    await request
      .post('/api/push/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...subscription, keys: { ...subscription.keys, auth: 'bad' } })
      .expect(400);

    await request
      .post('/api/push/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...subscription,
        endpoint: 'https://localhost/internal-service',
      })
      .expect(422);
  });

  it('uses the persisted wicket ball, includes stored match facts, and deduplicates by match and seq', async () => {
    const registered = await PushSubscription.create({
      userId,
      ...subscriptionData('https://push.example.test/device/fan-2'),
    });
    assert.ok(registered);
    const result = await generateNextBall(MATCH_ID, {
      isWicket: true,
      dismissal: 'bowled',
    });
    const persisted = await Ball.findOne({ matchId: MATCH_ID, seq: result.ball.seq }).lean();
    assert.equal(persisted?.isWicket, true);

    const payloads: WicketPushPayload[] = [];
    let deliveryCount = 0;
    const sender: PushSender = async (_subscription, payload) => {
      deliveryCount += 1;
      payloads.push(JSON.parse(payload) as WicketPushPayload);
    };
    await deliverWicketPush(MATCH_ID, result.ball.seq, sender, { error: () => undefined });
    await deliverWicketPush(MATCH_ID, result.ball.seq, sender, { error: () => undefined });

    assert.equal(deliveryCount, 1);
    assert.equal(payloads[0].title, `Wicket — ${result.match.title}`);
    assert.match(payloads[0].body, new RegExp(result.ball.batter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(
      payloads[0].body,
      new RegExp(`${result.ball.inningsScore.runs}/${result.ball.inningsScore.wickets}`)
    );
    assert.match(payloads[0].body, new RegExp(result.ball.battingTeam));
    assert.equal(payloads[0].tag, `wicket-${MATCH_ID}-${result.ball.seq}`);

    const ledger = await WicketPushNotification.findOne({
      matchId: MATCH_ID,
      seq: result.ball.seq,
    }).lean();
    assert.equal(ledger?.status, 'sent');
    assert.equal(ledger?.attempts, 1);
  });

  it('ignores commentary that says wicket when the persisted ball is not a wicket', async () => {
    await PushSubscription.create({
      userId,
      ...subscriptionData('https://push.example.test/device/fan-3'),
    });
    const result = await generateNextBall(MATCH_ID, { runsOffBat: 1 });
    await Ball.updateOne(
      { matchId: MATCH_ID, seq: result.ball.seq },
      { $set: { commentary: 'WICKET! A dramatic moment.', commentaryStatus: 'ready' } }
    );
    let deliveryCount = 0;
    await deliverWicketPush(
      MATCH_ID,
      result.ball.seq,
      async () => {
        deliveryCount += 1;
      },
      { error: () => undefined }
    );
    assert.equal(deliveryCount, 0);
    assert.equal(await WicketPushNotification.countDocuments({ matchId: MATCH_ID }), 0);
  });

  it('removes expired endpoints and retries transient failures without resending completed subscriptions', async () => {
    const expired = await PushSubscription.create({
      userId,
      ...subscriptionData('https://push.example.test/device/expired'),
    });
    const temporaryFailure = await PushSubscription.create({
      userId,
      ...subscriptionData('https://push.example.test/device/retry'),
    });
    const result = await generateNextBall(MATCH_ID, {
      isWicket: true,
      dismissal: 'caught',
    });
    const failedMessages: string[] = [];
    await deliverWicketPush(
      MATCH_ID,
      result.ball.seq,
      async (subscription, payload) => {
        if (subscription.endpoint.endsWith('/expired')) {
          throw Object.assign(new Error('subscription expired'), { statusCode: 410 });
        }
        failedMessages.push(payload);
        throw Object.assign(new Error('push service unavailable'), { statusCode: 503 });
      },
      { error: () => undefined }
    );
    assert.equal(await PushSubscription.exists({ _id: expired._id }), null);
    assert.ok(await PushSubscription.exists({ _id: temporaryFailure._id }));
    assert.equal(failedMessages.length, 1);

    await WicketPushNotification.updateOne(
      { matchId: MATCH_ID, seq: result.ball.seq },
      { $set: { nextAttemptAt: new Date(0) } }
    );
    let retryCount = 0;
    await deliverWicketPush(
      MATCH_ID,
      result.ball.seq,
      async () => {
        retryCount += 1;
      },
      { error: () => undefined }
    );
    assert.equal(retryCount, 1);
    const ledger = await WicketPushNotification.findOne({
      matchId: MATCH_ID,
      seq: result.ball.seq,
    }).lean();
    assert.equal(ledger?.status, 'sent');
    assert.equal(ledger?.attempts, 2);
  });

  it('does not await asynchronous push work from the simulator wicket hook', async () => {
    let workFinished = false;
    setSimulatorHooks({
      onWicketPersisted: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        workFinished = true;
      },
    });

    await generateNextBall(MATCH_ID, { isWicket: true, dismissal: 'lbw' });
    assert.equal(workFinished, false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(workFinished, true);
  });
});
