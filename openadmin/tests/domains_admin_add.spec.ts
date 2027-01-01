import { test, expect, type Page } from '@playwright/test';

// Domains: the admin adds a domain straight onto a user's account, required fields, unknown users,
// bad names and docroots outside /var/www/html are refused, the domain is removed after

test.describe.configure({ mode: 'serial' });

const PANEL_USER = 'testinguser';
const stamp = Date.now() % 100000;
// example.com never resolves here, so no certificate is asked for
const DOMAIN = `pwadm${stamp}.example.com`;

async function add(page: Page, form: Record<string, string>) {
  await page.goto(`/domains?q=${DOMAIN}`);
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const r = await page.request.post('/domains/add', { form: { csrf_token: csrf, ...form }, headers: { Referer: page.url() }, timeout: 180_000, maxRedirects: 0 });
  expect(r.status()).toBeLessThan(400);
  await page.goto(`/domains?q=${DOMAIN}`);
}

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  const page = await ctx.newPage();
  await page.goto(`/domains?q=${DOMAIN}`);
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post('/domains/delete/toggle', { form: { csrf_token: csrf, domain_name: DOMAIN }, headers: { Referer: page.url() }, timeout: 120_000 }).catch(() => null);
  await ctx.close();
});

test('missing fields and someone else\'s user are refused', async ({ page }) => {
  await add(page, { domain: '', username: PANEL_USER });
  await expect(page.getByText('Domain and username are required.').first()).toBeVisible();
  await add(page, { domain: DOMAIN, username: '' });
  await expect(page.getByText('Domain and username are required.').first()).toBeVisible();
  await add(page, { domain: DOMAIN, username: 'pw-nobody-has-this' });
  await expect(page.getByText(/is not one of your users\.|Failed to add domain/).first()).toBeVisible();
  expect((await page.request.get('/domains')).ok()).toBeTruthy();
  await expect(page.getByText(DOMAIN, { exact: true })).toHaveCount(0);
});

test('a name that is not a domain is refused', async ({ page }) => {
  test.setTimeout(240_000);
  for (const bad of ['not a domain', '-pw.example.com', 'pw;id.example.com']) {
    await add(page, { domain: bad, username: PANEL_USER });
    await expect(page.getByText(/Failed to add domain|Invalid domain or username\./).first(), bad).toBeVisible();
  }
});

test('a docroot outside /var/www/html is refused on Enterprise', async ({ page }) => {
  await page.goto(`/domains?q=${DOMAIN}`);
  test.skip(!(await page.content()).includes('Enterprise license'), 'custom docroots are an Enterprise feature');
  for (const docroot of ['/etc/pw', '/var/www/html/', '/var/www/html/../../etc']) {
    await add(page, { domain: DOMAIN, username: PANEL_USER, docroot });
    await expect(page.getByText(/Docroot (must start with|can only contain|can't contain)/).first(), docroot).toBeVisible();
  }
  await expect(page.getByText(DOMAIN, { exact: true })).toHaveCount(0);
});

test('the admin adds a domain for a user and it is listed under them', async ({ page }) => {
  test.setTimeout(300_000);
  await add(page, { domain: DOMAIN, username: PANEL_USER });
  await expect(page.getByText(`Domain "${DOMAIN}" added for user "${PANEL_USER}".`).first()).toBeVisible();
  const row = page.locator('tr', { has: page.getByText(DOMAIN, { exact: true }) }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText(PANEL_USER);

  // adding it twice fails instead of duplicating it
  await add(page, { domain: DOMAIN, username: PANEL_USER });
  await expect(page.getByText(/Failed to add domain/).first()).toBeVisible();
});
