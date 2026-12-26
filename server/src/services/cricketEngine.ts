import type { BallEventType, ExtraType } from '../models/Ball.js';
import type {
  BatterStats,
  BowlerStats,
  InningsState,
  InningsSummary,
  TeamInfo,
} from '../models/Match.js';
import type { PredictionBucket } from '../models/Prediction.js';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = [
  '0-3',
  '4-6',
  '7-9',
  '10-12',
  '13-15',
  '16+',
] as const;

export const DEMO_TEAMS: { a: TeamInfo; b: TeamInfo } = {
  a: {
    code: 'MUM',
    name: 'Mumbai Mavericks',
    players: [
      'A. Sharma',
      'R. Verma',
      'S. Iyer',
      'K. Patel',
      'H. Pandya',
      'N. Rana',
      'D. Chahar',
      'J. Bumrah',
      'M. Siraj',
      'R. Bishnoi',
      'T. Boult',
    ],
  },
  b: {
    code: 'BLR',
    name: 'Bengaluru Blazers',
    players: [
      'V. Nair',
      'F. Silva',
      'G. Maxwell',
      'R. Rajat',
      'D. Karthik',
      'S. Ahmed',
      'W. Hasaranga',
      'A. Deep',
      'M. Starc',
      'Y. Chahal',
      'K. Yadav',
    ],
  },
};

export interface BallOutcomeInput {
  runsOffBat?: number;
  extras?: number;
  extraType?: ExtraType;
  isWicket?: boolean;
  dismissal?: string | null;
}

export interface ComputedBall {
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
  extraType: ExtraType;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  dismissal: string | null;
  eventType: BallEventType;
  inningsScore: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
  };
}

export interface MatchSnapshotLike {
  maxOvers: number;
  teams: { a: TeamInfo; b: TeamInfo };
  cycle: number;
  currentInnings: 1 | 2;
  target: number | null;
  firstInningsSummary: InningsSummary | null;
  inningsState: InningsState;
}

export interface AppliedBallResult {
  ball: ComputedBall;
  nextCycle: number;
  nextInnings: 1 | 2;
  nextTarget: number | null;
  nextStatus: 'live' | 'innings_break' | 'completed';
  nextResult: string | null;
  nextFirstInningsSummary: InningsSummary | null;
  nextInningsState: InningsState;
  completedOver: { cycle: number; innings: 1 | 2; over: number } | null;
  inningsEnded: boolean;
  matchEnded: boolean;
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, legalBalls);
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrentOver = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function getOverNumber(legalBallsBeforeBall: number): number {
  return Math.floor(Math.max(0, legalBallsBeforeBall) / 6) + 1;
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 3) return '0-3';
  if (runs <= 6) return '4-6';
  if (runs <= 9) return '7-9';
  if (runs <= 12) return '10-12';
  if (runs <= 15) return '13-15';
  return '16+';
}

export function scorePredictionBucket(
  predicted: PredictionBucket,
  actual: PredictionBucket
): { points: 10 | 3 | 0; outcome: 'exact' | 'adjacent' | 'miss' } {
  const predIndex = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIndex = PREDICTION_BUCKETS.indexOf(actual);
  const distance = Math.abs(predIndex - actualIndex);
  if (distance === 0) return { points: 10, outcome: 'exact' };
  if (distance === 1) return { points: 3, outcome: 'adjacent' };
  return { points: 0, outcome: 'miss' };
}

export function isOverLocked(
  currentInnings: 1 | 2,
  currentLegalBalls: number,
  targetInnings: 1 | 2,
  targetOver: number,
  hasBallInTargetOver = false
): boolean {
  if (currentInnings > targetInnings) return true;
  if (currentInnings < targetInnings) return false;
  if (hasBallInTargetOver) return true;
  // Over N begins once any delivery occurs at or after (N - 1) * 6 legal balls
  const overStartLegalBalls = (targetOver - 1) * 6;
  return currentLegalBalls > overStartLegalBalls;
}

export function createInitialInningsState(battingTeam: TeamInfo, bowlingTeam: TeamInfo): InningsState {
  const striker = battingTeam.players[0];
  const nonStriker = battingTeam.players[1];
  const bowler = bowlingTeam.players[bowlingTeam.players.length - 1];

  return {
    battingTeam: battingTeam.code,
    bowlingTeam: bowlingTeam.code,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: 0,
    striker,
    nonStriker,
    bowler,
    nextBatterIndex: 2,
    lastOverBowler: '',
    batterStats: [
      createEmptyBatter(striker, battingTeam.code),
      createEmptyBatter(nonStriker, battingTeam.code),
    ],
    bowlerStats: [createEmptyBowler(bowler, bowlingTeam.code)],
  };
}

function createEmptyBatter(name: string, team: string): BatterStats {
  return {
    name,
    team,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    isOut: false,
    dismissal: null,
  };
}

function createEmptyBowler(name: string, team: string): BowlerStats {
  return {
    name,
    team,
    legalBalls: 0,
    runsConceded: 0,
    wickets: 0,
  };
}

function getTeamByCode(teams: { a: TeamInfo; b: TeamInfo }, code: string): TeamInfo {
  return teams.a.code === code ? teams.a : teams.b;
}

function pickNextBowler(bowlingTeam: TeamInfo, previousBowler: string, overNumber: number): string {
  const pool = bowlingTeam.players.slice(6); // Last 5 players act as primary bowlers
  const candidates = pool.length > 1 ? pool : bowlingTeam.players;
  const preferred = candidates[overNumber % candidates.length];
  if (preferred !== previousBowler) return preferred;
  const fallback = candidates.find((p) => p !== previousBowler);
  return fallback ?? preferred;
}

function deriveEventType(
  runsOffBat: number,
  extraType: ExtraType,
  isWicket: boolean
): BallEventType {
  if (isWicket) return 'wicket';
  if (extraType === 'wd') return 'wide';
  if (extraType === 'nb') return 'noball';
  if (extraType === 'b') return 'bye';
  if (extraType === 'lb') return 'legbye';
  if (runsOffBat === 6) return 'six';
  if (runsOffBat === 4) return 'four';
  if (runsOffBat === 0) return 'dot';
  return 'run';
}

const DISMISSALS = ['caught behind', 'bowled', 'lbw', 'caught at long-on', 'caught at mid-off'];

export function generateRandomOutcome(rng: () => number = Math.random): BallOutcomeInput {
  const roll = rng();
  if (roll < 0.28) return { runsOffBat: 0 };
  if (roll < 0.56) return { runsOffBat: 1 };
  if (roll < 0.68) return { runsOffBat: 2 };
  if (roll < 0.70) return { runsOffBat: 3 };
  if (roll < 0.82) return { runsOffBat: 4 };
  if (roll < 0.89) return { runsOffBat: 6 };
  if (roll < 0.94) {
    const dismissal = DISMISSALS[Math.floor(rng() * DISMISSALS.length)];
    return { runsOffBat: 0, isWicket: true, dismissal };
  }
  if (roll < 0.965) return { extraType: 'wd', extras: 1 };
  if (roll < 0.985) {
    const nbBatRuns = rng() < 0.4 ? 1 : rng() < 0.65 ? 4 : 0;
    return { extraType: 'nb', extras: 1, runsOffBat: nbBatRuns };
  }
  return { extraType: rng() < 0.5 ? 'lb' : 'b', extras: 1 };
}

export function applyBallOutcome(
  match: MatchSnapshotLike,
  outcome: BallOutcomeInput
): AppliedBallResult {
  const battingTeam = getTeamByCode(match.teams, match.inningsState.battingTeam);
  const bowlingTeam = getTeamByCode(match.teams, match.inningsState.bowlingTeam);

  const state: InningsState = {
    ...match.inningsState,
    batterStats: match.inningsState.batterStats.map((b) => ({ ...b })),
    bowlerStats: match.inningsState.bowlerStats.map((b) => ({ ...b })),
  };

  const extraType: ExtraType = outcome.extraType ?? null;
  const isLegal = extraType !== 'wd' && extraType !== 'nb';
  const runsOffBat =
    extraType === 'wd' || extraType === 'b' || extraType === 'lb'
      ? 0
      : Math.max(0, outcome.runsOffBat ?? 0);
  const extras =
    extraType === 'wd' || extraType === 'nb'
      ? Math.max(1, outcome.extras ?? 1)
      : extraType === 'b' || extraType === 'lb'
        ? Math.max(1, outcome.extras ?? 1)
        : 0;
  const isWicket = Boolean(outcome.isWicket) && isLegal;
  const effectiveRunsOffBat = isWicket ? 0 : runsOffBat;
  const totalRuns = effectiveRunsOffBat + extras;
  const dismissal = isWicket ? (outcome.dismissal ?? `c & b ${state.bowler}`) : null;

  const legalBallsBefore = state.legalBalls;
  const over = getOverNumber(legalBallsBefore);
  const nextLegalBalls = isLegal ? legalBallsBefore + 1 : legalBallsBefore;
  const ballInOver = isLegal ? ((nextLegalBalls - 1) % 6) + 1 : legalBallsBefore % 6;
  const suffix = extraType ? extraType : isWicket ? 'W' : '';
  const ballLabel = `${over - 1}.${isLegal ? ballInOver : ballInOver}${suffix}`;

  const strikerName = state.striker;
  const bowlerName = state.bowler;

  let batterEntry = state.batterStats.find((b) => b.name === strikerName);
  if (!batterEntry) {
    batterEntry = createEmptyBatter(strikerName, battingTeam.code);
    state.batterStats.push(batterEntry);
  }
  if (extraType !== 'wd') {
    batterEntry.balls += 1;
  }
  batterEntry.runs += effectiveRunsOffBat;
  if (effectiveRunsOffBat === 4) batterEntry.fours += 1;
  if (effectiveRunsOffBat === 6) batterEntry.sixes += 1;
  if (isWicket) {
    batterEntry.isOut = true;
    batterEntry.dismissal = dismissal;
  }

  let bowlerEntry = state.bowlerStats.find((b) => b.name === bowlerName);
  if (!bowlerEntry) {
    bowlerEntry = createEmptyBowler(bowlerName, bowlingTeam.code);
    state.bowlerStats.push(bowlerEntry);
  }
  if (isLegal) bowlerEntry.legalBalls += 1;
  if (extraType !== 'b' && extraType !== 'lb') {
    bowlerEntry.runsConceded += totalRuns;
  }
  if (isWicket) bowlerEntry.wickets += 1;

  state.runs += totalRuns;
  state.extras += extras;
  state.legalBalls = nextLegalBalls;
  if (isWicket) state.wickets = Math.min(10, state.wickets + 1);
  state.overs = formatOvers(state.legalBalls);
  state.runRate = calculateRunRate(state.runs, state.legalBalls);

  const eventType = deriveEventType(effectiveRunsOffBat, extraType, isWicket);
  const ball: ComputedBall = {
    innings: match.currentInnings,
    over,
    ballInOver,
    ballLabel,
    battingTeam: battingTeam.code,
    bowlingTeam: bowlingTeam.code,
    batter: strikerName,
    bowler: bowlerName,
    runsOffBat: effectiveRunsOffBat,
    extras,
    extraType,
    totalRuns,
    isLegal,
    isWicket,
    dismissal,
    eventType,
    inningsScore: {
      runs: state.runs,
      wickets: state.wickets,
      legalBalls: state.legalBalls,
      overs: state.overs,
      runRate: state.runRate,
    },
  };

  // Bring in new batter on wicket (if fewer than 10 wickets)
  if (isWicket && state.wickets < 10 && state.nextBatterIndex < battingTeam.players.length) {
    const newBatter = battingTeam.players[state.nextBatterIndex];
    state.nextBatterIndex += 1;
    state.striker = newBatter;
    state.batterStats.push(createEmptyBatter(newBatter, battingTeam.code));
  }

  // Rotate strike on odd runs scored off bat or odd extras
  const strikeRuns = extraType === 'nb' ? effectiveRunsOffBat : totalRuns;
  if (!isWicket && strikeRuns % 2 === 1) {
    const temp = state.striker;
    state.striker = state.nonStriker;
    state.nonStriker = temp;
  }

  const maxBalls = match.maxOvers * 6;
  const reachedTarget =
    match.currentInnings === 2 && match.target !== null && state.runs >= match.target;
  const inningsEnded =
    state.wickets >= 10 || state.legalBalls >= maxBalls || reachedTarget;
  const overCompleted = isLegal && state.legalBalls > 0 && state.legalBalls % 6 === 0;

  const completedOver =
    overCompleted || inningsEnded
      ? { cycle: match.cycle, innings: match.currentInnings, over }
      : null;

  // End-of-over strike rotation & bowler change when innings continues
  if (overCompleted && !inningsEnded) {
    const temp = state.striker;
    state.striker = state.nonStriker;
    state.nonStriker = temp;
    state.lastOverBowler = state.bowler;
    state.bowler = pickNextBowler(bowlingTeam, state.bowler, over);
    if (!state.bowlerStats.some((b) => b.name === state.bowler)) {
      state.bowlerStats.push(createEmptyBowler(state.bowler, bowlingTeam.code));
    }
  }

  if (!inningsEnded) {
    return {
      ball,
      nextCycle: match.cycle,
      nextInnings: match.currentInnings,
      nextTarget: match.target,
      nextStatus: 'live',
      nextResult: null,
      nextFirstInningsSummary: match.firstInningsSummary,
      nextInningsState: state,
      completedOver,
      inningsEnded: false,
      matchEnded: false,
    };
  }

  // Innings 1 completed -> move immediately to Innings 2
  if (match.currentInnings === 1) {
    const summary: InningsSummary = {
      innings: 1,
      battingTeam: state.battingTeam,
      bowlingTeam: state.bowlingTeam,
      runs: state.runs,
      wickets: state.wickets,
      legalBalls: state.legalBalls,
      overs: state.overs,
      runRate: state.runRate,
      extras: state.extras,
      completed: true,
    };
    return {
      ball,
      nextCycle: match.cycle,
      nextInnings: 2,
      nextTarget: state.runs + 1,
      nextStatus: 'live',
      nextResult: null,
      nextFirstInningsSummary: summary,
      nextInningsState: createInitialInningsState(bowlingTeam, battingTeam),
      completedOver,
      inningsEnded: true,
      matchEnded: false,
    };
  }

  // Innings 2 completed -> compute match result; next tick rolls into a fresh cycle
  const target = match.target ?? (match.firstInningsSummary?.runs ?? 0) + 1;
  const firstInningsRuns = target - 1;
  let result: string;
  if (state.runs >= target) {
    const wicketsLeft = Math.max(0, 10 - state.wickets);
    result = `${battingTeam.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
  } else if (state.runs < firstInningsRuns) {
    const runMargin = firstInningsRuns - state.runs;
    result = `${bowlingTeam.name} won by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
  } else {
    result = 'Match tied';
  }

  return {
    ball,
    nextCycle: match.cycle,
    nextInnings: 2,
    nextTarget: match.target,
    nextStatus: 'completed',
    nextResult: result,
    nextFirstInningsSummary: match.firstInningsSummary,
    nextInningsState: state,
    completedOver,
    inningsEnded: true,
    matchEnded: true,
  };
}
