import mongoose, { Schema, type Document } from 'mongoose';

export type PredictionBucket = '0-3' | '4-6' | '7-9' | '10-12' | '13-15' | '16+';
export type PredictionStatus = 'pending' | 'scored';

export interface IPrediction extends Document {
  matchId: string;
  cycle: number;
  userId: mongoose.Types.ObjectId;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number;
  scoredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const predictionSchema = new Schema<IPrediction>(
  {
    matchId: { type: String, required: true },
    cycle: { type: Number, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 1 },
    bucket: {
      type: String,
      enum: ['0-3', '4-6', '7-9', '10-12', '13-15', '16+'],
      required: true,
    },
    status: { type: String, enum: ['pending', 'scored'], default: 'pending', required: true },
    actualRuns: { type: Number, default: null },
    actualBucket: {
      type: String,
      enum: ['0-3', '4-6', '7-9', '10-12', '13-15', '16+', null],
      default: null,
    },
    points: { type: Number, required: true, default: 0 },
    scoredAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Enforces strictly one prediction per fan per over within a match cycle
predictionSchema.index(
  { matchId: 1, cycle: 1, userId: 1, innings: 1, over: 1 },
  { unique: true }
);
// Fast lookup when settling an over
predictionSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1, status: 1 });

export const Prediction = mongoose.model<IPrediction>('Prediction', predictionSchema);
