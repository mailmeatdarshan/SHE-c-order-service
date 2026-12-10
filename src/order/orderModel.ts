import mongoose from "mongoose";
import {
  ORDER_STATUSES,
  Order,
  OrderItem,
  PAYMENT_MODES,
  PAYMENT_STATUSES,
  SHIPPING_METHODS,
} from "./orderTypes";

const orderItemSchema = new mongoose.Schema<OrderItem>(
  {
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    packSize: { type: String, trim: true },
    image: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema<Order>(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
    },
    userId: {
      type: String,
      required: true,
      index: true,
    },
    cart: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items: OrderItem[]) => items.length > 0,
        message: "Order cart cannot be empty",
      },
    },
    address: {
      type: String,
      required: true,
      trim: true,
    },
    comment: {
      type: String,
      trim: true,
    },
    paymentMode: {
      type: String,
      enum: PAYMENT_MODES,
      required: true,
    },
    shippingMethod: {
      type: String,
      enum: SHIPPING_METHODS,
      default: "standard",
    },
    couponCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    subtotal: { type: Number, required: true, min: 0 },
    discountTotal: { type: Number, required: true, min: 0, default: 0 },
    deliveryCharges: { type: Number, required: true, min: 0, default: 0 },
    taxes: { type: Number, required: true, min: 0, default: 0 },
    total: { type: Number, required: true, min: 0 },
    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "pending",
    },
    paymentId: {
      type: String,
      required: false,
      default: null,
    },
    paymentTransactionId: {
      type: String,
      required: false,
      default: null,
    },
    orderStatus: {
      type: String,
      enum: ORDER_STATUSES,
      default: "received",
    },
  },
  { timestamps: true },
);

export default mongoose.model<Order>("Order", orderSchema);
