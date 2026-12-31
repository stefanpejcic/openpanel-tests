import { test, expect } from '@playwright/test';

// the notice about domains on an old PHP version can be closed, it comes back for another domain or after 30 days

test('the old PHP notice stays closed until something changes', async ({ page }) => {
  await page.goto('/php/wizard');
  const root = page.locator('[x-data^="phpWizard"], [x-data*="phpWizard"]').first();
  test.skip(await root.count() === 0, 'No PHP versions on this account');
  // any domain list will do, the server decides which versions are old
  const setDomains = (names: string[]) => root.evaluate((el, list) => {
    (window as any).Alpine.$data(el).domains = list.map(d => ({ d, v: '7.4', level: 'unsupported' }));
  }, names);
  const notice = page.getByRole('status').filter({ hasText: 'security fixes' });

  await setDomains(['old-pw.example.com']);
  test.skip(await notice.count() === 0, 'LiteSpeed has no notice');
  await expect(notice).toContainText('old-pw.example.com (7.4)');
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);

  await page.reload();
  await setDomains(['old-pw.example.com']);
  await expect(notice).toHaveCount(0);
  await setDomains(['old-pw.example.com', 'second-pw.example.com']);
  await expect(notice).toBeVisible();

  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem('php_outdated_dismissed')!);
    localStorage.setItem('php_outdated_dismissed', JSON.stringify({ ...d, at: Date.now() - 31 * 24 * 60 * 60 * 1000 }));
  });
  await page.reload();
  await setDomains(['old-pw.example.com']);
  await expect(notice).toBeVisible();
});
