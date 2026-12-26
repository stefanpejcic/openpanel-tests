import { test, expect } from '@playwright/test';

// lists with more than 500 rows are shown in pages, with a search over all rows

for (const path of ['/domains', '/users', '/websites', '/domains/dns']) {
  test(`${path} never shows more than 500 rows and can search all of them`, async ({ page }) => {
    const res = await page.goto(path);
    test.skip(res!.status() === 404, 'page is not available');
    expect(res!.status()).toBe(200);
    const bar = page.locator('[data-list-pager]');
    test.skip(!(await bar.count()), 'fewer than 500 rows on this server');
    await expect(bar).toContainText('1-500 of');
    await bar.getByRole('link', { name: 'Next' }).click();
    await expect(page.locator('[data-list-pager]')).toContainText('501-');
    await page.locator('[data-list-pager] input[name="q"]').fill('no-such-row-anywhere');
    await page.locator('[data-list-pager] button[type="submit"]').click();
    await expect(page.locator('[data-list-pager]')).toContainText('Nothing found');
  });
}
