import { test, expect } from '@playwright/test';

test('folder tree asks for folders only when it is on the screen', async ({ page }) => {
  let calls = 0;
  page.on('request', r => { if (r.url().includes('/json/folders/')) calls++; });
  const first = page.locator('#fmTreeRoot ul [data-toggle], #fmTreeRoot ul a').first();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/files');
  await page.waitForTimeout(1500);
  expect(calls).toBe(0);

  // the window gets wide enough for it
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(first).toBeVisible();
  expect(calls).toBe(1);

  await page.evaluate(() => localStorage.setItem('fm-tree', 'off'));
  calls = 0;
  await page.reload();
  await page.waitForTimeout(1500);
  expect(calls).toBe(0);

  await page.locator('#fmTreeToggle').evaluate((el: HTMLInputElement) => el.click());
  await expect(first).toBeVisible();
  expect(calls).toBe(1);
});
