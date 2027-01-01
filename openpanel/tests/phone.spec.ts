import { test, expect } from '@playwright/test';
import { ensureDomains } from '../helpers';

// the main pages on a phone and a tablet: nothing wider than the screen, and the menu can be opened

const DOMAIN = 'shared.tests.openpanel.org';
const PAGES = ['/dashboard', '/domains', '/domains/new', '/domains/redirect', `/domains/edit-dns-zone/${DOMAIN}`, '/domains/ssl', '/sites', '/files', '/emails', '/emails/new', '/emails/deliverability', '/emails/track', '/mysql', '/mysql/wizard',
  '/mysql/root-password', '/php/domains', '/php/default', '/cronjobs', '/cronjobs/new', '/containers', '/backups', '/ftp', '/git', '/account', '/server/waf', '/server/bot-control', '/disk-usage/', '/inodes-explorer/'];

test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

for (const [name, width, height] of [['phone', 375, 700], ['tablet', 768, 1024]] as const) {
  test.describe(name, () => {
    test.use({ viewport: { width, height } });

    test('no page is wider than the screen', async ({ page }) => {
      test.setTimeout(4 * 60_000);
      const wide: string[] = [];
      for (const url of PAGES) {
        await page.goto(url, { waitUntil: 'load' });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 1) wide.push(`${url} is ${over}px too wide`);
      }
      expect(wide).toEqual([]);
    });
  });
}

test.describe('menu', () => {
  test.use({ viewport: { width: 375, height: 700 } });
  test('the menu opens, leads to a page and closes again', async ({ page }) => {
    await page.goto('/dashboard');
    const menu = page.locator('#sidebar');
    await expect(menu).not.toBeInViewport();
    // Graphite has it in the bar at the bottom, the built-in theme at the top
    await page.getByRole('button', { name: /^(menu|toggle sidebar|open sidebar|open menu)$/i }).locator('visible=true').last().click();
    await expect(menu).toBeInViewport();
    await menu.getByText('Domains', { exact: true }).locator('visible=true').first().click();
    const link = menu.locator('a[href="/domains"]').locator('visible=true').first();
    if (!page.url().endsWith('/domains') && await link.count()) await link.click();
    await expect(page).toHaveURL(/\/domains$/);
    await expect(menu).not.toBeInViewport();
  });
});
