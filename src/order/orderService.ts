import orderModel from "./orderModel";
import { CreateOrderData, OrderStatus } from "./orderTypes";

export class OrderService {
  /** Create and persist a new order document. */
  async create(orderData: CreateOrderData) {
    return await orderModel.create(orderData);
  }

  /** Fetch all orders belonging to a specific user ID, newest first. */
  async getByUserId(userId: string) {
    return await orderModel.find({ userId }).sort({ createdAt: -1 });
  }

  /** Fetch paginated orders for admin/manager views, populated with customer details. */
  async getAll({ page, limit }: { page: number; limit: number }) {
    const skip = (page - 1) * limit;
    const [orders, total] = await Promise.all([
      orderModel
        .find()
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("customerId")
        .exec(),
      orderModel.countDocuments(),
    ]);

    return { orders, total, page, limit };
  }

  /** Fetch a single order by ID with optional field projection, populated with customer details. */
  async getById(orderId: string, projection?: Record<string, 1>) {
    return await orderModel
      .findById(orderId, projection)
      .populate("customerId")
      .exec();
  }

  /** Update an order's fulfillment status and return the updated document. */
  async updateStatus(orderId: string, orderStatus: OrderStatus) {
    return await orderModel.findByIdAndUpdate(
      orderId,
      { $set: { orderStatus } },
      { new: true, runValidators: true },
    );
  }
}
