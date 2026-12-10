import config from "config";
import createHttpError from "http-errors";
import Stripe from "stripe";
import logger from "../config/logger";
import {
  GatewayPaymentStatus,
  PaymentGW,
  PaymentOptions,
  PaymentSession,
  VerifiedSession,
} from "./paymentTypes";

export class StripeGW implements PaymentGW {
  private stripeClient: Stripe | null = null;

  private getClient(): Stripe {
    if (!this.stripeClient) {
      const configKey = config.has("stripe.secretKey")
        ? config.get<string | null>("stripe.secretKey")
        : null;
      const secretKey = (
        process.env.STRIPE_SECRET_KEY ||
        configKey ||
        ""
      ).trim();

      if (!secretKey) {
        throw createHttpError(
          503,
          "Stripe payment gateway is not configured (missing stripe.secretKey)",
        );
      }

      this.stripeClient = new Stripe(secretKey);
    }

    return this.stripeClient;
  }

  private getFrontendBaseUrl(): string {
    const configUrl = config.has("frontend.url")
      ? config.get<string>("frontend.url")
      : null;
    return (
      process.env.FRONTEND_URL ||
      configUrl ||
      "http://localhost:3000"
    ).replace(/\/$/, "");
  }

  async createSession(options: PaymentOptions): Promise<PaymentSession> {
    const stripe = this.getClient();
    const frontendUrl = this.getFrontendBaseUrl();
    const unitAmountInPaise = Math.round(options.amount * 100);

    try {
      const session = await stripe.checkout.sessions.create(
        {
          metadata: {
            orderId: options.orderId,
          },
          line_items: [
            {
              price_data: {
                unit_amount: unitAmountInPaise,
                product_data: {
                  name: "SHE Commerce Store",
                  description: `Order #${options.orderId}`,
                },
                currency: options.currency || "inr",
              },
              quantity: 1,
            },
          ],
          mode: "payment",
          success_url: `${frontendUrl}/payment?success=true&orderId=${encodeURIComponent(options.orderId)}`,
          cancel_url: `${frontendUrl}/payment?success=false&orderId=${encodeURIComponent(options.orderId)}`,
        },
        options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : undefined,
      );

      if (!session.url) {
        throw createHttpError(
          502,
          "Stripe checkout session did not return a redirect URL",
        );
      }

      logger.info("Stripe checkout session created", {
        orderId: options.orderId,
        sessionId: session.id,
        amount: options.amount,
      });

      return {
        id: session.id,
        paymentUrl: session.url,
        paymentStatus: session.payment_status as GatewayPaymentStatus,
      };
    } catch (error) {
      logger.error("Stripe createSession error", {
        orderId: options.orderId,
        error: error instanceof Error ? error.message : String(error),
      });
      if ((error as { statusCode?: number; status?: number })?.status) {
        throw error;
      }
      throw createHttpError(
        502,
        error instanceof Error
          ? `Payment gateway error: ${error.message}`
          : "Unable to create Stripe payment session",
      );
    }
  }

  async getSession(id: string): Promise<VerifiedSession | null> {
    const stripe = this.getClient();
    try {
      const session = await stripe.checkout.sessions.retrieve(id);
      return {
        id: session.id,
        metadata: {
          orderId: session.metadata?.orderId ?? "",
        },
        paymentStatus: session.payment_status as GatewayPaymentStatus,
      };
    } catch (error) {
      logger.error("Stripe getSession error", {
        sessionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw createHttpError(
        502,
        error instanceof Error
          ? `Payment gateway error: ${error.message}`
          : "Unable to retrieve Stripe payment session",
      );
    }
  }
}
