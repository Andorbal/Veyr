import { expect, test } from '@playwright/test';

// No test.step here: every action becomes a step of its own.
test('a customer buys tea', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Quantity of Green tea').fill('2');
  await page.getByRole('button', { name: 'Buy Green tea' }).click();
  await expect(page.getByRole('status')).toHaveText('Ordered 2 × Green tea');
  await expect(page.getByRole('list', { name: 'Orders' })).toContainText('2 × tea: $8');
});

// Steps the test names itself.
test('the last mug cannot be bought twice', async ({ page }) => {
  await test.step('Given the shop is open', async () => {
    await page.goto('/');
  });
  await test.step('When the customer asks for 3 mugs', async () => {
    await page.getByLabel('Quantity of Stoneware mug').fill('3');
    await page.getByRole('button', { name: 'Buy Stoneware mug' }).click();
  });
  await test.step('Then the shop says how many are left', async () => {
    await expect(page.getByRole('status')).toHaveText('Only 1 of Stoneware mug left');
  });
});

// No browser at all: the test talks to the API itself.
test('the API refuses a quantity of zero', async ({ request }) => {
  const response = await request.post('/api/orders', { data: { productId: 'tea', quantity: 0 } });
  expect(response.status()).toBe(400);
});
