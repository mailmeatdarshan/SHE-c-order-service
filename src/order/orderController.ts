import { NextFunction, Response } from "express";
import config from "config";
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
import { OrderService } from "./orderService";
import {
  ORDER_STATUSES,
  OrderEvents,
  OrderItem,
  OrderStatus,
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
  "createdAt",
  "updatedAt",
]);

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
  ) {}

  /** Publish order lifecycle events to Kafka keyed by order ID for strict partition ordering. */
  private async publishOrderEvent(
    eventType: OrderEvents,
    orderObj: Record<string, unknown>,
    customer: unknown,
  ) {
    const orderTopic = config.has("kafka.orderTopic")
      ? config.get<string>("kafka.orderTopic")
      : "order";
    const orderId = String(orderObj._id ?? "");

    await this.broker.sendMessage(
      orderTopic,
      JSON.stringify({
        event_type: eventType,
        data: { ...orderObj, customerId: customer },
      }),
      orderId || undefined,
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
          return res
            .status(200)
            .json({ success: true, order: existingRecord.response });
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

    // Reserve idempotency lock atomically before creating order
    if (idempotencyKey) {
      try {
        await idempotencyModel.create({
          key: idempotencyKey,
          userId,
          status: "processing",
        });
      } catch (lockErr) {
        if ((lockErr as { code?: number })?.code === 11000) {
          const existing = await idempotencyModel.findOne({
            key: idempotencyKey,
            userId,
          });
          if (existing?.status === "completed" && existing.response) {
            return res
              .status(200)
              .json({ success: true, order: existing.response });
          }
          return next(
            createHttpError(
              409,
              "An order request with this idempotency key is already in progress",
            ),
          );
        }
        return next(lockErr);
      }
    }

    let order;
    try {
      order = await this.orderService.create({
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

      if (idempotencyKey) {
        await idempotencyModel.updateOne(
          { key: idempotencyKey, userId },
          {
            $set: {
              status: "completed",
              response: order.toObject() as unknown as Record<string, unknown>,
            },
          },
        );
      }
    } catch (createErr) {
      if (idempotencyKey) {
        await idempotencyModel
          .deleteOne({ key: idempotencyKey, userId, status: "processing" })
          .catch(() => {});
      }
      return next(createErr);
    }

    await this.publishOrderEvent(
      OrderEvents.ORDER_CREATE,
      order.toObject() as unknown as Record<string, unknown>,
      customer.toObject(),
    );

    this.logger.info("Order created", {
      orderId: order._id,
      customerId: customer._id,
      userId,
      total: order.total,
    });

    return res.status(201).json({ success: true, order });
  };

  getAll = async (req: Request, res: Response, next: NextFunction) => {
    const role = req.auth?.role;
    if (role !== Roles.ADMIN && role !== Roles.MANAGER) {
      return next(createHttpError(403, "You don't have enough permissions"));
    }

    const parsedPage = Number(req.query.page);
    const parsedLimit = Number(req.query.limit);
    const page =
      Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const limit =
      Number.isInteger(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 100)
        : 20;

    const result = await this.orderService.getAll({ page, limit });
    this.logger.info("Orders list fetched", {
      role,
      page,
      limit,
      total: result.total,
    });

    return res.status(200).json({ success: true, ...result });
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
