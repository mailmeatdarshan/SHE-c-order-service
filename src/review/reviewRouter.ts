import express, { NextFunction, Request, Response } from "express";
import authenticate from "../common/middleware/authenticate";
import logger from "../config/logger";
import { asyncWrapper } from "../utils";
import { ReviewController } from "./reviewController";

const router = express.Router();
const reviewController = new ReviewController(logger);

/** Populate req.auth when a valid cookie/bearer JWT exists without rejecting guests. */
const optionalAuthenticate = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  authenticate(req, res, () => {
    next();
  });
};

router.get("/stats", asyncWrapper(reviewController.getStats));
router.get(
  "/summary-by-product",
  asyncWrapper(reviewController.getSummaryByProduct),
);
router.get("/", asyncWrapper(reviewController.list));
router.post("/", optionalAuthenticate, asyncWrapper(reviewController.create));
router.post("/:reviewId/helpful", asyncWrapper(reviewController.markHelpful));

export default router;
