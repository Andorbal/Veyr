// A step source written with the SDK: scenarios made of plain HTTP requests,
// one step per request. Run by `veyr record` (see veyr.config.json).
import { connect } from '@veyr/sdk';

const base = process.env.SHOP_URL ?? 'http://127.0.0.1:4310';
const veyr = connect({ provider: 'http-scenarios', kind: 'runner' });
await veyr.ready;

const request = async (method, path, body) => {
  const response = await fetch(base + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  veyr.send({
    type: 'exchange',
    method,
    url: path,
    status: response.status,
    requestBody: body,
    responseBody: result,
    t: veyr.now(),
  });
  return { status: response.status, body: result };
};
const expectStatus = (result, status) => {
  if (result.status !== status) throw new Error(`expected ${status}, got ${result.status}`);
};

await veyr.scenario('A customer orders tea', async () => {
  await veyr.step('GET /api/products', () => request('GET', '/api/products'));
  await veyr.step('POST /api/orders (2 tea)', async () =>
    expectStatus(await request('POST', '/api/orders', { productId: 'tea', quantity: 2 }), 201)
  );
  await veyr.step('GET /api/orders', () => request('GET', '/api/orders'));
});

await veyr.scenario('Ordering more than the shelf holds is refused', async () => {
  await veyr.step('POST /api/orders (3 mugs)', async () =>
    expectStatus(await request('POST', '/api/orders', { productId: 'mug', quantity: 3 }), 409)
  );
});

await veyr.close();
