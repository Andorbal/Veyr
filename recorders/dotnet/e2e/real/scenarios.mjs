// The .NET shop recorded by the real collector, through `veyr record`:
//   cd recorders/dotnet/e2e/real && node ../../../../packages/veyr/dist/cli.js record
// Run ../run.sh first: it builds and weaves the app into ../../out/woven.
import { connect } from '../../../../packages/sdk/dist/index.js';

const base = process.env.SHOP_URL ?? 'http://127.0.0.1:4320';
const veyr = connect({ provider: 'http-scenarios', kind: 'runner' });
await veyr.ready;

const request = async (method, path, body) => {
  const response = await fetch(base + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let result = text;
  try {
    result = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  veyr.send({ type: 'exchange', method, url: path, status: response.status, requestBody: body, responseBody: result, t: veyr.now() });
  return response.status;
};

await veyr.scenario('A customer orders two of the first product', async () => {
  await veyr.step('GET /products', () => request('GET', '/products'));
  await veyr.step('POST /orders (2 of product 1)', () =>
    request('POST', '/orders', { reference: 'A', productId: 1, quantity: 2 })
  );
  await veyr.step('GET /orders/A', () => request('GET', '/orders/A'));
});

await veyr.scenario('An order for something out of stock is refused', async () => {
  await veyr.step('POST /orders (1 of product 3)', () =>
    request('POST', '/orders', { reference: 'D', productId: 3, quantity: 1 })
  );
});

await veyr.close();
