export interface Coupon {
  title: string;
  code: string;
  discount: number;
  validUpto: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCouponData {
  title: string;
  code: string;
  discount: number;
  validUpto: Date;
}

export type UpdateCouponData = Partial<CreateCouponData>;
