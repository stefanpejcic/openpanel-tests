import { test, expect, type Page } from '@playwright/test';
import { SERIAL_DOMAIN, ensureDomains } from '../../helpers';
import { openSiteTab } from '../../site-tabs';

// own subfolder, the domain itself belongs to the other serial specs
const FOLDER = 'dqwp';
const SITE = `${SERIAL_DOMAIN}/${FOLDER}`;

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, SERIAL_DOMAIN);
});

const state = async (page: Page) => (await page.request.get('/dashboard/quick.json')).json();
const running = (page: Page) => page.evaluate(async () => {
  const res = await fetch('/json/services', { headers: { 'X-CSRF-TOKEN': (window as any).csrf_token } });
  return ((await res.json()).container_stats || []).map((c: { Name: string }) => c.Name);
});

test('wordpress installs from the dashboard after the page is left', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  await page.goto('/dashboard?view=overview');
  await page.locator('#dq [data-dq="site"]').click();
  const panel = page.locator('[data-panel="site"]:visible');
  await panel.locator('[data-tile="wordpress"]').click();
  await expect(panel.locator('#dq-v')).toBeEnabled({ timeout: 30_000 });
  await panel.locator('#dq-s').fill(SITE);
  await panel.locator('button[type="submit"]:visible').click();
  await expect.poll(async () => (await state(page)).running.length, { timeout: 20_000 }).toBeGreaterThan(0);

  await page.goto('/domains');
  await expect.poll(async () => SITE in (await state(page)).sites, { timeout: 5 * 60_000, intervals: [3_000] }).toBe(true);
  await page.goto('/dashboard?view=overview');
  await expect(page.getByText(SITE).first()).toBeVisible();

  // the same address is refused the second time
  await page.locator('#dq [data-dq="site"]').click();
  await panel.locator('[data-tile="wordpress"]').click();
  await panel.locator('#dq-s').fill(SITE);
  await panel.locator('button[type="submit"]:visible').click();
  await expect(panel.getByRole('alert').filter({ visible: true })).toContainText('already installed');
});

test('remove the wordpress site', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  test.skip(!(SITE in (await state(page)).sites), 'nothing was installed');
  await page.goto(`/website?domain=${encodeURIComponent(SITE)}`);
  await openSiteTab(page, 'remove');
  await page.getByRole('button', { name: /Uninstall WordPress/ }).click();
  await page.getByRole('button', { name: /Confirm Uninstall/ }).click();
  await expect(page.getByText('WordPress uninstalled successfully!', { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(SITE in (await state(page)).sites).toBe(false);
});

test('a running service is back up after its version changes', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  await page.goto('/containers');
  const [, tag] = await (await page.request.get('/containers/image/change/redis?output=json')).json();
  const other = tag === '8.2-alpine' ? '8.0-alpine' : '8.2-alpine';
  const post = (url: string, form: Record<string, string> = {}) => page.evaluate(async ([u, f]) => {
    await fetch(u as string, { method: 'POST', headers: { 'X-CSRF-Token': (window as any).csrf_token }, body: new URLSearchParams(f as Record<string, string>) });
  }, [url, form] as const);
  const wasRunning = (await running(page)).includes('redis');
  try {
    if (!wasRunning) await post('/containers/start/redis');
    await expect.poll(() => running(page), { timeout: 90_000 }).toContain('redis');
    await post('/containers/image/change/redis', { new_tag: other });
    await expect.poll(() => running(page), { timeout: 60_000 }).toContain('redis');
    expect((await (await page.request.get('/containers/image/change/redis?output=json')).json())[1]).toBe(other);
  } finally {
    await post('/containers/image/change/redis', { new_tag: tag });
    if (!wasRunning) await post('/containers/stop/redis');
  }

  // a stopped service stays stopped
  if (!wasRunning) {
    await post('/containers/image/change/redis', { new_tag: other });
    expect(await running(page)).not.toContain('redis');
    await post('/containers/image/change/redis', { new_tag: tag });
  }
});

test('containers show their status without the stats call, Restart only for running ones', async ({ page }) => {
  test.setTimeout(2 * 60_000);
  await page.goto('/containers');
  const up = await running(page);
  const name = up.find((n: string) => /^(apache|nginx|openresty|openlitespeed|litespeed)$/.test(n))!;
  await page.route('**/json/services', r => r.abort());
  await page.goto('/containers');
  await expect(page.locator(`[id="status-${name}"]`)).toContainText('Enabled');
  await expect(page.locator('td[id^="status-"]', { hasText: 'Enabled' })).toHaveCount(up.length);
  await expect(page.locator('li[id^="restart-item-"]:not(.hidden)')).toHaveCount(up.length);
  await page.unroute('**/json/services');

  await page.goto('/containers');
  await page.locator(`[id="dropdownHoverButton-${name}"]`).click();
  const restart = page.locator(`[id="restart-item-${name}"] button`);
  await expect(restart).toBeVisible();
  await restart.evaluate((b: HTMLButtonElement) => b.click());
  await expect(page.locator('body')).toContainText(/restarted successfully/i, { timeout: 60_000 });
});
