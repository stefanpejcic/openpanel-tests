import { test, expect, type Page } from '@playwright/test';
import { withProjectPage } from '../../helpers';

// the layout follows the language of the user: Arabic mirrors the panel, code and paths stay left to right

const choose = async (page: Page, locale: string) => {
  await page.goto('/account/language');
  await page.locator(`button[type="submit"][name="locale"][value="${locale}"]`).click();
  await page.waitForLoadState('load');
};
const dir = (page: Page) => page.locator('html').getAttribute('dir');

test.describe.configure({ mode: 'serial', timeout: 60_000 });
test.afterAll(async ({ browser }, testInfo) => withProjectPage(browser, testInfo, page => choose(page, 'en')));

test('English is left to right', async ({ page }) => {
  await choose(page, 'en');
  await page.goto('/dashboard');
  expect(await dir(page)).toBe('ltr');
});

test('Arabic mirrors the pages, not the code on them', async ({ page }) => {
  await page.goto('/account/language');
  const arabic = page.locator('button[type="submit"][name="locale"][value^="ar"]');
  test.skip(await arabic.count() === 0, 'Arabic is not installed on this server (opencli locale ar-sa)');
  await choose(page, (await arabic.first().getAttribute('value'))!);
  for (const url of ['/dashboard', '/domains', '/files', '/emails', '/cronjobs/new']) {
    await page.goto(url);
    expect(await dir(page), url).toBe('rtl');
    expect(await page.locator('html').getAttribute('lang'), url).toMatch(/^ar/);
    // no page gets wider than the window, the usual fault of a mirrored one
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), url).toBeLessThanOrEqual(1);
  }
  await page.goto('/dashboard');
  const menu = await page.locator('aside:visible, nav:visible').first().boundingBox();
  const width = page.viewportSize()!.width;
  expect(menu!.x + menu!.width / 2, 'the menu is on the right').toBeGreaterThan(width / 2);
  await page.goto('/cronjobs/new');
  await expect(page.locator('#command')).toHaveCSS('direction', 'ltr');
});
