import { env } from '../config/env.js';
import { HttpError } from '../middleware/errorHandler.js';
import { Ball, type IBall } from '../models/Ball.js';
import { Match, type IMatch } from '../models/Match.js';
import {
  applyBallOutcome,
  createInitialInningsState,
  DEMO_TEAMS,
  generateRandomOutcome,
  getOverNumber,
  type BallOutcomeInput,
} from './cricketEngine.js';

export interface BallBroadcastPayload {
  type: 'ball';
  seq: number;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  ballLabel: string;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  bowler: string;
  runsOffBat: number;
  extras: number;
  extraType: string | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  dismissal: string | null;
  eventType: string;
  inningsScore: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
  };
  commentary: string | null;
  commentaryStatus: string;
  createdAt: string;
  matchState: ReturnType<typeof serializeMatch>;
}

export function serializeBall(ball: IBall | (Record<string, unknown> & { seq: number })) {
  const b = ball as IBall;
  return {
    type: 'ball' as const,
    seq: b.seq,
    matchId: b.matchId,
    cycle: b.cycle,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    ballLabel: b.ballLabel,
    battingTeam: b.battingTeam,
    bowlingTeam: b.bowlingTeam,
    batter: b.batter,
    bowler: b.bowler,
    runsOffBat: b.runsOffBat,
    extras: b.extras,
    extraType: b.extraType,
    totalRuns: b.totalRuns,
    isLegal: b.isLegal,
    isWicket: b.isWicket,
    dismissal: b.dismissal,
    eventType: b.eventType,
    inningsScore: b.inningsScore,
    commentary: b.commentary ?? null,
    commentaryStatus: b.commentaryStatus,
    createdAt: b.createdAt instanceof Date ? b.createdAt.toISOString() : String(b.createdAt),
  };
}

export function serializeMatch(match: IMatch) {
  return {
    matchId: match.matchId,
    title: match.title,
    venue: match.venue,
    format: match.format,
    maxOvers: match.maxOvers,
    teams: match.teams,
    status: match.status,
    cycle: match.cycle,
    currentInnings: match.currentInnings,
    currentOver: getOverNumber(match.inningsState.legalBalls),
    target: match.target,
    lastSeq: Math.max(0, match.nextSeq - 1),
    result: match.result,
    firstInningsSummary: match.firstInningsSummary,
    inningsState: match.inningsState,
    lastBallAt: match.lastBallAt ? match.lastBallAt.toISOString() : null,
    updatedAt: match.updatedAt ? match.updatedAt.toISOString() : null,
  };
}

export async function ensureDemoMatch(matchId: string = env.DEMO_MATCH_ID): Promise<IMatch> {
  const existing = await Match.findOne({ matchId });
  if (existing) return existing;

  const created = await Match.findOneAndUpdate(
    { matchId },
    {
      $setOnInsert: {
        matchId,
        title: 'Mumbai Mavericks vs Bengaluru Blazers',
        venue: 'Wankhede Demo Arena',
        format: 'T20',
        maxOvers: 20,
        teams: DEMO_TEAMS,
        status: 'live',
        cycle: 1,
        currentInnings: 1,
        target: null,
        nextSeq: 1,
        result: null,
        firstInningsSummary: null,
        inningsState: createInitialInningsState(DEMO_TEAMS.a, DEMO_TEAMS.b),
        lastBallAt: null,
      },
    },
    { upsert: true, new: true }
  );

  return created!;
}

export async function getMatchOrThrow(matchId: string): Promise<IMatch> {
  const match = await Match.findOne({ matchId });
  if (!match) {
    throw new HttpError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
  }
  return match;
}

export async function listMatches() {
  const matches = await Match.find().sort({ matchId: 1 });
  return matches.map(serializeMatch);
}

export async function getBallsSince(matchId: string, since: number, limit = 500) {
  const safeSince = Number.isFinite(since) && since >= 0 ? Math.floor(since) : 0;
  const safeLimit = Math.min(Math.max(1, limit), 1000);
  const balls = await Ball.find({ matchId, seq: { $gt: safeSince } })
    .sort({ seq: 1 })
    .limit(safeLimit)
    .lean();

  return balls.map((b) => serializeBall(b as unknown as IBall));
}

export interface SimulateBallResult {
  ball: ReturnType<typeof serializeBall>;
  match: ReturnType<typeof serializeMatch>;
  completedOver: { cycle: number; innings: 1 | 2; over: number } | null;
}

export interface SimulatorHooks {
  onBallCreated?: (payload: BallBroadcastPayload) => void;
  onOverCompleted?: (
    matchId: string,
    completedOver: { cycle: number; innings: 1 | 2; over: number }
  ) => Promise<void>;
  onCommentaryRequested?: (ball: ReturnType<typeof serializeBall>) => void;
}

let activeHooks: SimulatorHooks = {};

export function setSimulatorHooks(hooks: SimulatorHooks): void {
  activeHooks = { ...activeHooks, ...hooks };
}

// Per-match mutex so concurrent interval + admin simulate never race on match state
const matchLocks = new Map<string, Promise<unknown>>();

async function withMatchLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
  const previous = matchLocks.get(matchId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  matchLocks.set(
    matchId,
    previous.then(() => current)
  );
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (matchLocks.get(matchId) === current) {
      matchLocks.delete(matchId);
    }
  }
}

export async function generateNextBall(
  matchId: string,
  outcomeOverride?: BallOutcomeInput
): Promise<SimulateBallResult> {
  return withMatchLock(matchId, async () => {
    const match = await getMatchOrThrow(matchId);

    // If previous cycle completed, roll into a fresh cycle while keeping seq monotonically increasing
    if (match.status === 'completed') {
      match.cycle += 1;
      match.currentInnings = 1;
      match.target = null;
      match.status = 'live';
      match.result = null;
      match.firstInningsSummary = null;
      match.inningsState = createInitialInningsState(match.teams.a, match.teams.b);
    }

    const seq = match.nextSeq;
    const outcome = outcomeOverride ?? generateRandomOutcome();
    const matchPlain = match.toObject();
    const applied = applyBallOutcome(
      {
        maxOvers: matchPlain.maxOvers,
        teams: matchPlain.teams,
        cycle: matchPlain.cycle,
        currentInnings: matchPlain.currentInnings,
        target: matchPlain.target,
        firstInningsSummary: matchPlain.firstInningsSummary,
        inningsState: matchPlain.inningsState,
      },
      outcome
    );
    const now = new Date();

    const ballDoc = await Ball.create({
      matchId: match.matchId,
      seq,
      cycle: match.cycle,
      ...applied.ball,
      commentary: null,
      commentaryStatus: 'pending',
    });

    match.nextSeq = seq + 1;
    match.cycle = applied.nextCycle;
    match.currentInnings = applied.nextInnings;
    match.target = applied.nextTarget;
    match.status = applied.nextStatus;
    match.result = applied.nextResult;
    match.firstInningsSummary = applied.nextFirstInningsSummary;
    match.inningsState = applied.nextInningsState;
    match.lastBallAt = now;
    match.markModified('inningsState');
    match.markModified('firstInningsSummary');
    await match.save();

    const serializedBall = serializeBall(ballDoc);
    const serializedMatch = serializeMatch(match);

    if (activeHooks.onBallCreated) {
      activeHooks.onBallCreated({
        ...serializedBall,
        matchState: serializedMatch,
      });
    }

    if (applied.completedOver && activeHooks.onOverCompleted) {
      await activeHooks.onOverCompleted(match.matchId, applied.completedOver);
    }

    if (activeHooks.onCommentaryRequested) {
      activeHooks.onCommentaryRequested(serializedBall);
    }

    return {
      ball: serializedBall,
      match: serializedMatch,
      completedOver: applied.completedOver,
    };
  });
}

export async function getOverSummaryRuns(
  matchId: string,
  cycle: number,
  innings: 1 | 2,
  over: number
): Promise<number> {
  const balls = await Ball.find({ matchId, cycle, innings, over }).select('totalRuns').lean();
  return balls.reduce((sum, b) => sum + b.totalRuns, 0);
}

export async function buildMatchContextForAI(matchId: string) {
  const match = await getMatchOrThrow(matchId);
  const currentCycleBalls = await Ball.find({ matchId, cycle: match.cycle })
    .sort({ seq: 1 })
    .lean();

  const overTotalsMap = new Map<string, { innings: number; over: number; runs: number; wickets: number }>();
  const wicketsList: Array<{
    innings: number;
    ballLabel: string;
    batter: string;
    bowler: string;
    dismissal: string | null;
  }> = [];

  for (const ball of currentCycleBalls) {
    const key = `${ball.innings}-${ball.over}`;
    const entry = overTotalsMap.get(key) ?? {
      innings: ball.innings,
      over: ball.over,
      runs: 0,
      wickets: 0,
    };
    entry.runs += ball.totalRuns;
    if (ball.isWicket) {
      entry.wickets += 1;
      wicketsList.push({
        innings: ball.innings,
        ballLabel: ball.ballLabel,
        batter: ball.batter,
        bowler: ball.bowler,
        dismissal: ball.dismissal,
      });
    }
    overTotalsMap.set(key, entry);
  }

  const recentBalls = currentCycleBalls.slice(-12).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    ballLabel: b.ballLabel,
    batter: b.batter,
    bowler: b.bowler,
    totalRuns: b.totalRuns,
    eventType: b.eventType,
    isWicket: b.isWicket,
    dismissal: b.dismissal,
    score: `${b.inningsScore.runs}/${b.inningsScore.wickets}`,
  }));

  const topBatters = [...match.inningsState.batterStats]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)
    .slice(0, 5);
  const topBowlers = [...match.inningsState.bowlerStats]
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)
    .slice(0, 5);

  const totalBallsAllTime = await Ball.countDocuments({ matchId });

  return {
    matchId: match.matchId,
    title: match.title,
    venue: match.venue,
    format: match.format,
    status: match.status,
    cycle: match.cycle,
    currentInnings: match.currentInnings,
    target: match.target,
    result: match.result,
    firstInningsSummary: match.firstInningsSummary,
    currentInningsState: {
      battingTeam: match.inningsState.battingTeam,
      bowlingTeam: match.inningsState.bowlingTeam,
      runs: match.inningsState.runs,
      wickets: match.inningsState.wickets,
      overs: match.inningsState.overs,
      legalBalls: match.inningsState.legalBalls,
      runRate: match.inningsState.runRate,
      extras: match.inningsState.extras,
      striker: match.inningsState.striker,
      nonStriker: match.inningsState.nonStriker,
      bowler: match.inningsState.bowler,
    },
    topBatters,
    topBowlers,
    overByOver: Array.from(overTotalsMap.values()),
    wickets: wicketsList,
    recentBalls,
    totalBallsCurrentCycle: currentCycleBalls.length,
    totalBallsStoredAllTime: totalBallsAllTime,
  };
}
