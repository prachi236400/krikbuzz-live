import mongoose from 'mongoose';
import type { AuthUser } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { Ball } from '../models/Ball.js';
import { LeaderboardEntry } from '../models/LeaderboardEntry.js';
import { Prediction, type PredictionBucket } from '../models/Prediction.js';
import {
  getBucketForRuns,
  isOverLocked,
  scorePredictionBucket,
} from './cricketEngine.js';
import { getMatchOrThrow, getOverSummaryRuns } from './matchService.js';

export interface PlacePredictionInput {
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}

export function serializePrediction(pred: {
  _id: unknown;
  matchId: string;
  cycle: number;
  userId: unknown;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: string;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number;
  createdAt?: Date | string;
  scoredAt?: Date | string | null;
}) {
  return {
    id: String(pred._id),
    matchId: pred.matchId,
    cycle: pred.cycle,
    userId: String(pred.userId),
    userName: pred.userName,
    innings: pred.innings,
    over: pred.over,
    bucket: pred.bucket,
    status: pred.status,
    actualRuns: pred.actualRuns,
    actualBucket: pred.actualBucket,
    points: pred.points,
    createdAt: pred.createdAt instanceof Date ? pred.createdAt.toISOString() : pred.createdAt ?? null,
    scoredAt: pred.scoredAt instanceof Date ? pred.scoredAt.toISOString() : pred.scoredAt ?? null,
  };
}

export async function placePrediction(
  matchId: string,
  user: AuthUser,
  input: PlacePredictionInput
) {
  const match = await getMatchOrThrow(matchId);

  if (match.status === 'completed') {
    throw new HttpError(
      409,
      'This match cycle just completed. Wait for the next cycle to begin.',
      'MATCH_COMPLETED'
    );
  }

  if (input.over < 1 || input.over > match.maxOvers) {
    throw new HttpError(
      400,
      `Over must be between 1 and ${match.maxOvers}`,
      'INVALID_OVER'
    );
  }

  const existingBallInOver = await Ball.exists({
    matchId: match.matchId,
    cycle: match.cycle,
    innings: input.innings,
    over: input.over,
  });

  if (
    isOverLocked(
      match.currentInnings,
      match.inningsState.legalBalls,
      input.innings,
      input.over,
      Boolean(existingBallInOver)
    )
  ) {
    throw new HttpError(
      409,
      `Predictions are locked for Innings ${input.innings}, Over ${input.over}`,
      'OVER_LOCKED'
    );
  }

  const userObjectId = new mongoose.Types.ObjectId(user.id);
  const existingPrediction = await Prediction.findOne({
    matchId: match.matchId,
    cycle: match.cycle,
    userId: userObjectId,
    innings: input.innings,
    over: input.over,
  }).lean();

  if (existingPrediction) {
    throw new HttpError(
      409,
      `You have already predicted Innings ${input.innings}, Over ${input.over}`,
      'DUPLICATE_PREDICTION'
    );
  }

  try {
    const created = await Prediction.create({
      matchId: match.matchId,
      cycle: match.cycle,
      userId: userObjectId,
      userName: user.name,
      innings: input.innings,
      over: input.over,
      bucket: input.bucket,
      status: 'pending',
    });

    return serializePrediction(created);
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: number }).code === 11000
    ) {
      throw new HttpError(
        409,
        `You have already predicted Innings ${input.innings}, Over ${input.over}`,
        'DUPLICATE_PREDICTION'
      );
    }
    throw err;
  }
}

export async function getUserPredictions(matchId: string, userId: string) {
  const match = await getMatchOrThrow(matchId);
  const preds = await Prediction.find({
    matchId,
    userId: new mongoose.Types.ObjectId(userId),
  })
    .sort({ cycle: -1, innings: -1, over: -1 })
    .limit(100)
    .lean();

  return {
    currentCycle: match.cycle,
    predictions: preds.map((p) => serializePrediction(p)),
  };
}

export async function getLeaderboard(matchId: string, limit = 50) {
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const rows = await LeaderboardEntry.find({ matchId })
    .sort({ points: -1, exactHits: -1, adjacentHits: -1, updatedAt: 1 })
    .limit(safeLimit)
    .lean();

  return rows.map((row, index) => ({
    rank: index + 1,
    userId: String(row.userId),
    userName: row.userName,
    points: row.points,
    exactHits: row.exactHits,
    adjacentHits: row.adjacentHits,
    totalPredictions: row.totalPredictions,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  }));
}

export interface ScoredOverSummary {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  scoredCount: number;
  leaderboard: Awaited<ReturnType<typeof getLeaderboard>>;
}

export async function scoreCompletedOver(
  matchId: string,
  cycle: number,
  innings: 1 | 2,
  over: number
): Promise<ScoredOverSummary> {
  const actualRuns = await getOverSummaryRuns(matchId, cycle, innings, over);
  const actualBucket = getBucketForRuns(actualRuns);

  const pending = await Prediction.find({
    matchId,
    cycle,
    innings,
    over,
    status: 'pending',
  });

  if (pending.length === 0) {
    return {
      matchId,
      cycle,
      innings,
      over,
      actualRuns,
      actualBucket,
      scoredCount: 0,
      leaderboard: [],
    };
  }

  const now = new Date();
  let scoredCount = 0;

  for (const pred of pending) {
    const { points, outcome } = scorePredictionBucket(pred.bucket, actualBucket);

    // Atomic transition from pending -> scored prevents double-scoring on retries
    const updated = await Prediction.findOneAndUpdate(
      { _id: pred._id, status: 'pending' },
      {
        $set: {
          status: 'scored',
          actualRuns,
          actualBucket,
          points,
          scoredAt: now,
        },
      },
      { new: true }
    );

    if (!updated) continue;

    scoredCount += 1;
    await LeaderboardEntry.findOneAndUpdate(
      { matchId, userId: pred.userId },
      {
        $set: { userName: pred.userName },
        $inc: {
          points,
          exactHits: outcome === 'exact' ? 1 : 0,
          adjacentHits: outcome === 'adjacent' ? 1 : 0,
          totalPredictions: 1,
        },
      },
      { upsert: true, new: true }
    );
  }

  const leaderboard = await getLeaderboard(matchId);
  return {
    matchId,
    cycle,
    innings,
    over,
    actualRuns,
    actualBucket,
    scoredCount,
    leaderboard,
  };
}
