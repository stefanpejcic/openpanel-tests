import { test, expect, type Page } from '@playwright/test';
import { ensureDomains, withLock } from '../helpers';
import { panelFetch, trashItems, writeFile } from './lib/panel';

// "Run fewer PHP versions" on PHP > Domains: which domains it offers to move, and that nothing moves before the click

const DOMAIN = 'extras.tests.openpanel.org';
let OLD = '8.4';

test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

const version = async (page: Page) => {
  await page.goto('/php/domains');
  return (await page.locator('#php-domains-table tbody tr', { hasText: DOMAIN }).locator('td').nth(2).textContent())?.match(/\d+\.\d+/)?.[0] ?? '';
};
const setVersion = (page: Page, v: string) => withLock('domains', async () => {
  const r = await panelFetch(page, 'POST', '/php/domains/bulk', { action: 'version', value: v, items: [DOMAIN] });
  expect(r.json?.results?.[0]?.ok, r.text).toBe(true);
});
const suggestion = async (page: Page) => {
  const r = await panelFetch(page, 'GET', '/php/domains/merge');
  expect(r.status).toBe(200);
  return (r.json.suggestions as any[]).find(s => s.domains.includes(DOMAIN));
};
let first = '';

test.afterAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use as any);
  const page = await context.newPage();
  await page.goto('/php/domains');
  if (first) await setVersion(page, first);
  await trashItems(page, DOMAIN, [{ name: 'composer.json' }]).catch(() => {});
  await context.close();
});

test('a version only one domain uses is offered to be emptied, nothing moves by itself', async ({ page }) => {
  first = await version(page);
  const rows = page.locator('#php-domains-table tbody tr');
  const used = (await rows.locator('td:nth-child(3)').allInnerTexts()).map(t => t.match(/\d+\.\d+/)?.[0] ?? '').filter(Boolean);
  const num = (v: string) => v.split('.').reduce((a, b) => a * 100 + Number(b), 0);
  // a site on an older version is offered to move to ours, which then can't be emptied, so ours has to be the oldest one
  const lowest = Math.min(...used.map(num));
  if (lowest <= num(OLD)) {
    const installed = (await rows.filter({ hasText: DOMAIN }).locator('select option').allInnerTexts()).map(t => t.match(/\d+\.\d+/)?.[0] ?? '').filter(Boolean);
    OLD = installed.filter(v => num(v) < lowest).sort((a, b) => num(b) - num(a))[0] ?? '';
  }
  if (!OLD) first = '';
  test.skip(!OLD, 'no installed version is older than the ones in use');
  await setVersion(page, OLD);
  await expect.poll(async () => (await suggestion(page))?.from ?? '', { timeout: 120_000, intervals: [5000] }).toBe(OLD);
  const s = await suggestion(page);
  expect(parseFloat(s.to), 'never to an older version').toBeGreaterThan(parseFloat(OLD));
  expect(await version(page)).toBe(OLD);
  await expect(page.locator('#php-merge')).toContainText(DOMAIN);
});

test('a site that asks for the old version is left alone', async ({ page }) => {
  test.skip(first === OLD || !first, 'no suggestion to check');
  await writeFile(page, `${DOMAIN}/composer.json`, `{"require":{"php":"~${OLD}.0"}}`);
  expect(await suggestion(page)).toBeUndefined();
  await trashItems(page, DOMAIN, [{ name: 'composer.json' }]);
  expect((await suggestion(page))?.from).toBe(OLD);
});

test('hiding it lasts, and the move needs a second click', async ({ page }) => {
  test.skip(first === OLD || !first, 'no suggestion to check');
  await page.goto('/php/domains');
  const card = page.locator('#php-merge');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Dismiss' }).click();
  await expect(card).toBeHidden();
  await page.reload();
  await page.waitForResponse(r => r.url().endsWith('/php/domains/merge')).catch(() => {});
  await expect(card).toBeHidden();

  await page.evaluate(() => localStorage.removeItem('php_merge_dismissed'));
  await page.reload();
  const row = card.locator('div', { hasText: DOMAIN }).last().locator('xpath=ancestor-or-self::div[.//button][1]');
  await row.getByRole('button', { name: 'Move', exact: true }).click();
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await version(page)).toBe(OLD);
  await expect(card).toBeVisible();
  const to = (await suggestion(page)).to;
  await row.getByRole('button', { name: 'Move', exact: true }).click();
  await withLock('domains', async () => {
    const done = page.waitForResponse(r => r.url().includes('/php/domains/bulk'), { timeout: 120_000 });
    await row.getByRole('button', { name: 'Confirm', exact: true }).click();
    expect((await done).status()).toBe(200);
  });
  await expect.poll(() => version(page), { timeout: 60_000 }).toBe(to);
});
