/**
 * The shop's "database": two tables held in memory. It reports each write to
 * Veyr with `effect()`, which is all a project needs to do to make something
 * unusual (here, a home-made store) show up in a recording.
 */
import { effect } from '@veyr/sdk';

export interface Product {
  id: string;
  name: string;
  price: number;
  stock: number;
}

export interface Order {
  id: number;
  productId: string;
  quantity: number;
  total: number;
}

const products = new Map<string, Product>([
  ['tea', { id: 'tea', name: 'Green tea', price: 4, stock: 5 }],
  ['mug', { id: 'mug', name: 'Stoneware mug', price: 12, stock: 1 }],
]);
const orders: Order[] = [];

export function listProducts(): Product[] {
  return [...products.values()];
}

export function findProduct(id: string): Product | undefined {
  return products.get(id);
}

export function saveStock(id: string, stock: number): void {
  const product = products.get(id);
  if (!product) return;
  effect('store-write', {
    title: `products.${id}.stock`,
    show: { as: 'diff', value: { before: product.stock, after: stock } },
  });
  product.stock = stock;
}

export function insertOrder(order: Omit<Order, 'id'>): Order {
  const saved = { id: orders.length + 1, ...order };
  orders.push(saved);
  effect('store-write', { title: `orders.${saved.id}`, show: { as: 'json', value: saved } });
  return saved;
}

export function listOrders(): Order[] {
  return [...orders];
}
