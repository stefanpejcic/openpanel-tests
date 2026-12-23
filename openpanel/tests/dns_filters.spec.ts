import { test, expect } from '@playwright/test';
import { SUITE_DOMAINS, ensureDomains } from '../helpers';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, SUITE_DOMAINS[0]);
});

// on a server whose first domain was added after the file agent started, every domain was listed with "No zone file"
test('dns zone editor lists the zone of every suite domain', async ({ page }) => {
  const res = await page.request.get('/domains/edit-dns-zone?output=json');
  expect(res.status()).toBe(200);
  const rows: { domain_url: string; zone_file_exists: boolean }[] = await res.json();
  const suite = rows.filter(r => SUITE_DOMAINS.includes(r.domain_url));
  expect(suite.map(r => r.domain_url)).toContain(SUITE_DOMAINS[0]);
  expect(suite.filter(r => !r.zone_file_exists).map(r => r.domain_url), 'domains without a zone').toEqual([]);

  await page.goto('/domains/edit-dns-zone');
  const row = page.locator('tbody tr').filter({ hasText: SUITE_DOMAINS[0] }).first();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText(/no zone file|uses the main domain/i);

  await page.goto(`/domains/edit-dns-zone/${SUITE_DOMAINS[0]}`);
  await expect(page).toHaveURL(new RegExp(`edit-dns-zone/${SUITE_DOMAINS[0]}`));
  await expect(page.locator('#filemanager_table tr.domain_row').first()).toBeVisible();
  console.log(`zones listed for ${suite.length} domains`);
});

// read only, so it runs with the parallel tests on a domain the setup always adds
test('filter dns records by type', async ({ page }) => {
  await page.goto(`/domains/edit-dns-zone/${SUITE_DOMAINS[0]}`);
  const rows = page.locator('#filemanager_table tr.domain_row');
  const total = await rows.count();
  expect(total).toBeGreaterThan(0);

  const all = page.locator('#dnsTypeFilters button[data-type-filter=""]');
  await expect(all).toContainText(String(total));

  // every zone has A records, and at least one other type to hide
  const a = page.locator('#dnsTypeFilters button[data-type-filter="A"]');
  const aRows = rows.and(page.locator('[data-type="A"]'));
  const aCount = await aRows.count();
  expect(aCount).toBeGreaterThan(0);
  expect(aCount).toBeLessThan(total);
  await expect(a).toContainText(String(aCount));
  await a.click();
  await expect(rows.and(page.locator(':visible'))).toHaveCount(aCount);
  await expect(rows.and(page.locator(':not([data-type="A"])')).first()).toBeHidden();

  // the search still works inside the picked type
  await page.locator('input[x-model="searchQuery"]').fill('zzz-no-such-record');
  await expect(rows.and(page.locator(':visible'))).toHaveCount(0);
  await page.locator('input[x-model="searchQuery"]').fill('');

  await all.click();
  await expect(rows.and(page.locator(':visible'))).toHaveCount(total);
  console.log('dns type filters are working');
});
