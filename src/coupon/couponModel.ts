import mongoose from "mongoose";
import { Coupon } from "./couponTypes";

const couponSchema = new mongoose.Schema<Coupon>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    discount: {
      type: Number,
      required: true,
      min: 0.01,
      max: 100,
    },
    validUpto: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true },
);

export default mongoose.model<Coupon>("Coupon", couponSchema);
