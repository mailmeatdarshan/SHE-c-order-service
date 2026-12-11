import customerModel from "./customerModel";
import { AddAddressData, CreateCustomerData } from "./customerTypes";

export class CustomerService {
  async getByUserId(userId: string) {
    return await customerModel.findOne({ userId });
  }

  async getById(customerId: string) {
    return await customerModel.findById(customerId);
  }

  async create(customerData: CreateCustomerData) {
    return await customerModel.create(customerData);
  }

  async addAddress({
    customerId,
    userId,
    address,
    isDefault = false,
  }: AddAddressData) {
    return await customerModel.findOneAndUpdate(
      { _id: customerId, userId },
      {
        $push: {
          addresses: {
            text: address,
            isDefault,
          },
        },
      },
      { new: true, runValidators: true },
    );
  }
}

