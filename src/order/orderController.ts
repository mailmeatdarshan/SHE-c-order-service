import { NextFunction, Response } from "express";
import { Request } from "express-jwt";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import { Roles } from "../common/constants";
import { CouponService } from "../coupon/couponService";
import { CustomerService } from "../customer/customerService";
import idempotencyModel from "../idempotency/idempotencyModel";
import {
  ProductCacheService,
  resolveUnitPriceFromConfig,
} from "../productCache/productCacheService";
import { MessageBroker } from "../types/broker";
import { publishOrderEventSafe } from "./orderEventPublisher";
import { OrderService } from "./orderService";
import {
  ORDER_STATUSES,
  OrderEvents,
  OrderItem,
  OrderStatus,
  PAYMENT_MODES,
  PAYMENT_STATUSES,
  PaymentMode,
  PaymentStatus,
  SHIPPING_METHODS,
  ShippingMethod,
} from "./orderTypes";
import { PaymentGW, PaymentSession } from "../payment/paymentTypes";

type RawOrderItem = {
  productId?: unknown;
  name?: unknown;
  packSize?: unknown;
  image?: unknown;
  selectedConfiguration?: unknown;
  quantity?: unknown;
};

type ParsedCartInputItem = {
  productId: string;
  clientName?: string;
  packSize?: string;
  image?: string;
  selectedConfiguration?: Record<string, string>;
  quantity: number;
};

type CreateOrderBody = {
  customerId?: unknown;
  cart?: unknown;
  address?: unknown;
  comment?: unknown;
  paymentMode?: unknown;
  shippingMethod?: unknown;
  couponCode?: unknown;
};

const ALLOWED_ORDER_PROJECTION_FIELDS = new Set([
  "cart",
  "address",
  "comment",
  "customerId",
  "userId",
  "deliveryCharges",
  "discountTotal",
  "subtotal",
  "taxes",
  "total",
  "couponCode",
  "paymentMode",
  "shippingMethod",
  "orderStatus",
  "paymentStatus",
  "paymentId",
  "paymentTransactionId",
  "createdAt",
  "updatedAt",
]);

function parsePaginationQuery(query: { page?: unknown; limit?: unknown }): {
  page: number;
  limit: number;
} {
  const parsedPage = Number(query.page);
  const parsedLimit = Number(query.limit);
  return {
    page: Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1,
    limit:
      Number.isInteger(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 100)
        : 20,
  };
}

function buildOrderProjection(
  rawFields: unknown,
): Record<string, 1> | undefined {
  if (typeof rawFields !== "string" || !rawFields.trim()) {
    return undefined;
  }

  const fields = rawFields
    .split(",")
    .map((f) => f.trim())
    .filter((f) => ALLOWED_ORDER_PROJECTION_FIELDS.has(f));

  if (fields.length === 0) {
    return undefined;
  }

  const projection: Record<string, 1> = { customerId: 1, userId: 1 };
  for (const field of fields) {
    projection[field] = 1;
  }
  return projection;
}

function parseCartRequests(rawCart: unknown): {
  items?: ParsedCartInputItem[];
  error?: string;
} {
  if (!Array.isArray(rawCart) || rawCart.length === 0) {
    return { error: "Cart must contain at least one item" };
  }

  const items: ParsedCartInputItem[] = [];
  for (const entry of rawCart as RawOrderItem[]) {
    if (typeof entry?.productId !== "string" || !entry.productId.trim()) {
      return { error: "Each cart item must include a valid productId" };
    }

    const quantity = Number(entry.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) {
      return {
        error: "Each cart item must have an integer quantity between 1 and 10000",
      };
    }

    let selectedConfiguration: Record<string, string> | undefined;
    if (
      entry.selectedConfiguration &&
      typeof entry.selectedConfiguration === "object" &&
      !Array.isArray(entry.selectedConfiguration)
    ) {
      selectedConfiguration = {};
      for (const [key, val] of Object.entries(
        entry.selectedConfiguration as Record<string, unknown>,
      )) {
        if (typeof val === "string" && val.trim()) {
          selectedConfiguration[key] = val.trim();
        }
      }
    }

    items.push({
      productId: entry.productId.trim(),
      clientName:
        typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : undefined,
      packSize:
        typeof entry.packSize === "string" && entry.packSize.trim()
          ? entry.packSize.trim()
          : undefined,
      image:
        typeof entry.image === "string" && entry.image.trim()
          ? entry.image.trim()
          : undefined,
      selectedConfiguration,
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
    private productCacheService: ProductCacheService,
    private broker: MessageBroker,
    private logger: Logger,
    private paymentGw: PaymentGW
  ) {}

  /** Publish order lifecycle events to Kafka keyed by order ID for strict partition ordering. */
  private async publishOrderEvent(
    eventType: OrderEvents,
    orderObj: Record<string, unknown>,
    customer: unknown,
  ) {
    await publishOrderEventSafe(
      this.broker,
      this.logger,
      eventType,
      orderObj,
      customer,
    );
  }

  create = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const userId = req.auth.sub;
    const rawIdempotencyKey = req.headers["idempotency-key"];
    const idempotencyKey =
      typeof rawIdempotencyKey === "string" && rawIdempotencyKey.trim()
        ? rawIdempotencyKey.trim()
        : null;

    // Fast path for idempotent retries scoped by (key, userId)
    if (idempotencyKey) {
      const existingRecord = await idempotencyModel.findOne({
        key: idempotencyKey,
        userId,
      });
      if (existingRecord) {
        if (
          existingRecord.status === "completed" &&
          existingRecord.response
        ) {
          this.logger.info("Idempotent order replay served", {
            userId,
            idempotencyKey,
          });
          const saved = existingRecord.response as {
            order?: Record<string, unknown>;
            paymentUrl?: string | null;
            paymentSession?: PaymentSession | null;
          };
          return res.status(200).json({
            success: true,
            order: saved.order ?? existingRecord.response,
            paymentUrl: saved.paymentUrl ?? null,
            paymentSession: saved.paymentSession ?? null,
          });
        }
        return next(
          createHttpError(
            409,
            "An order request with this idempotency key is already in progress",
          ),
        );
      }
    }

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

    const { items: cartInputs, error: cartError } = parseCartRequests(
      body.cart,
    );
    if (cartError || !cartInputs) {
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

    // Resolve authoritative unit prices exclusively from server productCache / catalog
    const productsMap = await this.productCacheService.getProductsByIds(
      cartInputs.map((entry) => entry.productId),
    );

    const cart: OrderItem[] = [];
    for (const inputItem of cartInputs) {
      const cachedProduct = productsMap.get(inputItem.productId);
      if (!cachedProduct) {
        return next(
          createHttpError(
            400,
            `Product "${inputItem.productId}" is unavailable or does not exist`,
          ),
        );
      }

      const {
        unitPrice,
        resolvedPackSize,
        error: priceError,
      } = resolveUnitPriceFromConfig(cachedProduct.priceConfiguration, {
        packSize: inputItem.packSize,
        selectedConfiguration: inputItem.selectedConfiguration,
      });

      if (priceError || unitPrice === undefined) {
        return next(
          createHttpError(
            400,
            priceError ||
              `Invalid variant selection for product "${inputItem.productId}"`,
          ),
        );
      }

      const itemName = cachedProduct.name || inputItem.clientName;
      if (!itemName) {
        return next(
          createHttpError(
            400,
            `Missing product name for "${inputItem.productId}"`,
          ),
        );
      }

      cart.push({
        productId: inputItem.productId,
        name: itemName,
        packSize: resolvedPackSize,
        image: inputItem.image,
        price: unitPrice,
        quantity: inputItem.quantity,
      });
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
    let grantsFreeShipping = false;

    if (typeof body.couponCode === "string" && body.couponCode.trim()) {
      const coupon = await this.couponService.getByCode(body.couponCode);
      if (!coupon) {
        return next(createHttpError(400, "Invalid coupon code"));
      }
      if (coupon.isActive === false) {
        return next(createHttpError(400, "Coupon code is currently inactive"));
      }
      if (coupon.validUpto.getTime() < Date.now()) {
        return next(createHttpError(400, "Coupon code has expired"));
      }
      const minOrderValue = Number(coupon.minOrderValue ?? 0);
      if (minOrderValue > 0 && afterBulk < minOrderValue) {
        return next(
          createHttpError(
            400,
            `Order subtotal must be at least ₹${minOrderValue.toLocaleString("en-IN")} to use ${coupon.code}`,
          ),
        );
      }
      normalizedCouponCode = coupon.code;
      if (coupon.type === "free_shipping") {
        grantsFreeShipping = true;
      } else {
        couponDiscount = Math.round((afterBulk * coupon.discount) / 100);
      }
    }

    const discountTotal = Math.min(subtotal, bulkDiscount + couponDiscount);
    const afterDiscount = Math.max(0, subtotal - discountTotal);
    const freeShippingThreshold =
      await this.couponService.getActiveFreeShippingThreshold();
    const meetsStorefrontFreeShipping =
      freeShippingThreshold !== null && afterDiscount >= freeShippingThreshold;
    const deliveryCharges =
      shippingMethod === "express"
        ? 499
        : grantsFreeShipping || meetsStorefrontFreeShipping
          ? 0
          : 250;
    const taxes = Math.round(afterDiscount * 0.18);
    const total = Math.max(0, afterDiscount + deliveryCharges + taxes);

    // Atomically persist Order + Idempotency record inside one MongoDB ACID transaction
    let order;
    try {
      order = await this.orderService.createWithTransaction(
        {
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
        },
        idempotencyKey,
      );
    } catch (txErr) {
      if (idempotencyKey) {
        const existing = await idempotencyModel.findOne({
          key: idempotencyKey,
          userId,
        });
        if (existing?.status === "completed" && existing.response) {
          this.logger.info("Idempotent order replay served after tx race", {
            userId,
            idempotencyKey,
          });
          const saved = existing.response as {
            order?: Record<string, unknown>;
            paymentUrl?: string | null;
            paymentSession?: PaymentSession | null;
          };
          return res.status(200).json({
            success: true,
            order: saved.order ?? existing.response,
            paymentUrl: saved.paymentUrl ?? null,
            paymentSession: saved.paymentSession ?? null,
          });
        }
        if ((txErr as { code?: number })?.code === 11000) {
          return next(
            createHttpError(
              409,
              "An order request with this idempotency key is already in progress",
            ),
          );
        }
      }
      return next(txErr);
    }

    let finalOrder = order;
    let paymentUrl: string | null = null;
    let paymentSession: PaymentSession | null = null;

    if (paymentMode !== "cod") {
      try {
        const session = await this.paymentGw.createSession({
          amount: total,
          orderId: String(order._id),
          currency: "INR",
          idempotencyKey: idempotencyKey ?? undefined,
        });

        paymentSession = session;
        paymentUrl = session.paymentUrl ?? null;
        const updated = await this.orderService.updatePaymentId(
          String(order._id),
          session.id,
        );
        if (updated) {
          finalOrder = updated;
        }

        if (idempotencyKey) {
          await idempotencyModel.updateOne(
            { key: idempotencyKey, userId },
            {
              $set: {
                response: {
                  order: finalOrder.toObject(),
                  paymentUrl,
                  paymentSession,
                },
              },
            },
          );
        }

        this.logger.info("Payment session attached to order", {
          orderId: finalOrder._id,
          paymentId: session.id,
          paymentMode,
          userId,
        });
      } catch (gwErr) {
        const errMsg =
          gwErr instanceof Error
            ? gwErr.message
            : "Payment gateway session creation failed";

        this.logger.error("Payment processing failed for order", {
          orderId: order._id,
          paymentMode,
          userId,
          error: errMsg,
        });

        await this.orderService
          .updatePaymentStatus(String(order._id), "failed")
          .catch(() => {});

        if (idempotencyKey) {
          await idempotencyModel
            .deleteOne({ key: idempotencyKey, userId })
            .catch(() => {});
        }

        if (createHttpError.isHttpError(gwErr)) {
          return next(gwErr);
        }
        return next(createHttpError(502, errMsg));
      }
    } else if (idempotencyKey) {
      await idempotencyModel
        .updateOne(
          { key: idempotencyKey, userId },
          {
            $set: {
              response: {
                order: finalOrder.toObject(),
                paymentUrl: null,
                paymentSession: null,
              },
            },
          },
        )
        .catch(() => {});
    }

    await this.publishOrderEvent(
      OrderEvents.ORDER_CREATE,
      finalOrder.toObject() as unknown as Record<string, unknown>,
      customer.toObject(),
    );

    this.logger.info("Order created", {
      orderId: finalOrder._id,
      customerId: customer._id,
      userId,
      paymentMode,
      paymentId: finalOrder.paymentId ?? null,
      total: finalOrder.total,
    });

    return res.status(201).json({
      success: true,
      order: finalOrder,
      paymentUrl,
      paymentSession,
    });
  };

  /** Payment process */
  verifyPayment = async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.auth?.sub;
    if (!userId) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const body = (req.body || {}) as {
      orderId?: unknown;
      razorpayOrderId?: unknown;
      razorpayPaymentId?: unknown;
      razorpaySignature?: unknown;
    };

    const orderId =
      typeof body.orderId === "string" ? body.orderId.trim() : "";
    const razorpayOrderId =
      typeof body.razorpayOrderId === "string"
        ? body.razorpayOrderId.trim()
        : "";
    const razorpayPaymentId =
      typeof body.razorpayPaymentId === "string"
        ? body.razorpayPaymentId.trim()
        : "";
    const razorpaySignature =
      typeof body.razorpaySignature === "string"
        ? body.razorpaySignature.trim()
        : "";

    if (
      !mongoose.isValidObjectId(orderId) ||
      !razorpayOrderId ||
      !razorpayPaymentId ||
      !razorpaySignature
    ) {
      return next(
        createHttpError(
          400,
          "orderId, razorpayOrderId, razorpayPaymentId, and razorpaySignature are required",
        ),
      );
    }

    const existingOrder = await this.orderService.getById(orderId);
    if (!existingOrder) {
      return next(createHttpError(404, "Order not found"));
    }

    if (existingOrder.userId !== userId) {
      return next(createHttpError(403, "Operation not permitted"));
    }

    if (existingOrder.paymentId !== razorpayOrderId) {
      this.logger.warn("Razorpay order ID mismatch during verification", {
        orderId,
        expectedPaymentId: existingOrder.paymentId,
        providedRazorpayOrderId: razorpayOrderId,
        userId,
      });
      return next(createHttpError(400, "Order payment reference mismatch"));
    }

    if (existingOrder.paymentStatus === "paid") {
      return res.status(200).json({ success: true, order: existingOrder });
    }

    if (!this.paymentGw.verifyPayment) {
      return next(
        createHttpError(
          501,
          "Configured payment gateway does not support signature verification",
        ),
      );
    }

    try {
      await this.paymentGw.verifyPayment({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        expectedAmountInInr: existingOrder.total,
      });
    } catch (verifyErr) {
      this.logger.error("Payment signature/amount verification failed", {
        orderId,
        razorpayOrderId,
        razorpayPaymentId,
        userId,
        error:
          verifyErr instanceof Error ? verifyErr.message : String(verifyErr),
      });
      if (createHttpError.isHttpError(verifyErr)) {
        return next(verifyErr);
      }
      return next(createHttpError(400, "Payment verification failed"));
    }

    const updatedOrder = await this.orderService.markOrderPaidIfUnpaid(
      orderId,
      razorpayPaymentId,
    );
    if (!updatedOrder) {
      const concurrentOrder = await this.orderService.getById(orderId);
      if (!concurrentOrder) {
        return next(createHttpError(404, "Order not found"));
      }
      if (concurrentOrder.paymentStatus === "paid") {
        return res.status(200).json({ success: true, order: concurrentOrder });
      }
      return next(createHttpError(409, "Unable to mark order as paid"));
    }

    const customer = await this.customerService.getByUserId(userId);
    await this.publishOrderEvent(
      OrderEvents.PAYMENT_STATUS_UPDATE,
      updatedOrder.toObject() as unknown as Record<string, unknown>,
      customer ? customer.toObject() : updatedOrder.customerId,
    );

    this.logger.info("Order payment verified and marked paid", {
      orderId: updatedOrder._id,
      razorpayOrderId,
      razorpayPaymentId,
      userId,
    });

    return res.status(200).json({ success: true, order: updatedOrder });
  };

  cancelPending = async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.auth?.sub;
    if (!userId) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) {
      return next(createHttpError(400, "Invalid order ID"));
    }

    const existingOrder = await this.orderService.getById(orderId);
    if (!existingOrder) {
      return next(createHttpError(404, "Order not found"));
    }
    if (existingOrder.userId !== userId) {
      return next(createHttpError(403, "Operation not permitted"));
    }

    if (existingOrder.paymentStatus === "paid") {
      return res.status(200).json({
        success: true,
        cancelled: false,
        order: existingOrder,
      });
    }

    const cancelledOrder = await this.orderService.cancelPendingOnlineOrder(
      orderId,
      userId,
    );

    this.logger.info("Pending online order cancelled", {
      orderId,
      userId,
      cancelled: Boolean(cancelledOrder),
    });

    return res.status(200).json({
      success: true,
      cancelled: Boolean(cancelledOrder),
      order: cancelledOrder ?? existingOrder,
    });
  };

  getAll = async (req: Request, res: Response, next: NextFunction) => {
    const role = req.auth?.role;
    if (role !== Roles.ADMIN && role !== Roles.MANAGER) {
      return next(createHttpError(403, "You don't have enough permissions"));
    }

    const { page, limit } = parsePaginationQuery(req.query);

    let orderStatus: OrderStatus | undefined;
    if (
      typeof req.query.orderStatus === "string" &&
      req.query.orderStatus.trim()
    ) {
      const candidate = req.query.orderStatus.trim() as OrderStatus;
      if (!ORDER_STATUSES.includes(candidate)) {
        return next(
          createHttpError(
            400,
            `Invalid orderStatus filter. Allowed: ${ORDER_STATUSES.join(", ")}`,
          ),
        );
      }
      orderStatus = candidate;
    }

    let paymentStatus: PaymentStatus | undefined;
    if (
      typeof req.query.paymentStatus === "string" &&
      req.query.paymentStatus.trim()
    ) {
      const candidate = req.query.paymentStatus.trim() as PaymentStatus;
      if (!PAYMENT_STATUSES.includes(candidate)) {
        return next(
          createHttpError(
            400,
            `Invalid paymentStatus filter. Allowed: ${PAYMENT_STATUSES.join(", ")}`,
          ),
        );
      }
      paymentStatus = candidate;
    }

    const result = await this.orderService.getAll({
      page,
      limit,
      orderStatus,
      paymentStatus,
    });
    this.logger.info("Orders list fetched", {
      role,
      page,
      limit,
      orderStatus,
      paymentStatus,
      total: result.total,
    });

    return res.status(200).json({ success: true, ...result });
  };

  getMyOrders = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const { page, limit } = parsePaginationQuery(req.query);
    const projection = buildOrderProjection(req.query.fields);

    const result = await this.orderService.getByUserId(req.auth.sub, {
      page,
      limit,
      projection,
    });
    this.logger.info("Customer orders fetched", {
      userId: req.auth.sub,
      page,
      limit,
      count: result.orders.length,
      total: result.total,
    });

    return res.status(200).json({ success: true, ...result });
  };

  getSingle = async (req: Request, res: Response, next: NextFunction) => {
    const { orderId } = req.params;
    const userId = req.auth?.sub;
    const role = req.auth?.role;

    if (!userId) {
      return next(createHttpError(401, "Unauthorized"));
    }

    if (!mongoose.isValidObjectId(orderId)) {
      return next(createHttpError(400, "Invalid order ID"));
    }

    const projection = buildOrderProjection(req.query.fields);
    const order = await this.orderService.getById(orderId, projection);
    if (!order) {
      return next(createHttpError(404, "Order not found"));
    }

    if (role === Roles.ADMIN || role === Roles.MANAGER) {
      return res.status(200).json({ success: true, order });
    }

    if (order.userId === userId) {
      return res.status(200).json({ success: true, order });
    }

    return next(createHttpError(403, "Operation not permitted"));
  };

  changeStatus = async (req: Request, res: Response, next: NextFunction) => {
    const role = req.auth?.role;
    const { orderId } = req.params;

    if (role !== Roles.ADMIN && role !== Roles.MANAGER) {
      return next(createHttpError(403, "You don't have enough permissions"));
    }

    if (!mongoose.isValidObjectId(orderId)) {
      return next(createHttpError(400, "Invalid order ID"));
    }

    const nextStatus = (req.body as { status?: unknown } | undefined)
      ?.status as OrderStatus;
    if (!ORDER_STATUSES.includes(nextStatus)) {
      return next(
        createHttpError(
          400,
          `Invalid order status. Allowed: ${ORDER_STATUSES.join(", ")}`,
        ),
      );
    }

    const updatedOrder = await this.orderService.updateStatus(
      orderId,
      nextStatus,
    );
    if (!updatedOrder) {
      return next(createHttpError(404, "Order not found"));
    }

    const customer = await this.customerService.getByUserId(
      updatedOrder.userId,
    );

    await this.publishOrderEvent(
      OrderEvents.ORDER_STATUS_UPDATE,
      updatedOrder.toObject() as unknown as Record<string, unknown>,
      customer ? customer.toObject() : updatedOrder.customerId,
    );

    this.logger.info("Order status updated", {
      orderId: updatedOrder._id,
      orderStatus: updatedOrder.orderStatus,
      updatedByRole: role,
    });

    return res.status(200).json({ success: true, order: updatedOrder });
  };
}
