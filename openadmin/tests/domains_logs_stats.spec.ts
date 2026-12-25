import { test, expect } from '@playwright/test';

test('domain logs selector page loads when no domain chosen', async ({ page }) => {
  const response = await page.goto('/domains/log');
  await expect(page).toHaveURL(/domains\/log/);
  expect(response?.status()).toBeLessThan(400);

  console.log('domain logs selector page loaded without error');
});

test('domain access logs opens with details and raw view for a real domain', async ({ page }) => {
  await page.goto('/domains');
  // the row links are built in the browser, the row itself has the domain and its owner
  const row = page.locator('tr[data-domain][data-owner]').first();
  const count = await row.count();
  test.skip(count === 0, 'No domains available to inspect logs for');

  const href = `/domains/vhost/${await row.getAttribute('data-owner')}/${await row.getAttribute('data-domain')}`;
  const parts = href!.split('/').filter(Boolean); // ['domains', 'vhost', username, domain]
  const username = parts[2];
  const domain = parts[3];

  await page.goto(`/domains/log/${domain}`);

  // when no log file exists yet, the route redirects back to the selector
  // page (/domains/log) with a flash instead of staying on the domain URL
  if (page.url().includes(`/domains/log/${domain}`)) {
    const rows = page.locator('tr.al-row');

    if (await rows.count()) {
      await rows.first().click();
      await expect(page.locator('tr.al-detail')).toBeVisible();
      await page.getByRole('button', { name: 'Raw', exact: true }).click();
      await expect(page.locator('pre[aria-label="Raw log lines"]')).toContainText('"request"');
      await expect(page).toHaveURL(/view=raw/);
      console.log(`domain access log loaded for ${domain}`);
    } else {
      await expect(page.getByText('No requests since the log was last rotated.')).toBeVisible();
      console.log(`access log of ${domain} is empty (expected on environments without traffic yet)`);
    }
  } else {
    await expect(page).toHaveURL(/domains\/log\/?$/);
    await expect(page.getByText(/Log file not found/)).toBeVisible();
    console.log(`no access log file found for ${domain}, redirected with flash`);
  }
});

test('domain goaccess stats page loads or shows not-yet-generated message', async ({ page }) => {
  await page.goto('/domains');
  // the row links are built in the browser, the row itself has the domain and its owner
  const row = page.locator('tr[data-domain][data-owner]').first();
  const count = await row.count();
  test.skip(count === 0, 'No domains available to inspect stats for');

  const href = `/domains/vhost/${await row.getAttribute('data-owner')}/${await row.getAttribute('data-domain')}`;
  const parts = href!.split('/').filter(Boolean);
  const username = parts[2];
  const domain = parts[3];

  await page.goto(`/domains/stats/${username}/${domain}`);

  // route redirects to /domains with a flash if stats file doesn't exist yet (24h generation)
  if (page.url().includes('/domains/stats/')) {
    await expect(page.locator('body')).toBeVisible();
    console.log(`goaccess stats page rendered for ${username}/${domain}`);
  } else {
    await expect(page).toHaveURL(/\/domains\/?$/);
    await expect(page.getByText(/Stats file for domain .* not found/)).toBeVisible();
    console.log(`goaccess stats not yet generated for ${username}/${domain}, redirected with flash`);
  }
});
