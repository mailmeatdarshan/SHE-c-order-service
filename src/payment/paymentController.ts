import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import { CustomerService } from "../customer/customerService";
import { publishOrderEventSafe } from "../order/orderEventPublisher";
import { OrderService } from "../order/orderService";
import { OrderEvents } from "../order/orderTypes";
import { MessageBroker } from "../types/broker";
import { PaymentGW } from "./paymentTypes";

export interface WebhookRequest extends Request {
  rawBody?: Buffer;
}

interface RazorpayEntityNotes {
  orderId?: string;
}

interface RazorpayPaymentEntity {
  id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  notes?: RazorpayEntityNotes;
}

interface RazorpayOrderEntity {
  id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  receipt?: string;
  notes?: RazorpayEntityNotes;
}

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: { entity?: RazorpayPaymentEntity };
    order?: { entity?: RazorpayOrderEntity };
  };
}

export class PaymentController {
  constructor(
    private paymentGw: PaymentGW,
    private orderService: OrderService,
    private customerService: CustomerService,
    private broker: MessageBroker,
    private logger: Logger,
  ) {}

  handleWebhook = async (req: Request, res: Response, next: NextFunction) => {
    const signatureHeader = req.headers["x-razorpay-signature"];
    const signature =
      typeof signatureHeader === "string" ? signatureHeader.trim() : "";
    const rawBody = (req as WebhookRequest).rawBody;

    if (!signature || !rawBody) {
      this.logger.warn("Razorpay webhook missing signature or raw body");
      return next(createHttpError(400, "Missing webhook signature or payload"));
    }

    if (!this.paymentGw.verifyWebhookSignature) {
      return next(
        createHttpError(
          501,
          "Configured payment gateway does not support webhook verification",
        ),
      );
    }

    const isValid = this.paymentGw.verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      this.logger.warn("Invalid Razorpay webhook signature", {
        eventId: req.headers["x-razorpay-event-id"],
      });
      return next(createHttpError(400, "Invalid webhook signature"));
    }

    const body = (req.body || {}) as RazorpayWebhookPayload;
    const event = typeof body.event === "string" ? body.event : "";
    const paymentEntity = body.payload?.payment?.entity;
    const orderEntity = body.payload?.order?.entity;

    const razorpayPaymentId =
      typeof paymentEntity?.id === "string" ? paymentEntity.id.trim() : "";
    const razorpayOrderId =
      typeof paymentEntity?.order_id === "string" && paymentEntity.order_id.trim()
        ? paymentEntity.order_id.trim()
        : typeof orderEntity?.id === "string"
          ? orderEntity.id.trim()
          : "";
    const notesOrderId =
      typeof paymentEntity?.notes?.orderId === "string"
        ? paymentEntity.notes.orderId.trim()
        : typeof orderEntity?.notes?.orderId === "string"
          ? orderEntity.notes.orderId.trim()
          : "";

    if (
      event !== "payment.captured" &&
      event !== "order.paid" &&
      event !== "payment.failed"
    ) {
      return res.status(200).json({ success: true, ignored: true });
    }

    if (!razorpayOrderId) {
      this.logger.warn("Razorpay webhook missing Razorpay order ID", {
        event,
        razorpayPaymentId,
      });
      return res.status(200).json({ success: true, ignored: true });
    }

    let existingOrder = await this.orderService.getByPaymentId(razorpayOrderId);
    if (!existingOrder && mongoose.isValidObjectId(notesOrderId)) {
      const candidate = await this.orderService.getById(notesOrderId);
      if (
        candidate &&
        candidate.paymentMode !== "cod" &&
        (!candidate.paymentId || candidate.paymentId === razorpayOrderId)
      ) {
        existingOrder = candidate;
      }
    }

    if (!existingOrder) {
      this.logger.warn("Razorpay webhook order not found locally", {
        event,
        razorpayOrderId,
        razorpayPaymentId,
      });
      return res.status(200).json({ success: true, ignored: true });
    }

    if (existingOrder.paymentMode === "cod") {
      return res.status(200).json({ success: true, ignored: true });
    }

    if (existingOrder.paymentId && existingOrder.paymentId !== razorpayOrderId) {
      this.logger.warn("Razorpay webhook order paymentId mismatch", {
        orderId: existingOrder._id,
        expectedPaymentId: existingOrder.paymentId,
        receivedRazorpayOrderId: razorpayOrderId,
      });
      return next(createHttpError(400, "Order payment reference mismatch"));
    }

    const dbOrderId = String(existingOrder._id);

    if (event === "payment.captured" || event === "order.paid") {
      if (existingOrder.paymentStatus === "paid") {
        return res.status(200).json({ success: true });
      }

      if (this.paymentGw.verifyCapturedWebhookPayment) {
        await this.paymentGw.verifyCapturedWebhookPayment({
          razorpayOrderId,
          razorpayPaymentId: razorpayPaymentId || undefined,
          expectedAmountInInr: existingOrder.total,
        });
      }

      if (!existingOrder.paymentId) {
        await this.orderService.updatePaymentId(dbOrderId, razorpayOrderId);
      }

      const updatedOrder = await this.orderService.markOrderPaidIfUnpaid(
        dbOrderId,
        razorpayPaymentId || razorpayOrderId,
      );

      if (updatedOrder) {
        const customer =
          (await this.customerService.getByUserId(updatedOrder.userId)) ||
          (await this.customerService.getById(
            String(updatedOrder.customerId),
          ));

        await publishOrderEventSafe(
          this.broker,
          this.logger,
          OrderEvents.PAYMENT_STATUS_UPDATE,
          updatedOrder.toObject() as unknown as Record<string, unknown>,
          customer ? customer.toObject() : updatedOrder.customerId,
        );

        this.logger.info("Razorpay webhook marked order as paid", {
          event,
          orderId: updatedOrder._id,
          razorpayOrderId,
          razorpayPaymentId,
        });
      }

      return res.status(200).json({ success: true });
    }

    // event === "payment.failed"
    const failedOrder = await this.orderService.markOrderFailedIfPending(
      dbOrderId,
      razorpayPaymentId || undefined,
    );

    if (failedOrder) {
      const customer =
        (await this.customerService.getByUserId(failedOrder.userId)) ||
        (await this.customerService.getById(String(failedOrder.customerId)));

      await publishOrderEventSafe(
        this.broker,
        this.logger,
        OrderEvents.PAYMENT_STATUS_UPDATE,
        failedOrder.toObject() as unknown as Record<string, unknown>,
        customer ? customer.toObject() : failedOrder.customerId,
      );

      this.logger.warn("Razorpay webhook marked order payment as failed", {
        event,
        orderId: failedOrder._id,
        razorpayOrderId,
        razorpayPaymentId,
      });
    }

    return res.status(200).json({ success: true });
  };
}
