import mongoose from "mongoose";

export interface IdempotencyRecord {
  key: string;
  userId: string;
  status: "processing" | "completed";
  response?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencySchema = new mongoose.Schema<IdempotencyRecord>(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    userId: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ["processing", "completed"],
      required: true,
      default: "processing",
    },
    response: {
      type: mongoose.Schema.Types.Mixed,
      required: false,
    },
  },
  { timestamps: true },
);

// Scope idempotency keys per user so identical client keys across users never collide
idempotencySchema.index({ key: 1, userId: 1 }, { unique: true });

// Automatically expire idempotency records after 24 hours
idempotencySchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 });

export default mongoose.model<IdempotencyRecord>(
  "Idempotency",
  idempotencySchema,
);
