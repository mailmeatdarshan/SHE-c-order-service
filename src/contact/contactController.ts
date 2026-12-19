import config from "config";
import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { Logger } from "winston";
import { OrderEvents } from "../order/orderTypes";
import { MessageBroker } from "../types/broker";
import { ContactInquiryModel } from "./contactModel";

const EMAIL_REGEX =
  /^[^\s@<>()[\]\\,;:\s@"]+@[^\s@<>()[\]\\,;:\s@"]+\.[^\s@<>()[\]\\,;:\s@"]{2,}$/;

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 5;
const MAX_TRACKED_IPS = 2000;

export class ContactController {
  private readonly rateBuckets = new Map<string, number[]>();

  constructor(
    private readonly broker: MessageBroker,
    private readonly logger: Logger,
  ) {}

  private extractClientIp(req: Request): string {
    const cfIp = req.headers["cf-connecting-ip"];
    if (typeof cfIp === "string" && cfIp.trim()) {
      return cfIp.trim();
    }
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
      return forwarded[0].trim();
    }
    return req.ip || req.socket.remoteAddress || "unknown";
  }

  private isRateLimited(ip: string, now: number): boolean {
    if (this.rateBuckets.size >= MAX_TRACKED_IPS && !this.rateBuckets.has(ip)) {
      const oldestKey = this.rateBuckets.keys().next().value;
      if (oldestKey) this.rateBuckets.delete(oldestKey);
    }

    const cutoff = now - RATE_WINDOW_MS;
    const recent = (this.rateBuckets.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= RATE_MAX_REQUESTS) {
      this.rateBuckets.set(ip, recent);
      return true;
    }

    recent.push(now);
    this.rateBuckets.set(ip, recent);
    return false;
  }

  submit = async (req: Request, res: Response, next: NextFunction) => {
    const body = (req.body ?? {}) as Record<string, unknown>;

    // Quietly ignore automated spam bot submissions targeting the hidden honeypot field
    if (typeof body.website === "string" && body.website.trim().length > 0) {
      return res.status(202).json({
        success: true,
        message: "Thank you. Your message has been received.",
      });
    }

    const clientIp = this.extractClientIp(req);
    if (this.isRateLimited(clientIp, Date.now())) {
      return next(
        createHttpError(
          429,
          "Too many contact requests. Please wait a few minutes and try again.",
        ),
      );
    }

    const rawName = typeof body.fullName === "string" ? body.fullName : "";
    const rawEmail = typeof body.email === "string" ? body.email : "";
    const rawSubject = typeof body.subject === "string" ? body.subject : "";
    const rawMessage = typeof body.message === "string" ? body.message : "";
    const isUrgent = Boolean(body.isUrgent);

    const fullName = rawName.replace(/[\r\n]+/g, " ").trim();
    const email = rawEmail.trim();
    const subject = rawSubject.replace(/[\r\n]+/g, " ").trim();
    const message = rawMessage.trim();

    if (fullName.length > 120) {
      return next(
        createHttpError(400, "Full name must be 120 characters or fewer."),
      );
    }

    if (
      !email ||
      email.length > 254 ||
      /[\r\n]/.test(email) ||
      !EMAIL_REGEX.test(email)
    ) {
      return next(createHttpError(400, "Please enter a valid email address."));
    }

    if (!subject || subject.length > 200) {
      return next(
        createHttpError(
          400,
          "Subject is required and must be 200 characters or fewer.",
        ),
      );
    }

    if (message.length < 5 || message.length > 3000) {
      return next(
        createHttpError(
          400,
          "Message must be between 5 and 3,000 characters.",
        ),
      );
    }

    const saved = await ContactInquiryModel.create({
      fullName,
      email,
      subject,
      message,
      isUrgent,
      sourceIp: clientIp,
    });

    const orderTopic = config.has("kafka.orderTopic")
      ? config.get<string>("kafka.orderTopic")
      : "order";

    try {
      await this.broker.sendMessage(
        orderTopic,
        JSON.stringify({
          event_type: OrderEvents.CONTACT_INQUIRY,
          data: {
            _id: String(saved._id),
            fullName: saved.fullName,
            email: saved.email,
            subject: saved.subject,
            message: saved.message,
            isUrgent: saved.isUrgent,
            submittedAt: saved.createdAt.toISOString(),
          },
        }),
        String(saved._id),
      );
    } catch (err) {
      this.logger.error("Failed to publish contact inquiry to Kafka", {
        inquiryId: String(saved._id),
        error: err instanceof Error ? err.message : String(err),
      });
      return next(
        createHttpError(
          503,
          "Your message was saved, but our email relay is temporarily busy. Please also reach us at shriharienterprises.operations@gmail.com.",
        ),
      );
    }

    this.logger.info("Contact inquiry submitted", {
      inquiryId: String(saved._id),
      isUrgent: saved.isUrgent,
    });

    return res.status(201).json({
      success: true,
      inquiryId: String(saved._id),
      message: "Message sent! Our team will get back to you shortly.",
    });
  };
}
