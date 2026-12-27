import mongoose from 'mongoose';
import type { AuthUser } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { Ball } from '../models/Ball.js';
import { LeaderboardEntry } from '../models/LeaderboardEntry.js';
import { Match, type IMatch } from '../models/Match.js';
import { Prediction, type IPrediction, type PredictionBucket } from '../models/Prediction.js';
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

export interface ReconciledOver {
  cycle: number;
  innings: 1 | 2;
  over: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  scoredCount: number;
  voidedCount: number;
}

export interface PredictionReconciliation {
  changedCount: number;
  scoredCount: number;
  voidedCount: number;
  settledOvers: ReconciledOver[];
  leaderboard: Awaited<ReturnType<typeof getLeaderboard>>;
}

function isInningsComplete(
  match: IMatch | null,
  prediction: Pick<IPrediction, 'cycle' | 'innings'>
): boolean {
  if (!match) return true;
  if (match.cycle > prediction.cycle) return true;
  if (match.cycle < prediction.cycle) return false;
  if (match.currentInnings > prediction.innings) return true;
  return match.status === 'completed' && match.currentInnings === prediction.innings;
}

async function applyLeaderboardScore(
  pred: Pick<IPrediction, '_id' | 'matchId' | 'userId' | 'userName'>,
  points: number,
  outcome: 'exact' | 'adjacent' | 'miss'
): Promise<void> {
  const identity = { matchId: pred.matchId, userId: pred.userId };
  try {
    await LeaderboardEntry.updateOne(
      identity,
      { $setOnInsert: { userName: pred.userName } },
      { upsert: true }
    );
  } catch (err) {
    if (!(typeof err === 'object' && err !== null && 'code' in err && err.code === 11000)) {
      throw err;
    }
  }

  await LeaderboardEntry.updateOne(
    { ...identity, settledPredictionIds: { $ne: pred._id } },
    {
      $addToSet: { settledPredictionIds: pred._id },
      $set: { userName: pred.userName },
      $inc: {
        points,
        exactHits: outcome === 'exact' ? 1 : 0,
        adjacentHits: outcome === 'adjacent' ? 1 : 0,
        totalPredictions: 1,
      },
    }
  );
}

export async function reconcilePendingPredictions(
  matchId?: string
): Promise<PredictionReconciliation> {
  const query = matchId ? { matchId, status: 'pending' as const } : { status: 'pending' as const };
  const pending = await Prediction.find(query).sort({ matchId: 1, cycle: 1, innings: 1, over: 1 }).lean();
  if (pending.length === 0) {
    return { changedCount: 0, scoredCount: 0, voidedCount: 0, settledOvers: [], leaderboard: [] };
  }

  const matchIds = [...new Set(pending.map((pred) => pred.matchId))];
  const matches = await Match.find({ matchId: { $in: matchIds } });
  const matchById = new Map<string, IMatch>(matches.map((match) => [match.matchId, match]));
  const groups = new Map<string, typeof pending>();

  for (const prediction of pending) {
    const key = `${prediction.matchId}:${prediction.cycle}:${prediction.innings}:${prediction.over}`;
    const group = groups.get(key) ?? [];
    group.push(prediction);
    groups.set(key, group);
  }

  let scoredCount = 0;
  let voidedCount = 0;
  const settledOvers: ReconciledOver[] = [];

  for (const group of groups.values()) {
    const first = group[0];
    const match = matchById.get(first.matchId) ?? null;
    const balls = await Ball.find({
      matchId: first.matchId,
      cycle: first.cycle,
      innings: first.innings,
      over: first.over,
    })
      .select('totalRuns isLegal')
      .lean();
    const actualRuns = balls.reduce((total, ball) => total + ball.totalRuns, 0);
    const inningsComplete = isInningsComplete(match, first);
    const overComplete = balls.filter((ball) => ball.isLegal).length >= 6;

    if (!overComplete && !inningsComplete) continue;

    if (balls.length === 0) {
      let groupVoidedCount = 0;
      for (const pred of group) {
        const voided = await Prediction.findOneAndUpdate(
          { _id: pred._id, status: 'pending' },
          { $set: { status: 'void', points: 0, actualRuns: null, actualBucket: null, scoredAt: new Date() } }
        );
        if (voided) {
          voidedCount += 1;
          groupVoidedCount += 1;
        }
      }
      settledOvers.push({
        cycle: first.cycle,
        innings: first.innings,
        over: first.over,
        actualRuns: 0,
        actualBucket: getBucketForRuns(0),
        scoredCount: 0,
        voidedCount: groupVoidedCount,
      });
      continue;
    }

    const actualBucket = getBucketForRuns(actualRuns);
    let groupScoredCount = 0;
    for (const pred of group) {
      const { points, outcome } = scorePredictionBucket(pred.bucket, actualBucket);
      await applyLeaderboardScore(pred, points, outcome);
      const scored = await Prediction.findOneAndUpdate(
        { _id: pred._id, status: 'pending' },
        { $set: { status: 'scored', actualRuns, actualBucket, points, scoredAt: new Date() } }
      );
      if (scored) {
        scoredCount += 1;
        groupScoredCount += 1;
      }
    }
    settledOvers.push({
      cycle: first.cycle,
      innings: first.innings,
      over: first.over,
      actualRuns,
      actualBucket,
      scoredCount: groupScoredCount,
      voidedCount: 0,
    });
  }

  const changedCount = scoredCount + voidedCount;
  return {
    changedCount,
    scoredCount,
    voidedCount,
    settledOvers,
    leaderboard: changedCount > 0 && matchId ? await getLeaderboard(matchId) : [],
  };
}

export async function getPendingPredictionMatchIds(): Promise<string[]> {
  return Prediction.distinct('matchId', { status: 'pending' });
}

export async function scoreCompletedOver(
  matchId: string,
  cycle: number,
  innings: 1 | 2,
  over: number
): Promise<ScoredOverSummary> {
  const reconciliation = await reconcilePendingPredictions(matchId);
  const settled = reconciliation.settledOvers.find(
    (item) => item.cycle === cycle && item.innings === innings && item.over === over
  );
  const actualRuns = settled?.actualRuns ?? (await getOverSummaryRuns(matchId, cycle, innings, over));
  const actualBucket = settled?.actualBucket ?? getBucketForRuns(actualRuns);
  return {
    matchId,
    cycle,
    innings,
    over,
    actualRuns,
    actualBucket,
    scoredCount: settled?.scoredCount ?? 0,
    leaderboard: reconciliation.leaderboard,
  };
}
