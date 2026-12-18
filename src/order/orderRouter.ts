import express from "express";
import { Roles } from "../common/constants";
import { createMessageBroker } from "../common/factories/brokerFactory";
import { createPaymentGateway } from "../common/factories/paymentFactory";
import authenticate from "../common/middleware/authenticate";
import { canAccess } from "../common/middleware/canAccess";
import logger from "../config/logger";
import { CouponService } from "../coupon/couponService";
import { CustomerService } from "../customer/customerService";
import { ProductCacheService } from "../productCache/productCacheService";
import { asyncWrapper } from "../utils";
import { OrderController } from "./orderController";
import { OrderService } from "./orderService";

const router = express.Router();

const orderService = new OrderService();
const customerService = new CustomerService();
const couponService = new CouponService();
const productCacheService = new ProductCacheService();
const broker = createMessageBroker();
const paymentGw = createPaymentGateway();

const orderController = new OrderController(
  orderService,
  customerService,
  couponService,
  productCacheService,
  broker,
  logger,
  paymentGw,
);

router.post("/", authenticate, asyncWrapper(orderController.create));
router.post(
  "/verify-payment",
  authenticate,
  asyncWrapper(orderController.verifyPayment),
);
router.post(
  "/:orderId/cancel-pending",
  authenticate,
  asyncWrapper(orderController.cancelPending),
);
router.get(
  "/",
  authenticate,
  canAccess([Roles.ADMIN, Roles.MANAGER]),
  asyncWrapper(orderController.getAll),
);
router.get("/mine", authenticate, asyncWrapper(orderController.getMyOrders));
router.get("/:orderId", authenticate, asyncWrapper(orderController.getSingle));
router.patch(
  "/change-status/:orderId",
  authenticate,
  canAccess([Roles.ADMIN, Roles.MANAGER]),
  asyncWrapper(orderController.changeStatus),
);

export default router;
