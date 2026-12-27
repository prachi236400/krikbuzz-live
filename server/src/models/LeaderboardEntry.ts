import mongoose, { Schema, type Document } from 'mongoose';

export interface ILeaderboardEntry extends Document {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  userName: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
  settledPredictionIds: mongoose.Types.ObjectId[];
  updatedAt: Date;
}

const leaderboardEntrySchema = new Schema<ILeaderboardEntry>(
  {
    matchId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    points: { type: Number, required: true, default: 0 },
    exactHits: { type: Number, required: true, default: 0 },
    adjacentHits: { type: Number, required: true, default: 0 },
    totalPredictions: { type: Number, required: true, default: 0 },
    settledPredictionIds: { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true }
);

leaderboardEntrySchema.index({ matchId: 1, userId: 1 }, { unique: true });
leaderboardEntrySchema.index({ matchId: 1, points: -1, exactHits: -1, updatedAt: 1 });

export const LeaderboardEntry = mongoose.model<ILeaderboardEntry>(
  'LeaderboardEntry',
  leaderboardEntrySchema
);
