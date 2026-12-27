import { sendNotification, setVapidDetails } from 'web-push';
import type { PushSubscription as WebPushSubscription } from 'web-push';
import { env } from '../config/env.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { PushSubscription } from '../models/PushSubscription.js';
import { WicketPushNotification } from '../models/WicketPushNotification.js';

const DELIVERY_LEASE_MS = 60_000;
const RETRY_DELAY_MS = 30_000;

export interface WicketPushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  matchId: string;
  seq: number;
}

export type PushSender = (
  subscription: WebPushSubscription,
  payload: string
) => Promise<unknown>;

let webPushReady = false;

export function initializePushNotifications(): boolean {
  if (!env.VAPID_PUBLIC_KEY) return false;
  setVapidDetails(
    env.VAPID_SUBJECT,
    env.VAPID_PUBLIC_KEY,
    env.VAPID_PRIVATE_KEY
  );
  webPushReady = true;
  return true;
}

function isExpiredSubscriptionError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    (error.statusCode === 404 || error.statusCode === 410)
  );
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : 'Push service request failed';
}

function createWicketPayload(
  matchId: string,
  seq: number,
  matchTitle: string,
  ball: {
    battingTeam: string;
    batter: string;
    dismissal: string | null;
    inningsScore: { runs: number; wickets: number; overs: string };
  }
): WicketPushPayload {
  const dismissal = ball.dismissal ? ` (${ball.dismissal})` : '';
  return {
    title: `Wicket — ${matchTitle}`,
    body: `${ball.batter} dismissed${dismissal}. ${ball.battingTeam}: ${ball.inningsScore.runs}/${ball.inningsScore.wickets} (${ball.inningsScore.overs} ov).`,
    tag: `wicket-${matchId}-${seq}`,
    url: `/?matchId=${encodeURIComponent(matchId)}`,
    matchId,
    seq,
  };
}

async function getOrCreateNotification(matchId: string, seq: number) {
  const subscriptionIds = await PushSubscription.find().select('_id').lean();
  try {
    return await WicketPushNotification.findOneAndUpdate(
      { matchId, seq },
      {
        $setOnInsert: {
          matchId,
          seq,
          status: 'pending',
          recipientSubscriptionIds: subscriptionIds.map((subscription) => subscription._id),
          completedSubscriptionIds: [],
          attempts: 0,
          leaseUntil: null,
          nextAttemptAt: new Date(0),
          lastError: null,
          completedAt: null,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 11000
    ) {
      const existing = await WicketPushNotification.findOne({ matchId, seq });
      if (existing) return existing;
    }
    throw error;
  }
}

export async function deliverWicketPush(
  matchId: string,
  seq: number,
  sender: PushSender = sendNotification,
  logger: Pick<Console, 'error'> = console
): Promise<void> {
  const ball = await Ball.findOne({ matchId, seq }).lean();
  if (!ball?.isWicket) return;

  const match = await Match.findOne({ matchId }).select('title').lean();
  if (!match) return;

  const notification = await getOrCreateNotification(matchId, seq);
  const now = new Date();
  const claimed = await WicketPushNotification.findOneAndUpdate(
    {
      _id: notification._id,
      $or: [
        { status: 'pending' },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseUntil: { $lte: now } },
      ],
    },
    {
      $set: { status: 'processing', leaseUntil: new Date(now.getTime() + DELIVERY_LEASE_MS) },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  );
  if (!claimed) return;

  const completed = new Set(claimed.completedSubscriptionIds.map(String));
  const subscriptions = await PushSubscription.find({
    _id: { $in: claimed.recipientSubscriptionIds },
  })
    .select('+endpoint +keys.p256dh +keys.auth')
    .lean();
  const existingIds = new Set(subscriptions.map((subscription) => String(subscription._id)));
  const missingIds = claimed.recipientSubscriptionIds.filter((id) => !existingIds.has(String(id)));
  if (missingIds.length > 0) {
    await WicketPushNotification.updateOne(
      { _id: claimed._id },
      { $addToSet: { completedSubscriptionIds: { $each: missingIds } } }
    );
    missingIds.forEach((id) => completed.add(String(id)));
  }

  const payload = JSON.stringify(createWicketPayload(matchId, seq, match.title, ball));
  let firstFailure: string | null = null;
  for (const subscription of subscriptions) {
    const subscriptionId = String(subscription._id);
    if (completed.has(subscriptionId)) continue;
    const webPushSubscription: WebPushSubscription = {
      endpoint: subscription.endpoint,
      expirationTime: subscription.expirationTime,
      keys: subscription.keys,
    };
    try {
      await sender(webPushSubscription, payload);
      await WicketPushNotification.updateOne(
        { _id: claimed._id },
        { $addToSet: { completedSubscriptionIds: subscription._id } }
      );
      completed.add(subscriptionId);
    } catch (error) {
      if (isExpiredSubscriptionError(error)) {
        await PushSubscription.deleteOne({ _id: subscription._id });
        await WicketPushNotification.updateOne(
          { _id: claimed._id },
          { $addToSet: { completedSubscriptionIds: subscription._id } }
        );
        completed.add(subscriptionId);
      } else {
        firstFailure ??= getErrorMessage(error);
        logger.error(
          `Wicket push delivery failed for match=${matchId} seq=${seq} subscription=${subscriptionId}: ${getErrorMessage(error)}`
        );
      }
    }
  }

  const allRecipientsCompleted = claimed.recipientSubscriptionIds.every((id) =>
    completed.has(String(id))
  );
  if (allRecipientsCompleted) {
    await WicketPushNotification.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'sent',
          leaseUntil: null,
          lastError: null,
          completedAt: new Date(),
        },
      }
    );
  } else {
    await WicketPushNotification.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'failed',
          leaseUntil: null,
          nextAttemptAt: new Date(Date.now() + RETRY_DELAY_MS),
          lastError: firstFailure ?? 'One or more push subscriptions were not processed',
        },
      }
    );
  }
}

export function enqueueWicketPush(matchId: string, seq: number): void {
  if (!webPushReady) return;
  setImmediate(() => {
    void deliverWicketPush(matchId, seq).catch((error: unknown) => {
      console.error(`Wicket push processing failed for match=${matchId} seq=${seq}:`, error);
    });
  });
}

export async function recoverPendingWicketPushes(limit = 100): Promise<number> {
  if (!webPushReady) return 0;
  const now = new Date();
  const pending = await WicketPushNotification.find({
    $or: [
      { status: 'pending' },
      { status: 'failed', nextAttemptAt: { $lte: now } },
      { status: 'processing', leaseUntil: { $lte: now } },
    ],
  })
    .select('matchId seq')
    .sort({ createdAt: 1 })
    .limit(limit)
    .lean();
  for (const notification of pending) {
    enqueueWicketPush(notification.matchId, notification.seq);
  }
  return pending.length;
}

export function getVapidPublicKey(): string | null {
  return env.VAPID_PUBLIC_KEY || null;
}
