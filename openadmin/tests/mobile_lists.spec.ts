import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

for (const path of ['/users', '/domains', '/plans', '/administrators', '/server/cluster']) {
  test(`the last column doesn't cover the list on ${path}`, async ({ page }) => {
    await page.goto(path);
    const table = page.locator('[data-ms-view=table]');
    if (path === '/server/cluster' && await table.count()) await table.click();
    await page.waitForTimeout(500);
    const covered = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll<HTMLElement>('main table tr > :last-child:not([colspan])')]
      .filter(c => c.offsetWidth && getComputedStyle(c).position === 'sticky')
      .map(c => c.offsetWidth / innerWidth)));
    expect(covered).toBeLessThanOrEqual(0.25);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}
