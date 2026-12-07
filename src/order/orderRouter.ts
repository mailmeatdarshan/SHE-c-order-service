import express from "express";
import authenticate from "../common/middleware/authenticate";
import logger from "../config/logger";
import { CustomerService } from "../customer/customerService";
import { CouponService } from "../coupon/couponService";
import { asyncWrapper } from "../utils";
import { OrderController } from "./orderController";
import { OrderService } from "./orderService";

const router = express.Router();

const orderService = new OrderService();
const customerService = new CustomerService();
const couponService = new CouponService();
const orderController = new OrderController(
  orderService,
  customerService,
  couponService,
  logger,
);

router.post("/", authenticate, asyncWrapper(orderController.create));
router.get("/mine", authenticate, asyncWrapper(orderController.getMyOrders));

export default router;
