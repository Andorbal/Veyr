import { getJson, postJson } from './api.js';

const products = document.getElementById('products');
const orders = document.getElementById('orders');
const message = document.getElementById('message');

function say(text, bad = false) {
  message.textContent = text;
  message.classList.toggle('bad', bad);
}

async function showOrders() {
  const list = await getJson('/api/orders');
  orders.replaceChildren(
    ...list.map((order) => {
      const item = document.createElement('li');
      item.textContent = `${order.quantity} × ${order.productId}: $${order.total}`;
      return item;
    })
  );
}

async function buy(product, quantity) {
  const result = await postJson('/api/orders', { productId: product.id, quantity });
  if (result.ok) {
    say(`Ordered ${quantity} × ${product.name}`);
  } else {
    say(result.body.error, true);
  }
  await Promise.all([showProducts(), showOrders()]);
}

async function showProducts() {
  const list = await getJson('/api/products');
  products.replaceChildren(
    ...list.map((product) => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${product.name}, $${product.price} (${product.stock} left)`;
      const quantity = document.createElement('input');
      quantity.type = 'number';
      quantity.value = '1';
      quantity.setAttribute('aria-label', `Quantity of ${product.name}`);
      const button = document.createElement('button');
      button.textContent = `Buy ${product.name}`;
      button.addEventListener('click', () => buy(product, Number(quantity.value)));
      item.append(label, quantity, button);
      return item;
    })
  );
}

// A page that is never quite still, as real ones are.
function tick() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString();
}
setInterval(tick, 250);

await showProducts();
await showOrders();
