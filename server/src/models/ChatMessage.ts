import mongoose, { Schema, type Document } from 'mongoose';
import type { UserRole } from './User.js';

export interface IChatMessage extends Document {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  userName: string;
  role: UserRole;
  text: string;
  moderationStatus: 'approved';
  createdAt: Date;
}

const chatMessageSchema = new Schema<IChatMessage>(
  {
    matchId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    role: { type: String, enum: ['fan', 'admin'], required: true, default: 'fan' },
    text: { type: String, required: true, trim: true, maxlength: 280 },
    moderationStatus: { type: String, enum: ['approved'], default: 'approved', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

chatMessageSchema.index({ matchId: 1, createdAt: -1 });

export const ChatMessage = mongoose.model<IChatMessage>('ChatMessage', chatMessageSchema);
