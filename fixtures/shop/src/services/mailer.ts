/**
 * Sends the order confirmation. This shop "sends" an email by writing a file
 * into an outbox folder, which nothing in Veyr knows how to watch. The
 * project's own provider (examples/custom-provider/outbox-watcher.mjs, named
 * in veyr.config.json) reports each file as an effect.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Order } from '../store.ts';

const outbox = path.resolve(process.env.SHOP_OUTBOX ?? '.outbox');

export function sendConfirmation(order: Order): void {
  fs.mkdirSync(outbox, { recursive: true });
  const name = `${Date.now()}-order-${order.id}.txt`;
  const body = `${order.quantity} × ${order.productId}, total ${order.total} dollars.`;
  fs.writeFileSync(path.join(outbox, name), `Subject: Order ${order.id} confirmed\n\n${body}\n`);
}
