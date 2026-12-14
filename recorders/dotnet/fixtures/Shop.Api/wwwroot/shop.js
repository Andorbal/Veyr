// A page for the fixture, so that a browser can drive the .NET shop.
const products = document.getElementById('products');
const message = document.getElementById('message');
let orders = 0;

function say(text) {
  message.textContent = text;
}

async function buy(product) {
  const reference = `W${Date.now()}-${++orders}`;
  const response = await fetch('/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reference, productId: product.id, quantity: 1 }),
  });
  const body = await response.json();
  say(response.ok ? `Ordered ${product.name}` : body.error);
  await showProducts();
}

async function showProducts() {
  const list = await (await fetch('/products')).json();
  products.replaceChildren(
    ...list.map((product) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.textContent = `Buy ${product.name}`;
      button.addEventListener('click', () => buy(product));
      item.append(`${product.name} (${product.stock} left) `, button);
      return item;
    })
  );
}

await showProducts();
