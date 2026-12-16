import { findProduct, saveStock } from '../store.ts';

export class OutOfStock extends Error {
  constructor(name: string, left: number) {
    super(`Only ${left} of ${name} left`);
  }
}

/** Take `quantity` of a product off the shelf, or refuse. */
export async function reserve(productId: string, quantity: number): Promise<number> {
  const product = findProduct(productId);
  if (!product) throw new Error(`No product ${productId}`);
  // A real shop would wait on a database here.
  await new Promise((resolve) => setTimeout(resolve, 5));
  if (product.stock < quantity) {
    throw new OutOfStock(product.name, product.stock);
  }
  saveStock(productId, product.stock - quantity);
  return product.price * quantity;
}
