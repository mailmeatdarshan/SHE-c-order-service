import mongoose from "mongoose";

export interface ProductPriceGroup {
  priceType: "base" | "additional";
  availableOptions: Record<string, number>;
}

export type ProductPriceConfiguration = Record<string, ProductPriceGroup>;

export interface ProductCache {
  productId: string;
  name?: string;
  priceConfiguration: ProductPriceConfiguration;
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
    name: {
      type: String,
      trim: true,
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
