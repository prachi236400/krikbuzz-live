import mongoose, { Schema, type Document } from 'mongoose';

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface IPushSubscription extends Document {
  userId: mongoose.Types.ObjectId;
  endpoint: string;
  expirationTime: number | null;
  keys: PushSubscriptionKeys;
  createdAt: Date;
  updatedAt: Date;
}

const subscriptionKeysSchema = new Schema<PushSubscriptionKeys>(
  {
    p256dh: { type: String, required: true, select: false },
    auth: { type: String, required: true, select: false },
  },
  { _id: false }
);

const pushSubscriptionSchema = new Schema<IPushSubscription>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    endpoint: { type: String, required: true, unique: true, select: false },
    expirationTime: { type: Number, default: null },
    keys: { type: subscriptionKeysSchema, required: true },
  },
  { timestamps: true }
);

export const PushSubscription = mongoose.model<IPushSubscription>(
  'PushSubscription',
  pushSubscriptionSchema
);
