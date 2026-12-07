import customerModel from "./customerModel";
import { CreateCustomerData } from "./customerTypes";

export class CustomerService {
  async getByUserId(userId: string) {
    return await customerModel.findOne({ userId });
  }
  async create(customerData: CreateCustomerData) {
    return await customerModel.create(customerData);
  }
}
