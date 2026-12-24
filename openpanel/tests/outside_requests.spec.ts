import { test, expect } from '@playwright/test';

// scripts, styles and fonts come with the panel, a page may not load them from a CDN

const PAGES = ['/dashboard', '/files', '/domains', '/domains/ssl', '/websites', '/auto-installer', '/containers/image', '/account', '/emails'];

test('pages load no scripts, styles or fonts from other servers', async ({ page }) => {
  test.setTimeout(180_000);
  const own = new URL(test.info().project.use.baseURL!).hostname;
  const outside: string[] = [];
  page.on('request', r => {
    if (!/^https?:/.test(r.url()) || new URL(r.url()).hostname === own) return;
    if (['script', 'stylesheet', 'font'].includes(r.resourceType())) outside.push(`${new URL(page.url()).pathname}: ${r.url()}`);
  });
  for (const path of PAGES) {
    await page.goto(path);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  }
  expect(outside).toEqual([]);
});
