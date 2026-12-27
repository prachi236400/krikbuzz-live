import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { PushSubscription } from '../models/PushSubscription.js';
import { getVapidPublicKey } from '../services/pushNotificationService.js';
import { validateBody } from '../middleware/validate.js';

function isSupportedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (host === 'fcm.googleapis.com' ||
        host === 'web.push.apple.com' ||
        host === 'push.services.mozilla.com' ||
        host.endsWith('.push.services.mozilla.com') ||
        host.endsWith('.notify.windows.com'))
    );
  } catch {
    return false;
  }
}

const endpointSchema = z.object({
  endpoint: z.string().url().max(2048),
});

const subscriptionSchema = endpointSchema.extend({
  expirationTime: z.number().nullable().optional(),
  keys: z
    .object({
      p256dh: z.string().regex(/^[A-Za-z0-9_-]+$/).min(20).max(256),
      auth: z.string().regex(/^[A-Za-z0-9_-]+$/).min(10).max(128),
    })
    .strict(),
});

export function createPushRouter(): Router {
  const router = Router();

  router.get('/vapid-public-key', (_req, res, next) => {
    const publicKey = getVapidPublicKey();
    if (!publicKey) {
      next(new HttpError(503, 'Browser push notifications are not configured', 'PUSH_NOT_CONFIGURED'));
      return;
    }
    res.status(200).json({ publicKey });
  });

  router.post(
    '/subscriptions/status',
    requireAuth,
    validateBody(endpointSchema),
    async (req, res, next) => {
      try {
        const { endpoint } = req.body as z.infer<typeof endpointSchema>;
        if (!isSupportedPushEndpoint(endpoint)) {
          throw new HttpError(
            422,
            'This browser push service is not supported',
            'UNSUPPORTED_PUSH_SERVICE'
          );
        }
        const subscription = await PushSubscription.exists({
          userId: req.user!.id,
          endpoint,
        });
        res.status(200).json({ enabled: Boolean(subscription) });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/subscriptions',
    requireAuth,
    validateBody(subscriptionSchema),
    async (req, res, next) => {
      try {
        const payload = req.body as z.infer<typeof subscriptionSchema>;
        if (!isSupportedPushEndpoint(payload.endpoint)) {
          throw new HttpError(
            422,
            'This browser push service is not supported',
            'UNSUPPORTED_PUSH_SERVICE'
          );
        }
        await PushSubscription.findOneAndUpdate(
          { endpoint: payload.endpoint },
          {
            $set: {
              userId: req.user!.id,
              endpoint: payload.endpoint,
              expirationTime: payload.expirationTime ?? null,
              keys: payload.keys,
            },
          },
          {
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true,
          }
        );
        res.status(201).json({ enabled: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.delete(
    '/subscriptions',
    requireAuth,
    validateBody(endpointSchema),
    async (req, res, next) => {
      try {
        const { endpoint } = req.body as z.infer<typeof endpointSchema>;
        await PushSubscription.deleteOne({ userId: req.user!.id, endpoint });
        res.status(200).json({ enabled: false });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
