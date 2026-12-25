import { test, expect } from '@playwright/test';

// NOTE: verify-only on submitting a key -- saving an invalid/test license key would
// require an OpenAdmin restart to take effect and could downgrade Enterprise features
// on a real license; we don't have a real key to round-trip safely.

test('license page loads with key field and actions', async ({ page }) => {
  await page.goto(`/license`);
  await expect(page).toHaveURL(/license/);

  await expect(page.locator('#license-key')).toBeVisible();
  await expect(page.locator('#save_license_btn')).toBeVisible();
  await expect(page.getByRole('link', { name: 'my.openpanel.com' })).toHaveAttribute('href', /my\.openpanel\.com/);

  console.log('license page loaded with key field and actions');
});

test('verify/downgrade links are gated on having a key set', async ({ page }) => {
  await page.goto('/license');

  const keyValue = await page.locator('#license-key').inputValue();
  const verifyLink = page.locator('.btn-verify');
  const downgradeLink = page.locator('.btn-downgrade');

  if (keyValue) {
    await expect(verifyLink).toBeVisible();
    await expect(downgradeLink).toBeVisible();
    console.log('license key present, verify/downgrade links visible');
  } else {
    await expect(verifyLink).toBeHidden();
    await expect(downgradeLink).toBeHidden();
    console.log('no license key set, verify/downgrade links correctly hidden');
  }
});

test('generate support report link is present', async ({ page }) => {
  await page.goto('/license');

  await expect(page.locator('#tour-generate-report-btn')).toHaveAttribute('href', '/support/report');
  console.log('generate support report link present');
});

const INFO = { Owner: 'John Doe', 'Company Name': 'Example Hosting', Email: 'billing@example.com', 'License Type': 'Enterprise License', 'Registration Date': '2026-05-05 00:00:00', 'Next Due Date': '0000-00-00', 'Billing Cycle': 'Monthly', 'Valid IP': '203.0.113.10,203.0.113.11' };

test('license details, servers and a license that is not confirmed', async ({ page }) => {
  let answer: any = { json: { info: JSON.stringify(INFO) } };
  await page.route('**/license/info', route => route.fulfill(answer));
  await page.goto('/license');
  test.skip((await page.locator('#license_info').count()) === 0, 'no license key on this server');
  await expect(page.locator('#license-status')).toHaveText('Active');
  await expect(page.locator('#license_data')).toContainText('John Doe, Example Hosting');
  await expect(page.locator('#license_data')).toContainText('May 5, 2026');
  await expect(page.locator('#license_data')).toContainText('Never');
  await expect(page.locator('#license-ips li')).toHaveCount(2);
  await expect(page.locator('#license-support-link')).toHaveAttribute('href', /submitticket/);

  answer = { status: 500, json: { error: 'Failed to retrieve license info' } };
  await page.locator('.btn-verify').click();
  await expect(page.locator('#license-status')).toHaveText('Not confirmed');
  await expect(page.locator('#license-servers')).toBeHidden();
  await expect(page.locator('.btn-verify')).toHaveText('Re-verify');
});

test('the Community edition shows its limits and what Enterprise adds', async ({ page }) => {
  await page.goto('/license');
  test.skip((await page.locator('#enterprise-upgrade').count()) === 0, 'this server has a license');
  await expect(page.locator('#enterprise-upgrade')).toContainText(/\d+ of \d+ used/);
  await expect(page.getByRole('link', { name: 'Get Enterprise' })).toHaveAttribute('href', /my\.openpanel\.com/);
  await page.getByRole('link', { name: 'I have a key' }).click();
  await expect(page.locator('#license-key')).toBeInViewport();
});
