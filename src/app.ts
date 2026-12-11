import express, { Request, Response } from "express";
import { globalErrorHandler } from "./common/middleware/globalErrorHandler";
import cookieParser from "cookie-parser";
import customerRouter from "./customer/customerRouter";
import couponRouter from "./coupon/couponRouter";
import orderRouter from "./order/orderRouter";
import paymentRouter from "./payment/paymentRouter";
import { WebhookRequest } from "./payment/paymentController";

const app = express();
app.use(cookieParser());
app.use(
  express.json({
    verify: (req, _res, buf) => {
      if (
        req.headers["x-razorpay-signature"] ||
        (req.url && req.url.includes("/webhook"))
      ) {
        (req as WebhookRequest).rawBody = buf;
      }
    },
  }),
);

app.get("/", (req: Request, res: Response) => {
  res.json({ message: "Hello from order service service!" });
});

app.use("/customer", customerRouter);
app.use("/coupons", couponRouter);
app.use("/orders", orderRouter);
app.use("/payments", paymentRouter);

app.use(globalErrorHandler);

export default app;
