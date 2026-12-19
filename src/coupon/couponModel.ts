import mongoose from "mongoose";
import { COUPON_TYPES, Coupon } from "./couponTypes";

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
    type: {
      type: String,
      enum: COUPON_TYPES,
      default: "percentage",
    },
    discount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 100,
    },
    minOrderValue: {
      type: Number,
      default: 0,
      min: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    showOnStorefront: {
      type: Boolean,
      default: false,
    },
    validUpto: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true },
);

export default mongoose.model<Coupon>("Coupon", couponSchema);
