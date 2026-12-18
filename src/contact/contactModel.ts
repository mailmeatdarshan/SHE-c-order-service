import mongoose, { Document, Schema } from "mongoose";

export interface ContactInquiryDocument extends Document {
  fullName: string;
  email: string;
  subject: string;
  message: string;
  isUrgent: boolean;
  sourceIp?: string;
  createdAt: Date;
  updatedAt: Date;
}

const contactInquirySchema = new Schema<ContactInquiryDocument>(
  {
    fullName: { type: String, trim: true, default: "" },
    email: { type: String, required: true, trim: true },
    subject: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    isUrgent: { type: Boolean, default: false },
    sourceIp: { type: String },
  },
  { timestamps: true },
);

export const ContactInquiryModel = mongoose.model<ContactInquiryDocument>(
  "ContactInquiry",
  contactInquirySchema,
);
