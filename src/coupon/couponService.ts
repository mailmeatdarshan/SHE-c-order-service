import couponModel from "./couponModel";
import { CreateCouponData, UpdateCouponData } from "./couponTypes";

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

  /** Find a coupon by normalized uppercase code. */
  async getByCode(code: string) {
    return await couponModel.findOne({ code: code.trim().toUpperCase() });
  }

  /** Delete a coupon by ID and return the removed document if found. */
  async delete(couponId: string) {
    return await couponModel.findByIdAndDelete(couponId);
  }
}
