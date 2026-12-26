import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  generateNextBall,
  getBallsSince,
  getMatchOrThrow,
  listMatches,
  serializeMatch,
} from '../services/matchService.js';
import {
  getLeaderboard,
  getUserPredictions,
  placePrediction,
} from '../services/predictionService.js';

const simulateSchema = z
  .object({
    runsOffBat: z.number().int().min(0).max(6).optional(),
    extras: z.number().int().min(0).max(5).optional(),
    extraType: z.enum(['wd', 'nb', 'b', 'lb']).nullable().optional(),
    isWicket: z.boolean().optional(),
    dismissal: z.string().trim().max(80).nullable().optional(),
  })
  .optional();

const predictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(['0-3', '4-6', '7-9', '10-12', '13-15', '16+']),
});

export function createMatchesRouter(): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const matches = await listMatches();
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const match = await getMatchOrThrow(req.params.id);
      res.status(200).json({ match: serializeMatch(match) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      await getMatchOrThrow(matchId);

      const sinceParam = req.query.since;
      const since =
        typeof sinceParam === 'string' && sinceParam.trim() !== ''
          ? Number(sinceParam)
          : 0;
      const limitParam = req.query.limit;
      const limit =
        typeof limitParam === 'string' && limitParam.trim() !== ''
          ? Number(limitParam)
          : 500;

      const balls = await getBallsSince(
        matchId,
        Number.isFinite(since) && since >= 0 ? since : 0,
        Number.isFinite(limit) && limit > 0 ? limit : 500
      );
      res.status(200).json({
        matchId,
        since: Number.isFinite(since) && since >= 0 ? Math.floor(since) : 0,
        count: balls.length,
        balls,
      });
    } catch (err) {
      next(err);
    }
  });

  // Predictions (fan/admin authenticated)
  router.get('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const data = await getUserPredictions(req.params.id as string, req.user!.id);
      res.status(200).json({ matchId: req.params.id, ...data });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/predictions',
    requireAuth,
    validateBody(predictionSchema),
    async (req, res, next) => {
      try {
        const body = req.body as z.infer<typeof predictionSchema>;
        const prediction = await placePrediction(req.params.id as string, req.user!, body);
        res.status(201).json({ prediction });
      } catch (err) {
        next(err);
      }
    }
  );

  // Match leaderboard
  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = req.params.id as string;
      await getMatchOrThrow(matchId);
      const leaderboard = await getLeaderboard(matchId);
      res.status(200).json({ matchId, leaderboard });
    } catch (err) {
      next(err);
    }
  });

  // Admin-only manual delivery trigger
  router.post(
    '/:id/simulate',
    requireAuth,
    requireAdmin,
    validateBody(simulateSchema),
    async (req, res, next) => {
      try {
        const matchId = req.params.id as string;
        const body = req.body as z.infer<typeof simulateSchema>;
        const override =
          body && Object.keys(body).length > 0 ? body : undefined;
        const result = await generateNextBall(matchId, override);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
