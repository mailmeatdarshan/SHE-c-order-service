import orderModel from "./orderModel";
import { CreateOrderData } from "./orderTypes";

export class OrderService {
  /** Create and persist a new order document. */
  async create(orderData: CreateOrderData) {
    return await orderModel.create(orderData);
  }

  /** Fetch all orders belonging to a specific user ID, newest first. */
  async getByUserId(userId: string) {
    return await orderModel.find({ userId }).sort({ createdAt: -1 });
  }
}
