import express from "express";
import { asyncWrapper } from "../utils";
import authenticate from "../common/middleware/authenticate";
import { canAccess } from "../common/middleware/canAccess";
import { Roles } from "../common/constants";
import logger from "../config/logger";
import { CouponController } from "./couponController";
import { CouponService } from "./couponService";

const router = express.Router();

const couponService = new CouponService();
const couponController = new CouponController(couponService, logger);

// Public read-only storefront offers (never exposes private/inactive/expired codes)
router.get("/public", asyncWrapper(couponController.getPublicOffers));

router.post(
  "/",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.create),
);

router.post(
  "/seed-defaults",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.seedDefaults),
);

router.get(
  "/",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.getList),
);

router.post("/verify", authenticate, asyncWrapper(couponController.verify));

router.put(
  "/:id",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.update),
);

router.patch(
  "/:id",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.update),
);

router.delete(
  "/:id",
  authenticate,
  canAccess([Roles.ADMIN]),
  asyncWrapper(couponController.delete),
);

export default router;
