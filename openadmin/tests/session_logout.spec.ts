import { test, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';

// a login has to end with a logout, also for a copy of its cookie, and with a new password or a deleted account.
// Uses an administrator of its own, so nobody else is logged out.

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const ADMIN = `pwsess${Date.now() % 100000}`;
const PASSWORD = 'Pw-Session-2026';
const NEW_PASSWORD = 'Pw-Session-2027';
let created = false;

async function asAdmin(page: Page, form: Record<string, string>) {
  await page.goto('/administrators');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post('/administrators', { form: { csrf_token: csrf, ...form }, headers: { Referer: page.url() } });
}

const context = (storageState?: Awaited<ReturnType<APIRequestContext['storageState']>>) =>
  pwRequest.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: storageState || { cookies: [], origins: [] } });

async function login(password: string): Promise<APIRequestContext> {
  const ctx = await context();
  const html = await (await ctx.get('/login')).text();
  const csrf = html.match(/name="csrf_token"[^>]*value="([^"]+)"/)?.[1].replace(/&#43;/g, '+') || '';
  await ctx.post('/login', { form: { csrf_token: csrf, username: ADMIN, password }, headers: { Referer: `${process.env.BASE_URL}/login` } });
  expect(await loggedIn(ctx), 'the login works').toBe(true);
  return ctx;
}

async function loggedIn(ctx: APIRequestContext): Promise<boolean> {
  const res = await ctx.get('/json/system', { maxRedirects: 0 });
  return res.status() === 200;
}

test.afterAll(async ({ browser }, testInfo) => {
  if (!created) return;
  const ctx = await browser.newContext(testInfo.project.use as any);
  await asAdmin(await ctx.newPage(), { action: 'delete', username: ADMIN });
  await ctx.close();
});

test('an administrator is made for the test', async ({ page }) => {
  await page.goto('/administrators');
  test.skip(!(await page.locator('#tour-create-admin-btn').isVisible().catch(() => false)), 'more administrators need Enterprise');
  const res = await asAdmin(page, { action: 'create', username: ADMIN, password: PASSWORD });
  const html = await res.text();
  test.skip(/only one administrator account/i.test(html), 'the license supports a single administrator');
  expect(html).toContain(`data-user="${ADMIN}"`);
  created = true;
});

test('logging out ends a copied cookie too, other devices stay logged in', async () => {
  test.skip(!created, 'no administrator');
  const browser1 = await login(PASSWORD);
  const device2 = await login(PASSWORD);
  const copy = await context(await browser1.storageState());
  expect(await loggedIn(copy), 'the copy works before the logout').toBe(true);

  await browser1.get('/logout');
  expect(await loggedIn(browser1)).toBe(false);
  expect(await loggedIn(copy), 'a copied cookie after the logout').toBe(false);
  // a page that saves the session must not bring it back
  await copy.get('/login');
  expect(await loggedIn(copy)).toBe(false);
  expect(await loggedIn(device2), 'the other device').toBe(true);
  for (const c of [browser1, device2, copy]) await c.dispose();
});

test('a new password ends the logins of that administrator', async ({ page }) => {
  test.skip(!created, 'no administrator');
  const old = await login(PASSWORD);
  await asAdmin(page, { action: 'reset_password', username: ADMIN, new_password: NEW_PASSWORD });
  expect(await loggedIn(old)).toBe(false);
  const now = await login(NEW_PASSWORD);
  await page.goto('/administrators');
  await expect(page.locator('#exiting_users'), 'who changed it stays logged in').toBeVisible();
  await old.dispose();
  await now.dispose();
});

test('a deleted administrator is logged out, also when the next account gets the same id', async ({ page }) => {
  test.skip(!created, 'no administrator');
  const gone = await login(NEW_PASSWORD);
  await asAdmin(page, { action: 'delete', username: ADMIN });
  created = false;
  expect(await loggedIn(gone)).toBe(false);
  await asAdmin(page, { action: 'create', username: ADMIN, password: PASSWORD });
  created = true;
  expect(await loggedIn(gone), 'the old login became the new account').toBe(false);
  await gone.dispose();
});
