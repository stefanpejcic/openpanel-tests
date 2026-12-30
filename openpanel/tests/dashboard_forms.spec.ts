import { test, expect, type Page } from '@playwright/test';
import { ensureDomains } from '../helpers';

const DOMAIN = 'extras.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

async function open(page: Page, form: 'domain' | 'site') {
  await page.goto('/dashboard?view=overview');
  await page.locator(`#dq [data-dq="${form}"]`).click();
  const panel = page.locator(`[data-panel="${form}"]:visible`);
  await expect(panel).toBeVisible();
  return panel;
}

test('buttons are complete before Alpine runs', async ({ page }) => {
  await page.route(/alpine.*\.js/, () => {});
  await page.goto('/dashboard?view=overview', { waitUntil: 'commit' });
  for (const [form, href, text] of [['domain', '/domains/new', 'Add domain'], ['site', '/auto-installer', 'New website']]) {
    const button = page.locator(`#dq [data-dq="${form}"]`);
    await expect(button).toHaveText(new RegExp(text));
    await expect(button).toHaveAttribute('href', href);
  }
  await expect(page.locator('#dq-card')).toBeHidden();
});

test('domain form checks the name and closes with Escape', async ({ page }) => {
  const panel = await open(page, 'domain');
  await panel.locator('#dq-d').fill('not a domain');
  await panel.locator('button[type="submit"]').click();
  await expect(panel.getByRole('alert')).toHaveText('Invalid domain.');
  await panel.locator('#dq-d').fill(DOMAIN);
  await panel.locator('button[type="submit"]').click();
  await expect(panel.getByRole('alert')).toHaveText('Already on this account');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('website form has at most three choices and does not take an unknown domain', async ({ page }) => {
  const panel = await open(page, 'site');
  const tiles = panel.locator('[data-tile]');
  expect(await tiles.count()).toBeGreaterThan(0);
  expect(await tiles.count()).toBeLessThanOrEqual(3);

  await panel.locator('[data-tile]').first().click();
  await panel.locator('#dq-s').fill('nobody-has-this.example.com');
  await panel.locator('button[type="submit"]:visible').click();
  await expect(panel.getByRole('alert').filter({ visible: true })).toBeVisible();
});

test('git choice opens the Git form filled in', async ({ page }) => {
  const panel = await open(page, 'site');
  const git = panel.locator('[data-tile="git"]');
  test.skip(!(await git.count()), 'git is not on this plan');
  await git.click();
  await expect(git).toHaveAttribute('aria-checked', 'true');
  const byUrl = panel.getByRole('button', { name: /Repository URL/ });
  if (await byUrl.isVisible()) await byUrl.click();
  await panel.locator('#dq-s').fill(DOMAIN);
  await panel.locator('#dq-r').fill('https://github.com/octocat/Hello-World');
  await panel.locator('button[type="submit"]:visible').click();
  await expect(page).toHaveURL(/\/git\?/);
  await expect.poll(() => page.locator('input:visible').evaluateAll(els => els.map(e => (e as HTMLInputElement).value))).toContain('https://github.com/octocat/Hello-World');
});

test('quick.json lists domains, sites and running installs', async ({ page }) => {
  const res = await page.request.get('/dashboard/quick.json');
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.domains.map((d: { name: string }) => d.name)).toContain(DOMAIN);
  expect(Array.isArray(body.running)).toBe(true);
  expect(typeof body.sites).toBe('object');
});

test('new domain page takes the name from the address', async ({ page }) => {
  await page.goto('/domains/new?domain=from-link.example.com');
  await expect(page.locator('#domain_url')).toHaveValue('from-link.example.com');
});

test('emails this hour opens track delivery', async ({ page }) => {
  await page.goto('/dashboard?view=overview');
  const link = page.locator('a[href="/emails/track"]', { hasText: /this hour/i });
  test.skip(!(await page.getByText('Emails this hour').count()) || !(await page.locator('#sidebar a[href="/emails/track"]').count()), 'no hourly limit or no track delivery');
  await expect(link).toBeVisible();
});

// what was typed stays when the server refuses it

test('cron form keeps the command after an error', async ({ page }) => {
  await page.goto('/cronjobs/new');
  await page.getByText('your own').first().click();
  await page.locator('#schedule').fill('every day');
  await page.locator('#command').fill('echo keep me');
  await page.locator('[data-keep-button]').click();
  await expect(page.locator('#cron_error')).toContainText('Invalid schedule');
  await expect(page.locator('#command')).toHaveValue('echo keep me');
  await expect(page).toHaveURL(/cronjobs\/new/);
});

test('ssl form keeps the certificate after an error', async ({ page }) => {
  await page.goto(`/domains/ssl?install=${DOMAIN}`);
  await page.locator('#install_certificate').fill('not a certificate');
  await page.locator('#install_private_key').fill('not a key');
  await page.locator('form', { has: page.locator('#install_certificate') }).locator('button[type="submit"]').click();
  await expect(page.locator('#ssl_install_error')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#install_certificate')).toHaveValue('not a certificate');
});

test('dns record: error keeps the fields, cancel does not break the next add', async ({ page }) => {
  await page.goto(`/domains/edit-dns-zone/${DOMAIN}?view=table`);
  const row = page.locator('#addRecordRow');
  await page.locator('#AddDNSRecord').click();
  await row.locator('select[name="Type"]').selectOption('CNAME');
  await row.locator('input[name="Name"]').fill('www');
  await row.locator('input[name="Record"]').fill('other.example.com.');
  await row.locator('button[type="submit"]').click();
  await expect(page.locator('#add_record_error')).toContainText('already exists', { timeout: 20_000 });
  await expect(row.locator('input[name="Record"]')).toHaveValue('other.example.com.');

  await page.locator('#CancelDNSRecord').click();
  await page.locator('#AddDNSRecord').click();
  await expect(row.locator('input[name="Record"]')).toHaveValue('');
  await expect(row.locator('input[name="Domain"]')).toHaveValue(DOMAIN);
  await expect(row.locator('input[name="csrf_token"]')).not.toHaveValue('');
});

test('php version changes from the row', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  await page.goto('/domains');
  const pick = page.locator('tr', { has: page.locator(`td[data-sort-value="${DOMAIN}"]`) }).locator('[data-php-pick]');
  test.skip(!(await pick.count()), 'one PHP version for all domains (LiteSpeed)');
  const from = await pick.inputValue();
  const other = (await pick.locator('option').allTextContents()).find(v => v !== from && v.startsWith('8.'))!;
  try {
    await pick.selectOption(other);
    await expect(pick).toHaveAttribute('data-from', other, { timeout: 180_000 });
    await expect(page).toHaveURL(/\/domains/);
  } finally {
    await page.goto('/domains');
    if (await pick.inputValue() !== from) {
      await pick.selectOption(from);
      await expect(pick).toHaveAttribute('data-from', from, { timeout: 180_000 });
    }
  }
});
