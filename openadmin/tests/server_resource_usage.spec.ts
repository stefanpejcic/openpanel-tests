import { test, expect } from '@playwright/test';

test('resource usage page shows drop-cache and clear-swap controls', async ({ page }) => {
  await page.goto('/server/resource-usage');
  await expect(page).toHaveURL(/server\/resource-usage/);

  // every section shows at once now, no tab to pick first
  await expect(page.locator('#human-readable-info')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#swap-human-readable-info')).toBeVisible();
  await expect(page.locator('#clear-cache')).toBeVisible();
  await expect(page.locator('#clear-swap')).toBeVisible();

  // clear-swap isn't clicked, cycling swap on a busy server can run it out of memory
  console.log('resource usage page loaded with drop-cache/clear-swap controls present');
});

test('drop cache frees the page cache', async ({ page }) => {
  await page.goto('/server/resource-usage');
  const dropped = page.waitForResponse(r => r.url().endsWith('/server/memory_usage/drop'));
  await page.locator('#clear-cache').click();
  const res = await dropped;
  expect(res.ok()).toBeTruthy();
  expect((await res.json()).message).toBe('Cache dropped successfully.');
  await expect(page.getByText('Cache dropped successfully.')).toBeVisible();
});

test('resource usage history page loads with default line view', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  await expect(page).toHaveURL(/server\/resource-usage\/history/);

  await expect(page.getByRole('heading', { name: 'Resource Usage History' })).toBeVisible();

  await expect(page.locator('#chart-cpu')).toBeVisible();
  await expect(page.locator('#chart-mem')).toBeVisible();
  await expect(page.locator('#chart-disk')).toBeVisible();
  await expect(page.locator('#chart-conn')).toBeVisible();
});

test('time range selector changes period via query param', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  const select = page.locator('select').first();
  await select.selectOption('60');
  await expect(page).toHaveURL(/minutes=60/);
  await expect(page.locator('text=Last 1 hour').first()).toBeVisible();

  console.log('time range selector navigated to 1 hour period');
});

test('view toggle switches between line and grid views', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  await page.locator('a[title="Grid / table"]').click();
  await expect(page).toHaveURL(/view=grid/);
  await expect(page.locator('#view-line')).toBeHidden();

  await page.locator('a[title="Lines"]').click();
  await expect(page).toHaveURL(/view=line/);
  await expect(page.locator('#view-line')).toBeVisible();

  console.log('view toggle switched grid <-> line');
});

test('live charts continue from the history', async ({ page }) => {
  await page.goto('/server/resource-usage');
  await expect(page.getByRole('link', { name: 'View history' })).toHaveAttribute('href', '/server/resource-usage/history');
  const saved = await page.evaluate(() => (window as any).recentUsage.length);
  const points = () => page.evaluate(() => (window as any).Chart.getChart('chart-cpu').data.labels.length);
  await expect.poll(points).toBeGreaterThan(Math.min(saved, 59));
  await expect(page.locator('[data-tile="cpu"] [data-usage-value]')).toHaveText(/^\d+%$/);
});

test('dragging over a history chart zooms all of them', async ({ page }) => {
  await page.goto('/server/resource-usage/history');
  const first = () => page.evaluate(() => ['chart-cpu', 'chart-load'].map(id => (window as any).Chart.getChart(id).data.labels[0]));
  await expect(page.locator('#usage-tiles')).toBeVisible();
  const before = await first();
  await page.locator('#chart-mem').hover();
  await expect(page.locator('#chart-tooltip')).toContainText(/RAM\d+%Swap\d+%/);
  // the hover scrolled down to that chart
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await page.locator('#chart-cpu').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#usage-zoom')).toBeVisible();
  const zoomed = await first();
  expect(zoomed[0]).not.toBe(before[0]);
  expect(zoomed[1]).toBe(zoomed[0]);
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(page.locator('#usage-zoom')).toBeHidden();
  expect(await first()).toEqual(before);
});

test('history charts have three styles, remembered in the browser', async ({ page }) => {
  await page.goto('/server/resource-usage/history');
  const types = () => page.evaluate(() => Object.values((window as any).Chart.instances).map((c: any) => c.config.type + (c.data.datasets[0].fill ? '+fill' : '')));
  await expect.poll(async () => (await types()).length).toBe(6);
  await page.getByRole('button', { name: 'Bars' }).click();
  expect(new Set(await types())).toEqual(new Set(['bar']));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Bars' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => [...new Set(await types())]).toEqual(['bar']);
  await page.getByRole('button', { name: 'Lines' }).click();
  expect(new Set(await types())).toEqual(new Set(['line']));
  await page.getByRole('button', { name: 'Area' }).click();
  expect(await types()).toContain('line+fill');
});
