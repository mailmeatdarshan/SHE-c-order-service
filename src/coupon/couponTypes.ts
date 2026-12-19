export const COUPON_TYPES = ["percentage", "free_shipping"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export interface Coupon {
  title: string;
  code: string;
  type: CouponType;
  discount: number;
  minOrderValue: number;
  isActive: boolean;
  showOnStorefront: boolean;
  validUpto: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCouponData {
  title: string;
  code: string;
  type?: CouponType;
  discount: number;
  minOrderValue?: number;
  isActive?: boolean;
  showOnStorefront?: boolean;
  validUpto: Date;
}

export type UpdateCouponData = Partial<CreateCouponData>;
