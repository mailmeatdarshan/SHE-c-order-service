import { NextFunction, Response } from "express";
import { Request } from "express-jwt";
import createHttpError from "http-errors";
import mongoose from "mongoose";
import { Logger } from "winston";
import { CustomerService } from "./customerService";

export class CustomerController {
  constructor(
    private customerService: CustomerService,
    private logger: Logger,
  ) {}

  getCustomer = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    // todo: add these fields to jwt in auth service
    const { sub: userId, firstName, lastName, email } = req.auth;

    const existingCustomer = await this.customerService.getByUserId(userId);

    if (!existingCustomer) {
      if (!firstName || !lastName || !email) {
        return next(
          createHttpError(
            400,
            "Missing required customer profile fields in token",
          ),
        );
      }

      const newCustomer = await this.customerService.create({
        userId,
        firstName,
        lastName,
        email,
        addresses: [],
      });

      this.logger.info("Customer created", {
        customerId: newCustomer._id,
        userId,
      });

      return res.status(201).json({ success: true, customer: newCustomer });
    }

    this.logger.info("Customer fetched", {
      customerId: existingCustomer._id,
      userId,
    });

    return res.status(200).json({ success: true, customer: existingCustomer });
  };


  addAddress = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.sub) {
      return next(createHttpError(401, "Unauthorized"));
    }

    const { sub: userId } = req.auth;
    const customerId = req.params.id;

    if (!mongoose.isValidObjectId(customerId)) {
      return next(createHttpError(400, "Invalid customer ID"));
    }

    const rawAddress = req.body?.address;
    if (typeof rawAddress !== "string" || !rawAddress.trim()) {
      return next(createHttpError(400, "Address is required"));
    }

    const customer = await this.customerService.addAddress({
      customerId,
      userId,
      address: rawAddress.trim(),
      isDefault:
        typeof req.body?.isDefault === "boolean" ? req.body.isDefault : false,
    });

    if (!customer) {
      return next(createHttpError(404, "Customer not found"));
    }

    this.logger.info("Customer address added", {
      customerId: customer._id,
      userId,
    });

    return res.status(200).json({ success: true, customer });
  };
}
