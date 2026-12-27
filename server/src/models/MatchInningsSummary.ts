import mongoose, { Schema, type Document } from 'mongoose';

export type InningsSummaryStatus = 'pending' | 'generating' | 'ready' | 'unavailable' | 'failed';

export interface InningsSummaryStats {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  topBatter: {
    name: string;
    runs: number;
    balls: number;
  } | null;
  topBowler: {
    name: string;
    wickets: number;
    runsConceded: number;
    legalBalls: number;
  } | null;
  turningPoint: {
    ballLabel: string;
    batter: string;
    bowler: string;
    totalRuns: number;
    isWicket: boolean;
    dismissal: string | null;
    inningsRuns: number;
    inningsWickets: number;
  } | null;
}

export interface IMatchInningsSummary extends Document, InningsSummaryStats {
  matchId: string;
  cycle: number;
  status: InningsSummaryStatus;
  highlights: string[];
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const topBatterSchema = new Schema(
  {
    name: { type: String, required: true },
    runs: { type: Number, required: true },
    balls: { type: Number, required: true },
  },
  { _id: false }
);

const topBowlerSchema = new Schema(
  {
    name: { type: String, required: true },
    wickets: { type: Number, required: true },
    runsConceded: { type: Number, required: true },
    legalBalls: { type: Number, required: true },
  },
  { _id: false }
);

const turningPointSchema = new Schema(
  {
    ballLabel: { type: String, required: true },
    batter: { type: String, required: true },
    bowler: { type: String, required: true },
    totalRuns: { type: Number, required: true },
    isWicket: { type: Boolean, required: true },
    dismissal: { type: String, default: null },
    inningsRuns: { type: Number, required: true },
    inningsWickets: { type: Number, required: true },
  },
  { _id: false }
);

const matchInningsSummarySchema = new Schema<IMatchInningsSummary>(
  {
    matchId: { type: String, required: true },
    cycle: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    runs: { type: Number, required: true },
    wickets: { type: Number, required: true },
    legalBalls: { type: Number, required: true },
    overs: { type: String, required: true },
    topBatter: { type: topBatterSchema, default: null },
    topBowler: { type: topBowlerSchema, default: null },
    turningPoint: { type: turningPointSchema, default: null },
    status: {
      type: String,
      enum: ['pending', 'generating', 'ready', 'unavailable', 'failed'],
      default: 'pending',
      required: true,
    },
    highlights: { type: [String], default: [] },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true }
);

matchInningsSummarySchema.index(
  { matchId: 1, cycle: 1, innings: 1 },
  { unique: true }
);

export const MatchInningsSummary = mongoose.model<IMatchInningsSummary>(
  'MatchInningsSummary',
  matchInningsSummarySchema
);
