import crypto from "crypto";
import config from "config";
import createHttpError from "http-errors";
import Razorpay from "razorpay";
import logger from "../config/logger";
import {
  GatewayPaymentStatus,
  PaymentGW,
  PaymentOptions,
  PaymentSession,
  VerifiedPaymentResult,
  VerifiedSession,
  VerifyPaymentInput,
} from "./paymentTypes";

export function verifyRazorpaySignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  razorpaySignature: string,
  keySecret: string,
): boolean {
  const expectedHex = crypto
    .createHmac("sha256", keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const providedBuf = Buffer.from(razorpaySignature.trim(), "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export class RazorpayGW implements PaymentGW {
  private client: Razorpay | null = null;
  private cachedKeyId: string | null = null;
  private cachedKeySecret: string | null = null;

  private getCredentials(): { keyId: string; keySecret: string } {
    if (!this.cachedKeyId || !this.cachedKeySecret) {
      const cfgKeyId = config.has("razorpay.keyId")
        ? config.get<string | null>("razorpay.keyId")
        : null;
      const cfgKeySecret = config.has("razorpay.keySecret")
        ? config.get<string | null>("razorpay.keySecret")
        : null;

      const keyId = (process.env.RAZORPAY_KEY_ID || cfgKeyId || "").trim();
      const keySecret = (
        process.env.RAZORPAY_KEY_SECRET ||
        cfgKeySecret ||
        ""
      ).trim();

      if (!keyId || !keySecret) {
        throw createHttpError(
          503,
          "Razorpay gateway is not configured (missing razorpay.keyId or razorpay.keySecret)",
        );
      }

      this.cachedKeyId = keyId;
      this.cachedKeySecret = keySecret;
    }

    return {
      keyId: this.cachedKeyId,
      keySecret: this.cachedKeySecret,
    };
  }

  private getClient(): Razorpay {
    const { keyId, keySecret } = this.getCredentials();
    if (!this.client) {
      this.client = new Razorpay({
        key_id: keyId,
        key_secret: keySecret,
      });
    }
    return this.client;
  }

  async createSession(options: PaymentOptions): Promise<PaymentSession> {
    const { keyId } = this.getCredentials();
    const razorpay = this.getClient();
    const amountInPaise = Math.round(options.amount * 100);

    if (!Number.isInteger(amountInPaise) || amountInPaise < 100) {
      throw createHttpError(
        400,
        "Order amount must be at least ₹1.00 for online payment",
      );
    }

    try {
      const rzpOrder = await razorpay.orders.create({
        amount: amountInPaise,
        currency: (options.currency || "INR").toUpperCase(),
        receipt: options.orderId.slice(0, 40),
        notes: {
          orderId: options.orderId,
        },
      });

      logger.info("Razorpay order created", {
        orderId: options.orderId,
        razorpayOrderId: rzpOrder.id,
        amountInPaise,
      });

      return {
        id: rzpOrder.id,
        keyId,
        amount: Number(rzpOrder.amount),
        currency: rzpOrder.currency,
        paymentUrl: null,
        paymentStatus:
          rzpOrder.status === "paid"
            ? ("paid" as GatewayPaymentStatus)
            : ("unpaid" as GatewayPaymentStatus),
      };
    } catch (error) {
      logger.error("Razorpay createSession error", {
        orderId: options.orderId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (createHttpError.isHttpError(error)) {
        throw error;
      }
      throw createHttpError(
        502,
        error instanceof Error
          ? `Payment gateway error: ${error.message}`
          : "Unable to create Razorpay order",
      );
    }
  }

  async getSession(id: string): Promise<VerifiedSession | null> {
    const razorpay = this.getClient();
    try {
      const rzpOrder = await razorpay.orders.fetch(id);
      const notes = (rzpOrder.notes ?? {}) as Record<string, string>;
      return {
        id: rzpOrder.id,
        metadata: {
          orderId: String(notes.orderId || rzpOrder.receipt || ""),
        },
        paymentStatus:
          rzpOrder.status === "paid"
            ? ("paid" as GatewayPaymentStatus)
            : ("unpaid" as GatewayPaymentStatus),
        amount: Number(rzpOrder.amount),
        currency: rzpOrder.currency,
      };
    } catch (error) {
      logger.error("Razorpay getSession error", {
        razorpayOrderId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw createHttpError(
        502,
        error instanceof Error
          ? `Payment gateway error: ${error.message}`
          : "Unable to fetch Razorpay order",
      );
    }
  }

  async verifyPayment({
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    expectedAmountInInr,
  }: VerifyPaymentInput): Promise<VerifiedPaymentResult> {
    const { keySecret } = this.getCredentials();

    const isSignatureValid = verifyRazorpaySignature(
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      keySecret,
    );

    if (!isSignatureValid) {
      logger.warn("Invalid Razorpay payment signature detected", {
        razorpayOrderId,
        razorpayPaymentId,
      });
      throw createHttpError(400, "Invalid payment signature");
    }

    const razorpay = this.getClient();
    let payment;
    try {
      payment = await razorpay.payments.fetch(razorpayPaymentId);
    } catch (error) {
      logger.error("Failed to fetch Razorpay payment details", {
        razorpayOrderId,
        razorpayPaymentId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw createHttpError(502, "Unable to confirm payment with Razorpay");
    }

    const expectedPaise = Math.round(expectedAmountInInr * 100);
    if (payment.order_id !== razorpayOrderId) {
      throw createHttpError(400, "Payment does not match the order ID");
    }
    if (Number(payment.amount) !== expectedPaise) {
      throw createHttpError(400, "Payment amount mismatch");
    }
    if (String(payment.currency).toUpperCase() !== "INR") {
      throw createHttpError(400, "Invalid payment currency");
    }
    if (payment.status !== "captured" && payment.status !== "authorized") {
      throw createHttpError(
        400,
        `Payment is not completed (status: ${payment.status})`,
      );
    }

    logger.info("Razorpay payment verified successfully", {
      razorpayOrderId,
      razorpayPaymentId,
      status: payment.status,
      amountInPaise: payment.amount,
    });

    return {
      verified: true,
      paymentId: payment.id,
      status: payment.status,
    };
  }
}
