import { PaymentGW } from "../../payment/paymentTypes";
import { RazorpayGW } from "../../payment/razorpay";

let paymentGateway: PaymentGW | null = null;

/** Return a shared singleton payment gateway instance for order-service. */
export const createPaymentGateway = (): PaymentGW => {
  if (!paymentGateway) {
    paymentGateway = new RazorpayGW();
  }
  return paymentGateway;
};
