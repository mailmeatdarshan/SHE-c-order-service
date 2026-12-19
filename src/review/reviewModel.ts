import mongoose, { Document, Schema } from "mongoose";

export interface ReviewDocument extends Document {
  productId?: string | null;
  productName: string;
  author: string;
  location?: string;
  rating: number;
  title: string;
  body: string;
  variantLabel?: string;
  tags: string[];
  helpfulCount: number;
  verifiedBuyer: boolean;
  userId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<ReviewDocument>(
  {
    productId: { type: String, trim: true, index: true, default: null },
    productName: {
      type: String,
      trim: true,
      default: "Shri Hari Coatings",
    },
    author: { type: String, required: true, trim: true },
    location: { type: String, trim: true, default: "" },
    rating: { type: Number, required: true, min: 1, max: 5 },
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    variantLabel: { type: String, trim: true, default: "" },
    tags: { type: [String], default: [] },
    helpfulCount: { type: Number, default: 0, min: 0 },
    verifiedBuyer: { type: Boolean, default: false },
    userId: { type: String, default: null },
  },
  { timestamps: true },
);

export const ReviewModel = mongoose.model<ReviewDocument>(
  "Review",
  reviewSchema,
);
