import mongoose from "mongoose";

export const PAYMENT_MODES = [
  "card",
  "shop_pay",
  "apple_pay",
  "paypal",
  "afterpay",
  "cod",
] as const;

export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const SHIPPING_METHODS = ["standard", "express"] as const;
export type ShippingMethod = (typeof SHIPPING_METHODS)[number];

export const ORDER_STATUSES = [
  "received",
  "confirmed",
  "prepared",
  "out_for_delivery",
  "delivered",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ["pending", "paid", "failed"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface OrderItem {
  productId: string;
  name: string;
  packSize?: string;
  image?: string;
  price: number;
  quantity: number;
}

export interface Order {
  customerId: mongoose.Types.ObjectId;
  userId: string;
  cart: OrderItem[];
  address: string;
  comment?: string;
  paymentMode: PaymentMode;
  shippingMethod: ShippingMethod;
  couponCode?: string;
  subtotal: number;
  discountTotal: number;
  deliveryCharges: number;
  taxes: number;
  total: number;
  paymentStatus: PaymentStatus;
  paymentId?: string | null;
  paymentTransactionId?: string | null;
  orderStatus: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateOrderData {
  customerId: mongoose.Types.ObjectId;
  userId: string;
  cart: OrderItem[];
  address: string;
  comment?: string;
  paymentMode: PaymentMode;
  shippingMethod: ShippingMethod;
  couponCode?: string;
  subtotal: number;
  discountTotal: number;
  deliveryCharges: number;
  taxes: number;
  total: number;
  paymentStatus: PaymentStatus;
  paymentId?: string | null;
  paymentTransactionId?: string | null;
  orderStatus: OrderStatus;
}

export enum OrderEvents {
  ORDER_CREATE = "ORDER_CREATE",
  ORDER_STATUS_UPDATE = "ORDER_STATUS_UPDATE",
  PAYMENT_STATUS_UPDATE = "PAYMENT_STATUS_UPDATE",
  CONTACT_INQUIRY = "CONTACT_INQUIRY",
}

