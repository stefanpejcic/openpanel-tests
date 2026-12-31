import { test, expect } from '@playwright/test';

// NOTE: verify-only on submitting a key -- saving an invalid/test license key would
// require an OpenAdmin restart to take effect and could downgrade Enterprise features
// on a real license; we don't have a real key to round-trip safely.

test('license page loads with key field and actions', async ({ page }) => {
  await page.goto(`/license`);
  await expect(page).toHaveURL(/license/);

  await expect(page.locator('#license-key')).toBeVisible();
  await expect(page.locator('#save_license_btn')).toBeVisible();
  // the licensed page has Manage license, the Community one a link in the text
  await expect(page.getByRole('link', { name: /my\.openpanel\.com|Manage license/ }).first()).toHaveAttribute('href', /my\.openpanel\.com/);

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
  await expect(page.locator('#license-owner')).toHaveText('Licensed to Example Hosting, customer since May 5, 2026.');
  await expect(page.locator('#license-renews dd')).toHaveText('Never');
  await expect(page.locator('#license-ips li')).toHaveCount(2);
  await expect(page.locator('#license-support-link')).toHaveAttribute('href', /submitticket/);

  answer = { status: 500, json: { error: 'Failed to retrieve license info' } };
  await page.locator('.btn-verify').click();
  await expect(page.locator('#license-status')).toHaveText('Not confirmed');
  await expect(page.locator('#license-servers')).toBeHidden();
  await expect(page.locator('.btn-verify')).toHaveText('Re-verify');
});

test('with a license the key is hidden until Show, and the panel says there are no limits', async ({ page }) => {
  await page.route('**/license/info', route => route.fulfill({ json: { info: JSON.stringify(INFO), servers: [{ ip: '203.0.113.10', name: 'server.example.com', version: '2.1.4', accounts: 12, domains: 30, online: true, here: true }] } }));
  await page.goto('/license');
  test.skip((await page.locator('#license-panel').count()) === 0, 'no license key on this server');
  await expect(page.locator('#license-panel')).toContainText('No limit');
  const key = page.locator('#license-key');
  await expect(key).toHaveAttribute('data-hidden', '');
  await page.locator('#license-key-show').click();
  await expect(key).not.toHaveAttribute('data-hidden', '');
  await expect(page.locator('#license-ips li').first()).toContainText('server.example.com');
});

test('the Community edition shows the yearly price and what Enterprise adds', async ({ page }) => {
  await page.goto('/license');
  test.skip((await page.locator('#enterprise-upgrade').count()) === 0, 'this server has a license');
  const box = page.locator('#enterprise-upgrade');
  await expect(box).toContainText('/ year per server');
  await expect(box.locator('h3')).not.toHaveCount(0);
  await expect(page.locator('#lic-coupon')).toHaveClass(/lic-on/);
  await expect(box.getByRole('link', { name: 'Buy a license' })).toHaveAttribute('href', /billingcycle=annually/);
  // the limits are there only when one of them is full
  const used = await box.locator('.lic-l b').allTextContents();
  if (used.length) expect(used.some(t => { const [a, b] = t.split(' of ').map(Number); return a >= b; })).toBe(true);
  for (const name of ['I have a key', 'Enter a key']) {
    await page.locator('#license-key').blur();
    await page.getByRole('link', { name }).click();
    await expect(page.locator('#license-key')).toBeFocused();
    await expect(page.locator('#license-key')).toBeInViewport();
  }
});
