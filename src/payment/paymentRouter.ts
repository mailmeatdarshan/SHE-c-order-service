import express from "express";
import { createMessageBroker } from "../common/factories/brokerFactory";
import { createPaymentGateway } from "../common/factories/paymentFactory";
import logger from "../config/logger";
import { CustomerService } from "../customer/customerService";
import { OrderService } from "../order/orderService";
import { asyncWrapper } from "../utils";
import { PaymentController } from "./paymentController";

const router = express.Router();

const paymentGw = createPaymentGateway();
const orderService = new OrderService();
const customerService = new CustomerService();
const broker = createMessageBroker();

const paymentController = new PaymentController(
  paymentGw,
  orderService,
  customerService,
  broker,
  logger,
);

router.post("/webhook", asyncWrapper(paymentController.handleWebhook));

export default router;
