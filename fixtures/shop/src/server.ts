import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { OutOfStock } from './services/inventory.ts';
import { orderHistory, placeOrder, type OrderRequest } from './services/orders.ts';
import { listProducts } from './store.ts';

const web = path.join(import.meta.dirname, '..', 'web');
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const send = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const readJson = async (req: http.IncomingMessage): Promise<unknown> => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
};

async function api(req: http.IncomingMessage, res: http.ServerResponse, route: string): Promise<void> {
  if (req.method === 'GET' && route === '/api/products') return send(res, 200, listProducts());
  if (req.method === 'GET' && route === '/api/orders') return send(res, 200, orderHistory());
  if (req.method === 'POST' && route === '/api/orders') {
    try {
      const order = await placeOrder((await readJson(req)) as OrderRequest);
      return send(res, 201, order);
    } catch (error) {
      if (error instanceof OutOfStock) return send(res, 409, { error: error.message });
      if (error instanceof RangeError) return send(res, 400, { error: error.message });
      throw error;
    }
  }
  send(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  const route = (req.url ?? '/').split('?')[0] ?? '/';
  if (route.startsWith('/api/')) {
    api(req, res, route).catch((error: unknown) => send(res, 500, { error: String(error) }));
    return;
  }
  const file = path.join(web, route === '/' ? 'index.html' : route);
  if (!file.startsWith(web) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT ?? 4310);
server.listen(port, '127.0.0.1', () => console.log(`shop listening on http://127.0.0.1:${port}`));
