import { expect, test } from '@playwright/test';
import { basketTotal } from '../src/basket';

test('a basket adds up its lines', async () => {
  await test.step('two teas and a mug', async () => {
    expect(
      basketTotal([
        { priceCents: 400, quantity: 2 },
        { priceCents: 1200, quantity: 1 },
      ])
    ).toBe(2000);
  });
});
