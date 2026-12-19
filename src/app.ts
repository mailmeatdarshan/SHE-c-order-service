import config from "config";
import cors from "cors";
import express, { Request, Response } from "express";
import { globalErrorHandler } from "./common/middleware/globalErrorHandler";
import cookieParser from "cookie-parser";
import customerRouter from "./customer/customerRouter";
import couponRouter from "./coupon/couponRouter";
import orderRouter from "./order/orderRouter";
import paymentRouter from "./payment/paymentRouter";
import contactRouter from "./contact/contactRouter";
import reviewRouter from "./review/reviewRouter";
import { WebhookRequest } from "./payment/paymentController";

const app = express();
app.disable("x-powered-by");

const ALLOWED_DOMAINS = [
  config.has("frontend.clientUI")
    ? config.get<string>("frontend.clientUI")
    : "http://localhost:3000",
  config.has("frontend.adminUI")
    ? config.get<string>("frontend.adminUI")
    : "http://localhost:5173",
].filter(Boolean);

app.use(
  cors({
    origin: ALLOWED_DOMAINS,
    credentials: true,
  }),
);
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
app.use("/contact", contactRouter);
app.use("/reviews", reviewRouter);

app.use(globalErrorHandler);

export default app;
