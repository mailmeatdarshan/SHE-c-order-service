import couponModel from "./couponModel";
import { CreateCouponData, UpdateCouponData } from "./couponTypes";

export function getDefaultStorefrontCoupons(): CreateCouponData[] {
  const twoYearsFromNow = new Date();
  twoYearsFromNow.setFullYear(twoYearsFromNow.getFullYear() + 2);

  return [
    {
      title: "Bulk Trade 30% Off",
      code: "BULK30",
      type: "percentage",
      discount: 30,
      minOrderValue: 0,
      isActive: true,
      showOnStorefront: true,
      validUpto: twoYearsFromNow,
    },
    {
      title: "Free Shipping on Orders ₹5,000+",
      code: "FREESHIP5000",
      type: "free_shipping",
      discount: 0,
      minOrderValue: 5000,
      isActive: true,
      showOnStorefront: true,
      validUpto: twoYearsFromNow,
    },
  ];
}

export class CouponService {
  /** Create and persist a new coupon. */
  async create(couponData: CreateCouponData) {
    return await couponModel.create(couponData);
  }

  /** Update an existing coupon by ID and return the updated document. */
  async update(couponId: string, couponData: UpdateCouponData) {
    return await couponModel.findByIdAndUpdate(
      couponId,
      { $set: couponData },
      { new: true, runValidators: true },
    );
  }

  /** Fetch all coupons ordered from newest to oldest. */
  async getList() {
    return await couponModel.find().sort({ createdAt: -1 });
  }

  /** Fetch active, non-expired coupons approved for public storefront display. */
  async getPublicStorefrontOffers() {
    const now = new Date();
    return await couponModel
      .find({
        isActive: { $ne: false },
        showOnStorefront: true,
        validUpto: { $gte: now },
      })
      .select("title code type discount minOrderValue validUpto -_id")
      .sort({ type: 1, discount: -1, minOrderValue: 1 })
      .lean();
  }

  /** Find the lowest minimum order value for an active storefront free-shipping offer, if any. */
  async getActiveFreeShippingThreshold(): Promise<number | null> {
    const now = new Date();
    const offer = await couponModel
      .findOne({
        isActive: { $ne: false },
        showOnStorefront: true,
        type: "free_shipping",
        validUpto: { $gte: now },
      })
      .sort({ minOrderValue: 1 })
      .select("minOrderValue")
      .lean();

    if (!offer) return null;
    const threshold = Number(offer.minOrderValue ?? 0);
    return Number.isFinite(threshold) && threshold >= 0 ? threshold : null;
  }

  /** Find a coupon by normalized uppercase code. */
  async getByCode(code: string) {
    return await couponModel.findOne({ code: code.trim().toUpperCase() });
  }

  /** Delete a coupon by ID and return the removed document if found. */
  async delete(couponId: string) {
    return await couponModel.findByIdAndDelete(couponId);
  }

  /** Seed BULK30 and FREESHIP5000 only if they do not already exist. */
  async ensureDefaults(onlyWhenEmpty = false) {
    if (onlyWhenEmpty) {
      const existingCount = await couponModel.countDocuments();
      if (existingCount > 0) {
        return { seeded: 0, skipped: true };
      }
    }

    const defaults = getDefaultStorefrontCoupons();
    let seeded = 0;
    for (const def of defaults) {
      const res = await couponModel.updateOne(
        { code: def.code },
        { $setOnInsert: def },
        { upsert: true },
      );
      if (res.upsertedCount && res.upsertedCount > 0) {
        seeded += 1;
      }
    }

    return { seeded, skipped: false };
  }
}
