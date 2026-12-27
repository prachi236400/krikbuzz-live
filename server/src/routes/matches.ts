import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { createChatRateLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { ChatMessage } from '../models/ChatMessage.js';
import { askTheMatch, moderateChatMessage } from '../services/geminiService.js';
import { listInningsSummaries } from '../services/inningsSummaryService.js';
import {
  buildMatchContextForAI,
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

export interface MatchesRouterDeps {
  onChatMessage?: (matchId: string, message: Record<string, unknown>) => void;
  moderateChatMessage?: typeof moderateChatMessage;
}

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
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(280, 'Message cannot exceed 280 characters'),
});

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Question must be at least 3 characters')
    .max(300, 'Question cannot exceed 300 characters'),
});

export function createMatchesRouter(deps: MatchesRouterDeps = {}): Router {
  const router = Router();
  const chatRateLimiter = createChatRateLimiter();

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

  router.get('/:id/innings-summaries', async (req, res, next) => {
    try {
      const matchId = req.params.id as string;
      await getMatchOrThrow(matchId);
      const summaries = await listInningsSummaries(matchId);
      res.status(200).json({ matchId, summaries });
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

  // Fan chat (rate-limited 5 msgs / 10s / user, AI-moderated -> HTTP 422 on abuse)
  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = req.params.id as string;
      await getMatchOrThrow(matchId);
      const messages = await ChatMessage.find({ matchId })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();

      const serialized = messages.reverse().map((m) => ({
        id: String(m._id),
        matchId: m.matchId,
        userId: String(m.userId),
        userName: m.userName,
        role: m.role,
        text: m.text,
        createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
      }));

      res.status(200).json({ matchId, messages: serialized });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/chat',
    requireAuth,
    validateBody(chatSchema),
    chatRateLimiter,
    async (req, res, next) => {
      try {
        const matchId = req.params.id as string;
        await getMatchOrThrow(matchId);
        const { text } = req.body as z.infer<typeof chatSchema>;

        const moderation = await (deps.moderateChatMessage ?? moderateChatMessage)(text);
        if (moderation.degradedReason && moderation.degradedReason !== 'unconfigured') {
          throw new HttpError(
            503,
            'Chat moderation is temporarily unavailable. Please try again shortly.',
            'MODERATION_UNAVAILABLE',
            { source: moderation.source, reason: moderation.degradedReason }
          );
        }
        if (!moderation.allowed) {
          throw new HttpError(
            422,
            moderation.reason ?? 'Message blocked by chat moderation',
            'MODERATION_BLOCKED',
            { source: moderation.source }
          );
        }

        const created = await ChatMessage.create({
          matchId,
          userId: req.user!.id,
          userName: req.user!.name,
          role: req.user!.role,
          text,
          moderationStatus: 'approved',
        });

        const message = {
          id: String(created._id),
          matchId: created.matchId,
          userId: String(created.userId),
          userName: created.userName,
          role: created.role,
          text: created.text,
          createdAt: created.createdAt.toISOString(),
        };

        deps.onChatMessage?.(matchId, message);
        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    }
  );

  // Grounded Ask the Match Q&A
  router.post('/:id/ask', validateBody(askSchema), async (req, res, next) => {
    try {
      const matchId = req.params.id as string;
      const { question } = req.body as z.infer<typeof askSchema>;
      const context = await buildMatchContextForAI(matchId);
      const result = await askTheMatch(context, question);

      res.status(200).json({
        matchId,
        question,
        answer: result.answer,
        refused: result.refused,
        source: result.source,
        groundedOn: {
          cycle: context.cycle,
          innings: context.currentInnings,
          score: `${context.currentInningsState.runs}/${context.currentInningsState.wickets}`,
          overs: context.currentInningsState.overs,
          ballsAnalyzed: context.totalBallsCurrentCycle,
        },
      });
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
