import { Router } from 'express';
import { env } from '../config/env.js';
import { getMatchOrThrow } from '../services/matchService.js';
import { getLeaderboard } from '../services/predictionService.js';

export function createLeaderboardRouter(): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const matchId =
        typeof req.query.matchId === 'string' && req.query.matchId.trim() !== ''
          ? req.query.matchId.trim()
          : env.DEMO_MATCH_ID;
      await getMatchOrThrow(matchId);
      const limit =
        typeof req.query.limit === 'string' && Number.isFinite(Number(req.query.limit))
          ? Number(req.query.limit)
          : 50;
      const leaderboard = await getLeaderboard(matchId, limit);
      res.status(200).json({ matchId, leaderboard });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
