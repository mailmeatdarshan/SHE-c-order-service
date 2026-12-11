export interface PaymentOptions {
  currency?: "inr" | "INR";
  amount: number;
  orderId: string;
  idempotencyKey?: string;
}

export type GatewayPaymentStatus = "no_payment_required" | "paid" | "unpaid";

export interface PaymentSession {
  id: string;
  keyId?: string;
  amount?: number;
  currency?: string;
  paymentUrl?: string | null;
  paymentStatus: GatewayPaymentStatus;
}

export interface CustomMetadata {
  orderId: string;
}

export interface VerifiedSession {
  id: string;
  metadata: CustomMetadata;
  paymentStatus: GatewayPaymentStatus;
  amount?: number;
  currency?: string;
}

export interface VerifyPaymentInput {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  expectedAmountInInr: number;
}

export interface VerifyCapturedPaymentInput {
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  expectedAmountInInr: number;
}

export interface VerifiedPaymentResult {
  verified: boolean;
  paymentId: string;
  status: string;
}

export interface PaymentGW {
  createSession: (options: PaymentOptions) => Promise<PaymentSession>;
  getSession: (id: string) => Promise<VerifiedSession | null>;
  verifyPayment?: (input: VerifyPaymentInput) => Promise<VerifiedPaymentResult>;
  verifyWebhookSignature?: (
    rawBody: Buffer | string,
    signature: string,
  ) => boolean;
  verifyCapturedWebhookPayment?: (
    input: VerifyCapturedPaymentInput,
  ) => Promise<VerifiedPaymentResult>;
}
