import mongoose from "mongoose";

export interface ProductCache {
  productId: string;
  priceConfiguration: Record<string, unknown>;
  createdAt?: Date;
  updatedAt?: Date;
}

const productCacheSchema = new mongoose.Schema<ProductCache>(
  {
    productId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    priceConfiguration: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  { timestamps: true },
);

export default mongoose.model<ProductCache>(
  "ProductCache",
  productCacheSchema,
  "productCache",
);
