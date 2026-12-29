import { test, expect } from '@playwright/test';

// "Drop Swap" isn't clicked, swapoff on a busy server can run it out of memory

test('swap page loads with current usage, devices table, and controls', async ({ page }) => {
  await page.goto('/server/swap');
  await expect(page).toHaveURL(/server\/swap/);

  await expect(page.getByRole('heading', { name: 'Swap', level: 1, exact: true })).toBeVisible();
  // a square is 1%, so the colored ones match the number above them
  const map = page.locator('#swap-map');
  const ram = Number((await map.locator('.sw-h span').first().innerText()).match(/(\d+)%$/)![1]);
  expect(ram).toBeGreaterThan(0);
  await expect(map.locator('.sw-g').first().locator('i')).toHaveCount(100);
  await expect(map.locator('.sw-g').first().locator('i:not([class=""])')).toHaveCount(ram);
  await expect(map.locator('.sw-say b')).toBeVisible();

  const rows = page.locator('tbody tr');
  const count = await rows.count();
  if (count === 1 && (await rows.first().locator('td[colspan]').count()) > 0) {
    await expect(page.getByText('No swap devices are currently active.')).toBeVisible();
    console.log('swap page loaded, no active swap devices');
  } else {
    await expect(page.locator('thead').getByText('Priority', { exact: true })).toBeVisible();
    console.log(`swap page loaded with ${count} active swap device(s)`);
  }

  const sizeInput = page.locator('#swap_size_gb');
  await expect(sizeInput).toBeVisible();
  await expect(sizeInput).toHaveAttribute('min', '0.125');
  const prefilled = await sizeInput.inputValue();
  expect(parseFloat(prefilled)).toBeGreaterThan(0);

  await expect(page.getByRole('button', { name: 'Apply' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Drop Swap' })).toBeVisible();

  console.log('swap page loaded with allocation and drop controls');
});

test('a size under 128 MB is refused before anything runs', async ({ page }) => {
  await page.goto('/server/swap');
  await page.locator('#swap_size_gb').fill('0.05');
  let posted = false;
  page.on('request', r => { if (r.url().includes('/server/swap/action/')) posted = true; });
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Enter a swap size of at least 0.125 GB.')).toBeVisible();
  expect(posted).toBeFalsy();
});

test('applying the current size changes nothing', async ({ page }) => {
  await page.goto('/server/swap');
  const input = page.locator('#swap_size_gb');
  const managed = Number(await input.getAttribute('data-managed-mb'));
  test.skip(!managed, 'no managed swap file');

  // the field starts at the current size, applying it again is refused before anything is posted
  const size = await input.inputValue();
  test.skip(Math.round(parseFloat(size) * 1024) !== managed, 'the field shows total swap, not just the managed file');
  let posted = false;
  page.on('request', r => { if (r.url().includes('/server/swap/action/')) posted = true; });
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText(`Swap is already ${size} GB.`)).toBeVisible();
  await expect(page.locator('[role="alertdialog"], [role="dialog"]').filter({ hasText: 'Turns the swap file off' })).toHaveCount(0);
  expect(posted).toBeFalsy();
});
