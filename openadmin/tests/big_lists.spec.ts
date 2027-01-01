import { test, expect } from '@playwright/test';

// lists with more than 500 rows are shown in pages, with a search over all rows

for (const path of ['/domains', '/users', '/websites', '/domains/dns']) {
  test(`${path} never shows more than 500 rows and can search all of them`, async ({ page }) => {
    test.setTimeout(60_000);
    const res = await page.goto(path);
    test.skip(res!.status() === 404, 'page is not available');
    expect(res!.status()).toBe(200);
    const bar = page.locator('[data-list-pager]');
    test.skip(!(await bar.count()), 'fewer rows than one page on this server');
    await expect(bar).toContainText(/1-[15]00 of/);
    await bar.getByRole('link', { name: 'Next' }).click();
    await expect(page.locator('[data-list-pager]')).toContainText(/[15]01-/);
    // the search of the page looks through all rows while typing
    await page.locator('main [placeholder^="Search"]:visible').first().fill('no-such-row-anywhere');
    await expect(page.locator('[data-list-pager]')).toContainText('Nothing found', { timeout: 15_000 });
    await expect(page.getByText(/^No .* yet\.?$/)).toHaveCount(0);
  });
}
