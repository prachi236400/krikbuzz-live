import mongoose, { Schema, type Document } from 'mongoose';
import type { ExtraType } from './Ball.js';

export type MatchStatus = 'live' | 'innings_break' | 'completed';

export interface PendingBallTransition {
  seq: number;
  cycle: number;
  innings: 1 | 2;
  status: MatchStatus;
  outcome: {
    runsOffBat?: number;
    extras?: number;
    extraType?: ExtraType;
    isWicket?: boolean;
    dismissal?: string | null;
  };
}

export interface TeamInfo {
  code: string;
  name: string;
  players: string[];
}

export interface BatterStats {
  name: string;
  team: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  isOut: boolean;
  dismissal: string | null;
}

export interface BowlerStats {
  name: string;
  team: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

export interface InningsSummary {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  completed: boolean;
}

export interface InningsState {
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  nextBatterIndex: number;
  lastOverBowler: string;
  batterStats: BatterStats[];
  bowlerStats: BowlerStats[];
}

export interface IMatch extends Document {
  matchId: string;
  title: string;
  venue: string;
  format: 'T20';
  maxOvers: number;
  teams: {
    a: TeamInfo;
    b: TeamInfo;
  };
  status: MatchStatus;
  cycle: number;
  currentInnings: 1 | 2;
  target: number | null;
  nextSeq: number;
  pendingBallTransition: PendingBallTransition | null;
  result: string | null;
  firstInningsSummary: InningsSummary | null;
  inningsState: InningsState;
  lastBallAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const teamSchema = new Schema<TeamInfo>(
  {
    code: { type: String, required: true },
    name: { type: String, required: true },
    players: { type: [String], required: true },
  },
  { _id: false }
);

const batterStatsSchema = new Schema<BatterStats>(
  {
    name: { type: String, required: true },
    team: { type: String, required: true },
    runs: { type: Number, required: true, default: 0 },
    balls: { type: Number, required: true, default: 0 },
    fours: { type: Number, required: true, default: 0 },
    sixes: { type: Number, required: true, default: 0 },
    isOut: { type: Boolean, required: true, default: false },
    dismissal: { type: String, default: null },
  },
  { _id: false }
);

const bowlerStatsSchema = new Schema<BowlerStats>(
  {
    name: { type: String, required: true },
    team: { type: String, required: true },
    legalBalls: { type: Number, required: true, default: 0 },
    runsConceded: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
  },
  { _id: false }
);

const inningsSummarySchema = new Schema<InningsSummary>(
  {
    innings: { type: Number, enum: [1, 2], required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    runs: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
    legalBalls: { type: Number, required: true, default: 0 },
    overs: { type: String, required: true, default: '0.0' },
    runRate: { type: Number, required: true, default: 0 },
    extras: { type: Number, required: true, default: 0 },
    completed: { type: Boolean, required: true, default: false },
  },
  { _id: false }
);

const inningsStateSchema = new Schema<InningsState>(
  {
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    runs: { type: Number, required: true, default: 0 },
    wickets: { type: Number, required: true, default: 0 },
    legalBalls: { type: Number, required: true, default: 0 },
    overs: { type: String, required: true, default: '0.0' },
    runRate: { type: Number, required: true, default: 0 },
    extras: { type: Number, required: true, default: 0 },
    striker: { type: String, required: true },
    nonStriker: { type: String, required: true },
    bowler: { type: String, required: true },
    nextBatterIndex: { type: Number, required: true, default: 2 },
    lastOverBowler: { type: String, default: '' },
    batterStats: { type: [batterStatsSchema], default: [] },
    bowlerStats: { type: [bowlerStatsSchema], default: [] },
  },
  { _id: false }
);

const pendingBallOutcomeSchema = new Schema<PendingBallTransition['outcome']>(
  {
    runsOffBat: { type: Number },
    extras: { type: Number },
    extraType: { type: String, enum: ['wd', 'nb', 'b', 'lb', null] },
    isWicket: { type: Boolean },
    dismissal: { type: String, default: null },
  },
  { _id: false }
);

const pendingBallTransitionSchema = new Schema<PendingBallTransition>(
  {
    seq: { type: Number, required: true },
    cycle: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    status: {
      type: String,
      enum: ['live', 'innings_break', 'completed'],
      required: true,
    },
    outcome: { type: pendingBallOutcomeSchema, required: true },
  },
  { _id: false }
);

const matchSchema = new Schema<IMatch>(
  {
    matchId: { type: String, required: true, unique: true, trim: true },
    title: { type: String, required: true },
    venue: { type: String, required: true },
    format: { type: String, enum: ['T20'], default: 'T20', required: true },
    maxOvers: { type: Number, default: 20, required: true },
    teams: {
      a: { type: teamSchema, required: true },
      b: { type: teamSchema, required: true },
    },
    status: {
      type: String,
      enum: ['live', 'innings_break', 'completed'],
      default: 'live',
      required: true,
    },
    cycle: { type: Number, required: true, default: 1 },
    currentInnings: { type: Number, enum: [1, 2], required: true, default: 1 },
    target: { type: Number, default: null },
    nextSeq: { type: Number, required: true, default: 1 },
    pendingBallTransition: { type: pendingBallTransitionSchema, default: null },
    result: { type: String, default: null },
    firstInningsSummary: { type: inningsSummarySchema, default: null },
    inningsState: { type: inningsStateSchema, required: true },
    lastBallAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const Match = mongoose.model<IMatch>('Match', matchSchema);
