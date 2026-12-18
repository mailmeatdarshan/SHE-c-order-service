import mongoose from "mongoose";
import idempotencyModel from "../idempotency/idempotencyModel";
import orderModel from "./orderModel";
import { CreateOrderData, OrderStatus } from "./orderTypes";

const CONFIRMED_ORDER_FILTER = {
  $or: [{ paymentMode: "cod" }, { paymentStatus: "paid" }],
};

export class OrderService {
  async create(orderData: CreateOrderData) {
    return await orderModel.create(orderData);
  }

  async createWithTransaction(
    orderData: CreateOrderData,
    idempotencyKey?: string | null,
  ) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const [createdOrder] = await orderModel.create([orderData], { session });

      if (idempotencyKey) {
        await idempotencyModel.create(
          [
            {
              key: idempotencyKey,
              userId: orderData.userId,
              status: "completed",
              response:
                createdOrder.toObject() as unknown as Record<string, unknown>,
            },
          ],
          { session },
        );
      }

      await session.commitTransaction();
      return createdOrder;
    } catch (err) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async getByUserId(
    userId: string,
    options?: {
      page?: number;
      limit?: number;
      projection?: Record<string, 1>;
    },
  ) {
    const page = options?.page ?? 1;
    const limit = options?.limit ?? 20;
    const skip = (page - 1) * limit;

    const query = { userId, ...CONFIRMED_ORDER_FILTER };

    const [orders, total] = await Promise.all([
      orderModel
        .find(query, options?.projection)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      orderModel.countDocuments(query),
    ]);

    return { orders, total, page, limit };
  }

  async getAll({
    page,
    limit,
    orderStatus,
    paymentStatus,
  }: {
    page: number;
    limit: number;
    orderStatus?: OrderStatus;
    paymentStatus?: "pending" | "paid" | "failed";
  }) {
    const skip = (page - 1) * limit;
    const filter: Record<string, unknown> = {};
    if (orderStatus) {
      filter.orderStatus = orderStatus;
    }
    if (paymentStatus) {
      filter.paymentStatus = paymentStatus;
    } else {
      Object.assign(filter, CONFIRMED_ORDER_FILTER);
    }

    const [orders, total] = await Promise.all([
      orderModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("customerId", "firstName lastName email")
        .exec(),
      orderModel.countDocuments(filter),
    ]);

    return { orders, total, page, limit };
  }

  async getById(orderId: string, projection?: Record<string, 1>) {
    return await orderModel
      .findById(orderId, projection)
      .populate("customerId")
      .exec();
  }

  async getByPaymentId(paymentId: string) {
    return await orderModel.findOne({ paymentId });
  }

  async updateStatus(orderId: string, orderStatus: OrderStatus) {
    return await orderModel.findByIdAndUpdate(
      orderId,
      { $set: { orderStatus } },
      { new: true, runValidators: true },
    );
  }

  async updatePaymentId(orderId: string, paymentId: string) {
    return await orderModel.findByIdAndUpdate(
      orderId,
      { $set: { paymentId } },
      { new: true },
    );
  }

  async updatePaymentStatus(
    orderId: string,
    paymentStatus: "pending" | "paid" | "failed",
  ) {
    return await orderModel.findByIdAndUpdate(
      orderId,
      { $set: { paymentStatus } },
      { new: true },
    );
  }

  async markOrderPaid(orderId: string, paymentTransactionId: string) {
    return await orderModel.findOneAndUpdate(
      { _id: orderId },
      [
        {
          $set: {
            paymentStatus: "paid",
            paymentTransactionId,
            orderStatus: {
              $cond: [
                { $in: ["$orderStatus", ["received", "cancelled"]] },
                "confirmed",
                "$orderStatus",
              ],
            },
          },
        },
      ],
      { new: true },
    );
  }

  /**
   * Atomically mark an unpaid order as paid once. Returns null if the order was
   * already paid (prevents duplicate Kafka PAYMENT_STATUS_UPDATE emissions when
   * client verify-payment and Razorpay webhook race concurrently).
   */
  async markOrderPaidIfUnpaid(orderId: string, paymentTransactionId: string) {
    return await orderModel.findOneAndUpdate(
      { _id: orderId, paymentStatus: { $ne: "paid" } },
      [
        {
          $set: {
            paymentStatus: "paid",
            paymentTransactionId,
            orderStatus: {
              $cond: [
                { $in: ["$orderStatus", ["received", "cancelled"]] },
                "confirmed",
                "$orderStatus",
              ],
            },
          },
        },
      ],
      { new: true },
    );
  }

  /**
   * Atomically mark a pending online order as cancelled/failed when the user exits
   * or fails checkout, and clear its idempotency lock so retries start fresh.
   */
  async cancelPendingOnlineOrder(orderId: string, userId: string) {
    const cancelledOrder = await orderModel.findOneAndUpdate(
      {
        _id: orderId,
        userId,
        paymentMode: { $ne: "cod" },
        paymentStatus: "pending",
      },
      { $set: { paymentStatus: "failed", orderStatus: "cancelled" } },
      { new: true },
    );

    if (cancelledOrder) {
      await idempotencyModel
        .deleteMany({
          userId,
          $or: [
            { "response._id": cancelledOrder._id },
            { "response.order._id": cancelledOrder._id },
          ],
        })
        .catch(() => {});
    }

    return cancelledOrder;
  }

  /**
   * Atomically mark a pending order as failed; never overwrites an already-paid order.
   */
  async markOrderFailedIfPending(
    orderId: string,
    paymentTransactionId?: string,
  ) {
    const update: Record<string, unknown> = { paymentStatus: "failed" };
    if (paymentTransactionId) {
      update.paymentTransactionId = paymentTransactionId;
    }
    return await orderModel.findOneAndUpdate(
      { _id: orderId, paymentStatus: "pending" },
      { $set: update },
      { new: true },
    );
  }
}
