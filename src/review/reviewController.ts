import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import orderModel from "../order/orderModel";
import { AuthRequest } from "../types";
import { ReviewModel } from "./reviewModel";

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i;
const ALLOWED_TAGS = new Set([
  "Exterior",
  "Gloss",
  "Steel",
  "Coverage",
  "Thinner",
  "Primer",
]);

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 5;
const MAX_TRACKED_IPS = 2000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRatingBreakdown(
  rows: Array<{ _id: number; count: number }>,
): Record<1 | 2 | 3 | 4 | 5, number> {
  const breakdown: Record<1 | 2 | 3 | 4 | 5, number> = {
    5: 0,
    4: 0,
    3: 0,
    2: 0,
    1: 0,
  };
  for (const row of rows) {
    const key = Math.round(row._id) as 1 | 2 | 3 | 4 | 5;
    if (key >= 1 && key <= 5) {
      breakdown[key] = row.count;
    }
  }
  return breakdown;
}

export class ReviewController {
  private readonly rateBuckets = new Map<string, number[]>();
  private readonly helpfulBuckets = new Map<string, number>();

  constructor(private readonly logger: Logger) {}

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

  private async computeStats(productId?: string) {
    const reviewMatch: Record<string, unknown> = {};
    if (productId && OBJECT_ID_REGEX.test(productId)) {
      reviewMatch.productId = productId;
    }

    const [orderCounts, reviewRows] = await Promise.all([
      Promise.all([
        orderModel.countDocuments({
          orderStatus: { $ne: "cancelled" },
          $or: [{ paymentMode: "cod" }, { paymentStatus: "paid" }],
        }),
        orderModel.countDocuments({
          orderStatus: "delivered",
        }),
      ]),
      ReviewModel.aggregate<{ _id: number; count: number }>([
        { $match: reviewMatch },
        { $group: { _id: "$rating", count: { $sum: 1 } } },
      ]),
    ]);

    const [totalOrders, deliveredOrders] = orderCounts;
    const breakdown = buildRatingBreakdown(reviewRows);
    const totalReviews =
      breakdown[5] + breakdown[4] + breakdown[3] + breakdown[2] + breakdown[1];

    const weightedSum =
      breakdown[5] * 5 +
      breakdown[4] * 4 +
      breakdown[3] * 3 +
      breakdown[2] * 2 +
      breakdown[1] * 1;
    const averageRating =
      totalReviews > 0 ? Number((weightedSum / totalReviews).toFixed(1)) : 0;

    return {
      totalOrders,
      deliveredOrders,
      totalReviews,
      averageRating,
      breakdown,
    };
  }

  getStats = async (req: Request, res: Response) => {
    const productId =
      typeof req.query.productId === "string"
        ? req.query.productId.trim()
        : undefined;
    const stats = await this.computeStats(productId);
    return res.json(stats);
  };

  getSummaryByProduct = async (_req: Request, res: Response) => {
    const rows = await ReviewModel.aggregate<{
      _id: string;
      count: number;
      avgRating: number;
    }>([
      { $match: { productId: { $nin: [null, ""] } } },
      {
        $group: {
          _id: "$productId",
          count: { $sum: 1 },
          avgRating: { $avg: "$rating" },
        },
      },
    ]);

    const summaries: Record<
      string,
      { count: number; averageRating: number }
    > = {};
    for (const row of rows) {
      if (row._id) {
        summaries[row._id] = {
          count: row.count,
          averageRating: Number((row.avgRating || 0).toFixed(1)),
        };
      }
    }

    return res.json({ summaries });
  };

  list = async (req: Request, res: Response) => {
    const productId =
      typeof req.query.productId === "string"
        ? req.query.productId.trim()
        : "";
    const tag = typeof req.query.tag === "string" ? req.query.tag.trim() : "";
    const q =
      typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const sortMode =
      req.query.sort === "newest" ? "newest" : ("highest" as const);

    const parsedPage = Number(req.query.page) || 1;
    const parsedLimit = Number(req.query.limit) || 10;
    const page = Math.max(1, Math.floor(parsedPage));
    const limit = Math.min(50, Math.max(1, Math.floor(parsedLimit)));

    const filter: Record<string, unknown> = {};
    if (productId && OBJECT_ID_REGEX.test(productId)) {
      filter.productId = productId;
    }
    if (tag && ALLOWED_TAGS.has(tag)) {
      filter.tags = tag;
    }
    if (q) {
      const pattern = new RegExp(escapeRegex(q), "i");
      filter.$or = [{ title: pattern }, { body: pattern }, { author: pattern }];
    }

    const sortObj: Record<string, 1 | -1> =
      sortMode === "newest"
        ? { createdAt: -1 }
        : { rating: -1, createdAt: -1 };

    const [items, total, stats] = await Promise.all([
      ReviewModel.find(filter)
        .select("-userId -__v")
        .sort(sortObj)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ReviewModel.countDocuments(filter),
      this.computeStats(productId || undefined),
    ]);

    return res.json({
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      stats,
    });
  };

  create = async (req: Request, res: Response, next: NextFunction) => {
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (typeof body.website === "string" && body.website.trim().length > 0) {
      return res.status(202).json({ accepted: true });
    }

    const clientIp = this.extractClientIp(req);
    if (this.isRateLimited(clientIp, Date.now())) {
      return next(
        createHttpError(
          429,
          "Too many reviews submitted recently. Please wait a few minutes.",
        ),
      );
    }

    const author =
      typeof body.author === "string"
        ? body.author.replace(/[\r\n]+/g, " ").trim()
        : "";
    const location =
      typeof body.location === "string"
        ? body.location.replace(/[\r\n]+/g, " ").trim()
        : "";
    const productId =
      typeof body.productId === "string" ? body.productId.trim() : "";
    const productName =
      typeof body.productName === "string"
        ? body.productName.replace(/[\r\n]+/g, " ").trim()
        : "";
    const variantLabel =
      typeof body.variantLabel === "string"
        ? body.variantLabel.replace(/[\r\n]+/g, " ").trim()
        : "";
    const title =
      typeof body.title === "string"
        ? body.title.replace(/[\r\n]+/g, " ").trim()
        : "";
    const reviewBody = typeof body.body === "string" ? body.body.trim() : "";
    const rating = Number(body.rating);

    if (author.length < 2 || author.length > 80) {
      return next(
        createHttpError(400, "Name must be between 2 and 80 characters."),
      );
    }
    if (location.length > 80) {
      return next(
        createHttpError(400, "Location must be 80 characters or fewer."),
      );
    }
    if (productId && !OBJECT_ID_REGEX.test(productId)) {
      return next(createHttpError(400, "Invalid productId."));
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return next(
        createHttpError(400, "Rating must be a whole number from 1 to 5."),
      );
    }
    if (title.length < 2 || title.length > 120) {
      return next(
        createHttpError(400, "Headline must be between 2 and 120 characters."),
      );
    }
    if (reviewBody.length < 10 || reviewBody.length > 2000) {
      return next(
        createHttpError(
          400,
          "Review must be between 10 and 2,000 characters.",
        ),
      );
    }

    const tags = Array.isArray(body.tags)
      ? Array.from(
          new Set(
            body.tags
              .filter((t): t is string => typeof t === "string")
              .map((t) => t.trim())
              .filter((t) => ALLOWED_TAGS.has(t)),
          ),
        ).slice(0, 6)
      : [];

    const userId = (req as AuthRequest).auth?.sub || null;
    let verifiedBuyer = false;
    if (userId) {
      const orderQuery: Record<string, unknown> = {
        userId,
        orderStatus: { $ne: "cancelled" },
        $or: [{ paymentMode: "cod" }, { paymentStatus: "paid" }],
      };
      if (productId) {
        orderQuery["cart.productId"] = productId;
      }
      verifiedBuyer = Boolean(await orderModel.exists(orderQuery));
    }

    const created = await ReviewModel.create({
      productId: productId || null,
      productName: productName || "Shri Hari Coatings",
      author,
      location,
      rating,
      title,
      body: reviewBody,
      variantLabel,
      tags,
      verifiedBuyer,
      userId,
    });

    this.logger.info("Customer review created", {
      reviewId: String(created._id),
      productId: productId || null,
      rating,
      verifiedBuyer,
    });

    const sanitized = created.toObject();
    delete sanitized.userId;

    return res.status(201).json({ item: sanitized });
  };

  markHelpful = async (req: Request, res: Response, next: NextFunction) => {
    const rawId = req.params.reviewId;
    const reviewId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!reviewId || !mongoose.Types.ObjectId.isValid(reviewId)) {
      return next(createHttpError(400, "Invalid review ID."));
    }

    const clientIp = this.extractClientIp(req);
    const dedupKey = `${clientIp}:${reviewId}`;
    const now = Date.now();
    const lastVotedAt = this.helpfulBuckets.get(dedupKey);
    if (lastVotedAt && now - lastVotedAt < 24 * 60 * 60 * 1000) {
      const existing = await ReviewModel.findById(reviewId)
        .select("helpfulCount")
        .lean();
      if (!existing) {
        return next(createHttpError(404, "Review not found."));
      }
      return res.json({
        reviewId,
        helpfulCount: existing.helpfulCount,
      });
    }

    if (this.helpfulBuckets.size >= MAX_TRACKED_IPS) {
      const oldestKey = this.helpfulBuckets.keys().next().value;
      if (oldestKey) this.helpfulBuckets.delete(oldestKey);
    }
    this.helpfulBuckets.set(dedupKey, now);

    const updated = await ReviewModel.findByIdAndUpdate(
      reviewId,
      { $inc: { helpfulCount: 1 } },
      { new: true },
    )
      .select("helpfulCount")
      .lean();

    if (!updated) {
      return next(createHttpError(404, "Review not found."));
    }

    return res.json({
      reviewId: String(updated._id),
      helpfulCount: updated.helpfulCount,
    });
  };
}
