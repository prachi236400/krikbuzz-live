import mongoose, { Schema, type Document } from 'mongoose';

export type WicketPushStatus = 'pending' | 'processing' | 'failed' | 'sent';

export interface IWicketPushNotification extends Document {
  matchId: string;
  seq: number;
  status: WicketPushStatus;
  recipientSubscriptionIds: mongoose.Types.ObjectId[];
  completedSubscriptionIds: mongoose.Types.ObjectId[];
  attempts: number;
  leaseUntil: Date | null;
  nextAttemptAt: Date;
  lastError: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const wicketPushNotificationSchema = new Schema<IWicketPushNotification>(
  {
    matchId: { type: String, required: true },
    seq: { type: Number, required: true },
    status: {
      type: String,
      enum: ['pending', 'processing', 'failed', 'sent'],
      default: 'pending',
      required: true,
    },
    recipientSubscriptionIds: { type: [Schema.Types.ObjectId], default: [] },
    completedSubscriptionIds: { type: [Schema.Types.ObjectId], default: [] },
    attempts: { type: Number, default: 0, required: true },
    leaseUntil: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: Date.now },
    lastError: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

wicketPushNotificationSchema.index({ matchId: 1, seq: 1 }, { unique: true });
wicketPushNotificationSchema.index({ status: 1, nextAttemptAt: 1, leaseUntil: 1 });

export const WicketPushNotification = mongoose.model<IWicketPushNotification>(
  'WicketPushNotification',
  wicketPushNotificationSchema
);
