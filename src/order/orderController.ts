import { NextFunction, Response } from "express";
import { Request } from "express-jwt";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import { CustomerService } from "../customer/customerService";
import { CouponService } from "../coupon/couponService";
import { OrderService } from "./orderService";
import {
  OrderItem,
  PAYMENT_MODES,
  PaymentMode,
  SHIPPING_METHODS,
  ShippingMethod,
} from "./orderTypes";

type RawOrderItem = {
  productId?: unknown;
  name?: unknown;
  packSize?: unknown;
  image?: unknown;
  price?: unknown;
  quantity?: unknown;
};

type CreateOrderBody = {
  customerId?: unknown;
  cart?: unknown;
  address?: unknown;
  comment?: unknown;
  paymentMode?: unknown;
  shippingMethod?: unknown;
  couponCode?: unknown;
  discountTotal?: unknown;
  taxes?: unknown;
};

function parseCartItems(rawCart: unknown): {
  items?: OrderItem[];
  error?: string;
} {
  if (!Array.isArray(rawCart) || rawCart.length === 0) {
    return { error: "Cart must contain at least one item" };
  }

  const items: OrderItem[] = [];
  for (const entry of rawCart as RawOrderItem[]) {
    if (
      typeof entry?.productId !== "string" ||
      !entry.productId.trim() ||
      typeof entry?.name !== "string" ||
      !entry.name.trim()
    ) {
      return { error: "Each cart item must include productId and name" };
    }

    const price = Number(entry.price);
    const quantity = Number(entry.quantity);
    if (!Number.isFinite(price) || price < 0) {
      return { error: "Each cart item must include a valid non-negative price" };
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      return { error: "Each cart item must have quantity >= 1" };
    }

    items.push({
      productId: entry.productId.trim(),
      name: entry.name.trim(),
      packSize:
        typeof entry.packSize === "string" && entry.packSize.trim()
          ? entry.packSize.trim()
          : undefined,
      image:
        typeof entry.image === "string" && entry.image.trim()
          ? entry.image.trim()
          : undefined,
      price,
      quantity,
    });
  }

  return { items };
}

export class OrderController {
  constructor(
    private orderService: OrderService,
    private customerService: CustomerService,
    private couponService: CouponService,
    private logger: Logger,
  ) {}

  create = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const userId = req.auth.sub;
    const body = (req.body || {}) as CreateOrderBody;

    const customer = await this.customerService.getByUserId(userId);
    if (!customer) {
      return next(createHttpError(404, "Customer profile not found"));
    }

    if (
      body.customerId !== undefined &&
      (!mongoose.isValidObjectId(String(body.customerId)) ||
        String(customer._id) !== String(body.customerId))
    ) {
      return next(createHttpError(403, "Invalid customer for current session"));
    }

    if (typeof body.address !== "string" || !body.address.trim()) {
      return next(createHttpError(400, "Delivery address is required"));
    }

    const { items: cart, error: cartError } = parseCartItems(body.cart);
    if (cartError || !cart) {
      return next(createHttpError(400, cartError || "Invalid cart items"));
    }

    const paymentMode = body.paymentMode as PaymentMode;
    if (!PAYMENT_MODES.includes(paymentMode)) {
      return next(createHttpError(400, "Invalid payment mode"));
    }

    const shippingMethod = (body.shippingMethod ?? "standard") as ShippingMethod;
    if (!SHIPPING_METHODS.includes(shippingMethod)) {
      return next(createHttpError(400, "Invalid shipping method"));
    }

    const totalUnits = cart.reduce((sum, item) => sum + item.quantity, 0);
    const bulkPercent =
      totalUnits >= 10 ? 30 : totalUnits >= 5 ? 20 : totalUnits >= 2 ? 15 : 0;
    const subtotal = cart.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );
    const bulkDiscount = Math.round((subtotal * bulkPercent) / 100);
    const afterBulk = Math.max(0, subtotal - bulkDiscount);

    let normalizedCouponCode: string | undefined;
    let couponDiscount = 0;

    if (typeof body.couponCode === "string" && body.couponCode.trim()) {
      const coupon = await this.couponService.getByCode(body.couponCode);
      if (!coupon) {
        return next(createHttpError(400, "Invalid coupon code"));
      }
      if (coupon.validUpto.getTime() < Date.now()) {
        return next(createHttpError(400, "Coupon code has expired"));
      }
      normalizedCouponCode = coupon.code;
      couponDiscount = Math.round((afterBulk * coupon.discount) / 100);
    }

    const discountTotal = Math.min(subtotal, bulkDiscount + couponDiscount);
    const afterDiscount = Math.max(0, subtotal - discountTotal);
    const deliveryCharges =
      shippingMethod === "express" ? 499 : afterDiscount >= 5000 ? 0 : 250;
    const taxes = Math.round(afterDiscount * 0.18);
    const total = Math.max(0, afterDiscount + deliveryCharges + taxes);

    const order = await this.orderService.create({
      customerId: customer._id,
      userId,
      cart,
      address: body.address.trim(),
      comment:
        typeof body.comment === "string" && body.comment.trim()
          ? body.comment.trim()
          : undefined,
      paymentMode,
      shippingMethod,
      couponCode: normalizedCouponCode,
      subtotal,
      discountTotal,
      deliveryCharges,
      taxes,
      total,
      paymentStatus: "pending",
      orderStatus: "received",
    });

    this.logger.info("Order created", {
      orderId: order._id,
      customerId: customer._id,
      userId,
      total: order.total,
    });

    return res.status(201).json({ success: true, order });
  };

  getMyOrders = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const orders = await this.orderService.getByUserId(req.auth.sub);
    this.logger.info("Customer orders fetched", {
      userId: req.auth.sub,
      count: orders.length,
    });

    return res.status(200).json({ success: true, orders });
  };
}
