import { insertOrder, listOrders, type Order } from '../store.ts';
import { reserve } from './inventory.ts';
import { sendConfirmation } from './mailer.ts';

export interface OrderRequest {
  productId: string;
  quantity: number;
}

const bulkDiscount = (total: number, quantity: number): number => {
  if (quantity >= 10) {
    return Math.round(total * 0.9);
  }
  return total;
};

export async function placeOrder(request: OrderRequest): Promise<Order> {
  if (!Number.isInteger(request.quantity) || request.quantity < 1) {
    throw new RangeError('Quantity must be a whole number, 1 or more');
  }
  const price = await reserve(request.productId, request.quantity);
  const total = bulkDiscount(price, request.quantity);
  const order = insertOrder({ productId: request.productId, quantity: request.quantity, total });
  sendConfirmation(order);
  return order;
}

export function orderHistory(): Order[] {
  return listOrders();
}
