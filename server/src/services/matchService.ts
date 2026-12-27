import { env } from '../config/env.js';
import { HttpError } from '../middleware/errorHandler.js';
import { Ball, type IBall } from '../models/Ball.js';
import {
  Match,
  type IMatch,
  type PendingBallTransition,
} from '../models/Match.js';
import {
  applyBallOutcome,
  createInitialInningsState,
  DEMO_TEAMS,
  generateRandomOutcome,
  getOverNumber,
  type AppliedBallResult,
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
    { upsert: true, returnDocument: 'after' }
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
  onBallPersistedBeforeMatchCommit?: (matchId: string, seq: number) => void;
  onWicketPersisted?: (matchId: string, seq: number) => void;
  onOverCompleted?: (
    matchId: string,
    completedOver: { cycle: number; innings: 1 | 2; over: number }
  ) => Promise<void>;
  onInningsEnded?: (matchId: string, cycle: number, innings: 1 | 2) => void;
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
  const queued = previous.then(() => current);
  matchLocks.set(matchId, queued);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (matchLocks.get(matchId) === queued) {
      matchLocks.delete(matchId);
    }
  }
}

interface CompletedBallTransition {
  committed: boolean;
  ball: IBall;
  match: IMatch;
  applied: AppliedBallResult;
  completedCycle: number;
  completedInnings: 1 | 2;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

function getAppliedTransition(
  match: IMatch,
  transition: PendingBallTransition
): {
  applied: AppliedBallResult;
  completedCycle: number;
  completedInnings: 1 | 2;
} {
const plainMatch = match.toObject();
  if (
  plainMatch.nextSeq !== transition.seq ||
  plainMatch.cycle !== transition.cycle ||
  plainMatch.currentInnings !== transition.innings ||
  plainMatch.status !== transition.status
  ) {
    throw new Error(`Pending ball transition does not match the stored match state for '${match.matchId}'.`);
  }

  const workingState = {
  maxOvers: plainMatch.maxOvers,
  teams: plainMatch.teams,
  cycle: plainMatch.cycle,
  currentInnings: plainMatch.currentInnings,
  target: plainMatch.target,
  firstInningsSummary: plainMatch.firstInningsSummary,
  inningsState: plainMatch.inningsState,
  };
if (plainMatch.status === 'completed') {
    workingState.cycle += 1;
    workingState.currentInnings = 1;
    workingState.target = null;
    workingState.firstInningsSummary = null;
  workingState.inningsState = createInitialInningsState(plainMatch.teams.a, plainMatch.teams.b);
  }

  const completedCycle = workingState.cycle;
  const completedInnings = workingState.currentInnings;
  const applied = applyBallOutcome(workingState, transition.outcome);
  return { applied, completedCycle, completedInnings };
}

function assertPersistedBallMatches(
  ball: IBall,
  expected: ReturnType<typeof applyBallOutcome>['ball'],
  cycle: number
): void {
  const scalarFields = [
    'innings',
    'over',
    'ballInOver',
    'ballLabel',
    'battingTeam',
    'bowlingTeam',
    'batter',
    'bowler',
    'runsOffBat',
    'extras',
    'extraType',
    'totalRuns',
    'isLegal',
    'isWicket',
    'dismissal',
    'eventType',
  ] as const;
  if (ball.cycle !== cycle || scalarFields.some((field) => ball[field] !== expected[field])) {
    throw new Error(`Stored ball conflicts with pending transition ${ball.matchId}:${ball.seq}.`);
  }
  for (const key of ['runs', 'wickets', 'legalBalls', 'overs', 'runRate'] as const) {
    if (ball.inningsScore[key] !== expected.inningsScore[key]) {
      throw new Error(`Stored ball score conflicts with pending transition ${ball.matchId}:${ball.seq}.`);
    }
  }
}

async function ensureTransitionBall(
  matchId: string,
  transition: PendingBallTransition,
  applied: AppliedBallResult,
  completedCycle: number
): Promise<IBall> {
  let ball = await Ball.findOne({ matchId, seq: transition.seq });
  if (!ball) {
    try {
      ball = await Ball.create({
        matchId,
        seq: transition.seq,
        cycle: completedCycle,
        ...applied.ball,
        commentary: null,
        commentaryStatus: 'pending',
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      ball = await Ball.findOne({ matchId, seq: transition.seq });
      if (!ball) throw error;
    }
  }
  assertPersistedBallMatches(ball, applied.ball, completedCycle);
  return ball;
}

async function completePendingBallTransition(
  matchId: string
): Promise<CompletedBallTransition | null> {
  const match = await Match.findOne({ matchId });
  const transition = match?.pendingBallTransition;
  if (!match || !transition) return null;

  const { applied, completedCycle, completedInnings } = getAppliedTransition(match, transition);
  const ball = await ensureTransitionBall(matchId, transition, applied, completedCycle);
  activeHooks.onBallPersistedBeforeMatchCommit?.(matchId, transition.seq);

  const committedMatch = await Match.findOneAndUpdate(
    {
      matchId,
      nextSeq: transition.seq,
      cycle: transition.cycle,
      currentInnings: transition.innings,
      status: transition.status,
      'pendingBallTransition.seq': transition.seq,
    },
    {
      $set: {
        nextSeq: transition.seq + 1,
        cycle: applied.nextCycle,
        currentInnings: applied.nextInnings,
        target: applied.nextTarget,
        status: applied.nextStatus,
        result: applied.nextResult,
        firstInningsSummary: applied.nextFirstInningsSummary,
        inningsState: applied.nextInningsState,
        lastBallAt: ball.createdAt,
      },
      $unset: { pendingBallTransition: 1 },
    },
    { returnDocument: 'after', runValidators: true }
  );

  if (committedMatch) {
    return { committed: true, ball, match: committedMatch, applied, completedCycle, completedInnings };
  }

  const currentMatch = await Match.findOne({ matchId });
  if (
    currentMatch &&
    currentMatch.nextSeq > transition.seq &&
    currentMatch.pendingBallTransition?.seq !== transition.seq
  ) {
    return { committed: false, ball, match: currentMatch, applied, completedCycle, completedInnings };
  }
  throw new Error(`Could not commit pending ball transition ${matchId}:${transition.seq}.`);
}

async function publishCompletedBallTransition(
  transition: CompletedBallTransition
): Promise<void> {
  if (!transition.committed) return;
  const serializedBall = serializeBall(transition.ball);
  const serializedMatch = serializeMatch(transition.match);

  activeHooks.onBallCreated?.({
    ...serializedBall,
    matchState: serializedMatch,
  });
  if (transition.ball.isWicket) {
    activeHooks.onWicketPersisted?.(transition.ball.matchId, transition.ball.seq);
  }
  if (transition.applied.inningsEnded) {
    activeHooks.onInningsEnded?.(
      transition.ball.matchId,
      transition.completedCycle,
      transition.completedInnings
    );
  }
  if (transition.applied.completedOver && activeHooks.onOverCompleted) {
    await activeHooks.onOverCompleted(transition.ball.matchId, transition.applied.completedOver);
  }
  activeHooks.onCommentaryRequested?.(serializedBall);
}

export async function generateNextBall(
  matchId: string,
  outcomeOverride?: BallOutcomeInput
): Promise<SimulateBallResult> {
  return withMatchLock(matchId, async () => {
    const recovered = await completePendingBallTransition(matchId);
    if (recovered?.committed) await publishCompletedBallTransition(recovered);

    const match = await getMatchOrThrow(matchId);
    if (match.pendingBallTransition) {
      throw new HttpError(409, 'A delivery is already being committed for this match.', 'BALL_TRANSITION_IN_PROGRESS');
    }

    const seq = match.nextSeq;
    const outcome = outcomeOverride ?? generateRandomOutcome();
    const transition: PendingBallTransition = {
      seq,
      cycle: match.cycle,
      innings: match.currentInnings,
      status: match.status,
      outcome,
    };
    const reserved = await Match.findOneAndUpdate(
      {
        matchId,
        nextSeq: seq,
        cycle: transition.cycle,
        currentInnings: transition.innings,
        status: transition.status,
        pendingBallTransition: null,
      },
      { $set: { pendingBallTransition: transition } },
      { returnDocument: 'after', runValidators: true }
    );
    if (!reserved) {
      throw new HttpError(409, 'Another delivery is already being committed for this match.', 'BALL_TRANSITION_IN_PROGRESS');
    }

    const completed = await completePendingBallTransition(matchId);
    if (!completed?.committed) {
      throw new HttpError(409, 'Another server committed this delivery.', 'BALL_TRANSITION_ALREADY_COMMITTED');
    }
    await publishCompletedBallTransition(completed);

    return {
      ball: serializeBall(completed.ball),
      match: serializeMatch(completed.match),
      completedOver: completed.applied.completedOver,
    };
  });
}

export async function recoverPendingBallTransitions(): Promise<number> {
  const pendingMatches = await Match.find({ pendingBallTransition: { $type: 'object' } })
    .select('matchId')
    .lean();
  let recoveredCount = 0;
  for (const { matchId } of pendingMatches) {
    await withMatchLock(matchId, async () => {
      const completed = await completePendingBallTransition(matchId);
      if (!completed?.committed) return;
      await publishCompletedBallTransition(completed);
      recoveredCount += 1;
    });
  }
  return recoveredCount;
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
