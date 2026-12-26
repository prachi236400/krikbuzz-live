import mongoose, { Schema, type Document } from 'mongoose';

export type ExtraType = 'wd' | 'nb' | 'b' | 'lb' | null;
export type BallEventType =
  | 'dot'
  | 'run'
  | 'four'
  | 'six'
  | 'wicket'
  | 'wide'
  | 'noball'
  | 'bye'
  | 'legbye';

export type CommentaryStatus = 'pending' | 'ready' | 'failed';

export interface IBall extends Document {
  matchId: string;
  seq: number;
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
  commentary: string | null;
  commentaryStatus: CommentaryStatus;
  createdAt: Date;
}

const ballSchema = new Schema<IBall>(
  {
    matchId: { type: String, required: true },
    seq: { type: Number, required: true },
    cycle: { type: Number, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 1 },
    ballInOver: { type: Number, required: true, min: 0, max: 6 },
    ballLabel: { type: String, required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    batter: { type: String, required: true },
    bowler: { type: String, required: true },
    runsOffBat: { type: Number, required: true, default: 0 },
    extras: { type: Number, required: true, default: 0 },
    extraType: { type: String, enum: ['wd', 'nb', 'b', 'lb', null], default: null },
    totalRuns: { type: Number, required: true, default: 0 },
    isLegal: { type: Boolean, required: true },
    isWicket: { type: Boolean, required: true, default: false },
    dismissal: { type: String, default: null },
    eventType: {
      type: String,
      enum: ['dot', 'run', 'four', 'six', 'wicket', 'wide', 'noball', 'bye', 'legbye'],
      required: true,
    },
    inningsScore: {
      runs: { type: Number, required: true },
      wickets: { type: Number, required: true },
      legalBalls: { type: Number, required: true },
      overs: { type: String, required: true },
      runRate: { type: Number, required: true },
    },
    commentary: { type: String, default: null },
    commentaryStatus: {
      type: String,
      enum: ['pending', 'ready', 'failed'],
      default: 'pending',
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1 });

export const Ball = mongoose.model<IBall>('Ball', ballSchema);
