import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

test('the menu opens over the page and closes with a tap beside it or Esc', async ({ page }) => {
  await page.goto('/files');
  const main = page.locator('main').first();
  const root = page.locator('html');
  const before = await main.boundingBox();

  await page.locator('#sidebar_toggle_button').click();
  await expect(page.locator('#sidebar')).toBeVisible();
  // the margin used to be animated
  await page.waitForTimeout(400);
  const open = await main.boundingBox();
  expect(open!.x).toBe(before!.x);
  expect(open!.width).toBe(before!.width);

  await page.mouse.click(350, 400);
  await expect(root).not.toHaveClass(/sidebar-open/);
  await expect(page).toHaveURL(/\/files/);

  await page.locator('#sidebar_toggle_button').click();
  await expect(root).toHaveClass(/sidebar-open/);
  await page.keyboard.press('Escape');
  await expect(root).not.toHaveClass(/sidebar-open/);
});

test('the file manager toolbar has a background', async ({ page }) => {
  await page.goto('/files');
  const bar = page.locator('#mainButtons');
  test.skip(!(await bar.count()) || !(await bar.isVisible()), 'the folder is empty or shows another view');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await bar.evaluate(e => getComputedStyle(e).backgroundColor)).not.toMatch(/transparent|, 0\)$/);
  }
});

test('icons of the bottom bar keep their own drawing', async ({ page }) => {
  await page.goto('/files');
  const icons = page.locator('#op-dock svg[fill="none"]');
  test.skip(!(await icons.count()), 'no bottom bar or only icons from the font');
  for (const icon of await icons.all()) {
    expect(await icon.evaluate(e => [getComputedStyle(e).fill, getComputedStyle(e).stroke !== 'none'])).toEqual(['none', true]);
  }
});
