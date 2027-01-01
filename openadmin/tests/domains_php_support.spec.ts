import { test, expect } from '@playwright/test';

// what the dot says follows the dates, and our own images of old versions say who patches them
test('a PHP version on /domains says what support it has', async ({ page }) => {
  await page.goto('/domains');
  const cells = page.locator('#domains_table tbody tr [data-php-support]');
  test.skip(await cells.count() === 0, 'No domains with a PHP version on this server');
  for (const cell of (await cells.all()).slice(0, 20)) {
    const level = await cell.getAttribute('data-php-support');
    const title = (await cell.getAttribute('title')) ?? '';
    if (level === 'good') expect(title).not.toMatch(/^Gets only|no longer/);
    if (level === 'patched') expect(title).toContain('OpenPanel');
  }
});
