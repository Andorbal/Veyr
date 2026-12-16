import { expect, test } from '@playwright/test';
import { findProduct } from '../src/store.ts';

// A test that imports application code into the test process itself. Veyr's
// two recorders (Node and Playwright) then run side by side in one process.
test('the price list is readable without a browser', async ({ request }) => {
  expect(findProduct('tea')?.id).toBe('tea');
  const response = await request.get('/api/products');
  expect(response.ok()).toBe(true);
});
