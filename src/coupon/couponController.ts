import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import { CouponService } from "./couponService";
import {
  COUPON_TYPES,
  CouponType,
  CreateCouponData,
  UpdateCouponData,
} from "./couponTypes";

type CouponBody = {
  title?: unknown;
  code?: unknown;
  type?: unknown;
  discount?: unknown;
  minOrderValue?: unknown;
  isActive?: unknown;
  showOnStorefront?: unknown;
  validUpto?: unknown;
  validupto?: unknown;
};

/** Parse and validate partial or full coupon fields from a request body. */
function parseCouponFields(
  body: CouponBody,
  requireAll: boolean,
): { data?: UpdateCouponData; error?: string } {
  const data: UpdateCouponData = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim()) {
      return { error: "Title must be a non-empty string" };
    }
    const trimmed = body.title.trim();
    if (trimmed.length > 120) {
      return { error: "Title must be 120 characters or fewer" };
    }
    data.title = trimmed;
  } else if (requireAll) {
    return { error: "Title is required" };
  }

  if (body.code !== undefined) {
    if (typeof body.code !== "string" || !body.code.trim()) {
      return { error: "Code must be a non-empty string" };
    }
    const normalized = body.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(normalized)) {
      return {
        error:
          "Code must be 3–32 characters using letters, numbers, hyphens, or underscores",
      };
    }
    data.code = normalized;
  } else if (requireAll) {
    return { error: "Code is required" };
  }

  let resolvedType: CouponType | undefined;
  if (body.type !== undefined) {
    if (
      typeof body.type !== "string" ||
      !COUPON_TYPES.includes(body.type as CouponType)
    ) {
      return { error: "Type must be 'percentage' or 'free_shipping'" };
    }
    resolvedType = body.type as CouponType;
    data.type = resolvedType;
  } else if (requireAll) {
    resolvedType = "percentage";
    data.type = "percentage";
  }

  if (body.discount !== undefined) {
    const discount = Number(body.discount);
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
      return { error: "Discount must be a number between 0 and 100" };
    }
    if (resolvedType === "percentage" && discount <= 0) {
      return {
        error: "Percentage coupons require a discount greater than 0",
      };
    }
    data.discount = resolvedType === "free_shipping" ? 0 : discount;
  } else if (requireAll) {
    if (resolvedType === "free_shipping") {
      data.discount = 0;
    } else {
      return { error: "Discount is required" };
    }
  }

  if (body.minOrderValue !== undefined) {
    const minVal = Number(body.minOrderValue);
    if (!Number.isFinite(minVal) || minVal < 0 || minVal > 10000000) {
      return { error: "Minimum order value must be a valid non-negative amount" };
    }
    data.minOrderValue = Math.round(minVal);
  } else if (requireAll) {
    data.minOrderValue = 0;
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") {
      return { error: "isActive must be a boolean" };
    }
    data.isActive = body.isActive;
  } else if (requireAll) {
    data.isActive = true;
  }

  if (body.showOnStorefront !== undefined) {
    if (typeof body.showOnStorefront !== "boolean") {
      return { error: "showOnStorefront must be a boolean" };
    }
    data.showOnStorefront = body.showOnStorefront;
  } else if (requireAll) {
    data.showOnStorefront = false;
  }

  const rawValidUpto =
    body.validUpto !== undefined ? body.validUpto : body.validupto;
  if (rawValidUpto !== undefined) {
    const parsedDate = new Date(String(rawValidUpto));
    if (Number.isNaN(parsedDate.getTime())) {
      return { error: "validUpto must be a valid date" };
    }
    data.validUpto = parsedDate;
  } else if (requireAll) {
    return { error: "validUpto date is required" };
  }

  if (!requireAll && Object.keys(data).length === 0) {
    return { error: "At least one coupon field must be provided to update" };
  }

  return { data };
}

/** Map Mongo duplicate-key errors on unique fields to a 409 conflict error. */
function mapCouponDbError(err: unknown): Error {
  if ((err as { code?: number })?.code === 11000) {
    return createHttpError(409, "Coupon code already exists");
  }
  return err instanceof Error
    ? createHttpError(500, err.message)
    : createHttpError(500, "Internal server error");
}

export class CouponController {
  constructor(
    private couponService: CouponService,
    private logger: Logger,
  ) {}

  create = async (req: Request, res: Response, next: NextFunction) => {
    const { data, error } = parseCouponFields(
      (req.body || {}) as CouponBody,
      true,
    );
    if (error || !data) {
      return next(createHttpError(400, error || "Invalid coupon data"));
    }

    try {
      const coupon = await this.couponService.create(data as CreateCouponData);
      this.logger.info("Coupon created", {
        couponId: coupon._id,
        code: coupon.code,
        type: coupon.type,
      });

      return res.status(201).json({ success: true, coupon });
    } catch (err) {
      return next(mapCouponDbError(err));
    }
  };

  update = async (req: Request, res: Response, next: NextFunction) => {
    const couponId = req.params.id;
    if (!mongoose.isValidObjectId(couponId)) {
      return next(createHttpError(400, "Invalid coupon ID"));
    }

    const { data, error } = parseCouponFields(
      (req.body || {}) as CouponBody,
      false,
    );
    if (error || !data) {
      return next(createHttpError(400, error || "Invalid coupon update data"));
    }

    try {
      const coupon = await this.couponService.update(couponId, data);
      if (!coupon) {
        return next(createHttpError(404, "Coupon not found"));
      }

      this.logger.info("Coupon updated", {
        couponId: coupon._id,
        code: coupon.code,
      });

      return res.status(200).json({ success: true, coupon });
    } catch (err) {
      return next(mapCouponDbError(err));
    }
  };

  getList = async (_req: Request, res: Response) => {
    const coupons = await this.couponService.getList();
    this.logger.info("Coupons fetched", { count: coupons.length });

    return res.status(200).json({ success: true, coupons });
  };

  /** Public read-only endpoint returning only active storefront-approved offers. */
  getPublicOffers = async (_req: Request, res: Response) => {
    const offers = await this.couponService.getPublicStorefrontOffers();
    const freeShippingThreshold =
      await this.couponService.getActiveFreeShippingThreshold();

    return res.status(200).json({
      offers,
      freeShippingThreshold,
    });
  };

  /** Admin-only endpoint to idempotently insert default storefront offers (BULK30 & FREESHIP5000). */
  seedDefaults = async (_req: Request, res: Response) => {
    const result = await this.couponService.ensureDefaults(false);
    const coupons = await this.couponService.getList();
    return res.status(200).json({
      success: true,
      seeded: result.seeded,
      coupons,
    });
  };

  delete = async (req: Request, res: Response, next: NextFunction) => {
    const couponId = req.params.id;
    if (!mongoose.isValidObjectId(couponId)) {
      return next(createHttpError(400, "Invalid coupon ID"));
    }

    const coupon = await this.couponService.delete(couponId);
    if (!coupon) {
      return next(createHttpError(404, "Coupon not found"));
    }

    this.logger.info("Coupon deleted", {
      couponId: coupon._id,
      code: coupon.code,
    });

    return res.status(200).json({
      success: true,
      message: "Coupon deleted successfully",
      coupon,
    });
  };

  /** Verify a coupon code for checkout without exposing admin coupon records. */
  verify = async (req: Request, res: Response, next: NextFunction) => {
    const rawCode = (req.body as { code?: unknown } | undefined)?.code;
    if (typeof rawCode !== "string" || !rawCode.trim()) {
      return next(createHttpError(400, "Coupon code is required"));
    }

    const coupon = await this.couponService.getByCode(rawCode);
    if (!coupon) {
      return next(createHttpError(404, "Invalid coupon code"));
    }

    if (coupon.isActive === false) {
      return next(createHttpError(400, "Coupon code is currently inactive"));
    }

    if (coupon.validUpto.getTime() < Date.now()) {
      return next(createHttpError(400, "Coupon code has expired"));
    }

    this.logger.info("Coupon verified", {
      couponId: coupon._id,
      code: coupon.code,
    });

    return res.status(200).json({
      valid: true,
      code: coupon.code,
      title: coupon.title,
      type: coupon.type ?? "percentage",
      discount: coupon.discount,
      minOrderValue: coupon.minOrderValue ?? 0,
      validUpto: coupon.validUpto,
    });
  };
}
