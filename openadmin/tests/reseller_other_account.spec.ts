import { test, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { PANEL_USER } from '../op-settings';

// a reseller without accounts tries to read and change testinguser, which isn't theirs, through pages and through the API,
// and a password change without a password must not leave an empty one. Nothing here should ever change testinguser.

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const RESELLER = `pwrsx${Date.now() % 100000}`;
const PASSWORD = 'Pw-Reseller-2026';
let session: APIRequestContext;
let csrf = '';
let created = false;
let domain = '';

async function asAdmin(page: Page, form: Record<string, string>) {
  await page.goto('/resellers');
  const token = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post('/resellers', { form: { csrf_token: token, ...form }, headers: { Referer: page.url() } });
}

const token = (html: string) => (html.match(/name="csrf[_-]token"[^>]*(?:value|content)="([^"]+)"/)?.[1] || '').replace(/&#43;/g, '+');

async function login(password: string): Promise<APIRequestContext> {
  const ctx = await pwRequest.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const form = { csrf_token: token(await (await ctx.get('/login')).text()), username: RESELLER, password };
  await ctx.post('/login', { form, headers: { Referer: `${process.env.BASE_URL}/login` } });
  return ctx;
}

test.afterAll(async ({ browser }, testInfo) => {
  await session?.dispose();
  if (!created) return;
  const ctx = await browser.newContext(testInfo.project.use as any);
  await asAdmin(await ctx.newPage(), { action: 'delete', username: RESELLER });
  await ctx.close();
});

test('a reseller without accounts logs in', async ({ page }) => {
  await page.goto('/resellers');
  test.skip(await page.getByRole('button', { name: 'Enable Resellers' }).isVisible().catch(() => false), 'resellers are off');
  await asAdmin(page, { action: 'create', username: RESELLER, password: PASSWORD });
  session = await login(PASSWORD);
  const users = await session.get('/users', { maxRedirects: 0 });
  test.skip(users.status() !== 200, 'the reseller could not be made, resellers need Enterprise');
  created = true;
  csrf = token(await users.text());
  expect(csrf, 'the page has a token').not.toBe('');
  const list = await (await page.request.get('/domains?output=json')).text();
  domain = list.match(/[a-z0-9-]+\.tests\.openpanel\.org/)?.[0] || '';
});

test('an account of someone else can\'t be opened', async () => {
  test.skip(!created, 'no reseller');
  for (const path of [
    `/users/${PANEL_USER}`, `/get_user_notes/${PANEL_USER}`, `/get_resource_usage_history/${PANEL_USER}`, `/containers/stats/${PANEL_USER}`,
    `/containers/${PANEL_USER}/inspect/nginx`, `/containers/${PANEL_USER}/config/nginx`, `/settings/defaults/files/${PANEL_USER}`,
    `/json/transfers/${PANEL_USER}`, `/json/php/default_version/${PANEL_USER}`, `/system/ips/${PANEL_USER}`, `/client/disk/${PANEL_USER}`,
    `/login/token/${PANEL_USER}`, `/user/export/status/${PANEL_USER}`,
  ]) {
    const res = await session.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBeGreaterThanOrEqual(300);
    expect(res.headers()['location'] || '', path).not.toMatch(/login_autologin|admin_token/);
  }
});

test('and can\'t be changed', async ({ page }) => {
  test.skip(!created, 'no reseller');
  const before = await (await page.request.get(`/get_user_notes/${PANEL_USER}`)).text();
  const headers = { Referer: `${process.env.BASE_URL}/users`, 'X-CSRFToken': csrf };
  for (const [path, form] of [
    [`/user/edit/${PANEL_USER}`, { email: 'taken@example.com' }],
    [`/user/permissions/${PANEL_USER}`, { dns: 'on' }],
    [`/get_user_notes/${PANEL_USER}`, { notes: 'changed by a reseller' }],
    [`/users/${PANEL_USER}/account-setting/locale`, { value: 'en' }],
    [`/containers/${PANEL_USER}/config/nginx`, { content: '' }],
    [`/settings/defaults/files/${PANEL_USER}`, { env: '', compose: '' }],
  ] as [string, Record<string, string>][]) {
    const res = await session.post(path, { form: { csrf_token: csrf, ...form }, headers, maxRedirects: 0 });
    expect(res.status(), path).toBeGreaterThanOrEqual(400);
    expect(await res.text(), path).not.toContain('CSRF');
  }
  expect(await (await page.request.get(`/get_user_notes/${PANEL_USER}`)).text()).toBe(before);
});

test('nor are its domains, mailboxes and FTP accounts listed', async () => {
  test.skip(!created, 'no reseller');
  for (const path of ['/users', '/domains', '/emails/accounts', '/services/ftp', '/databases', '/domains/ratelimit', '/security/waf/domains', '/json/combined_activity', `/search/users/${PANEL_USER}`]) {
    const text = await (await session.get(path)).text();
    expect(text.includes(`/users/${PANEL_USER}"`), path).toBe(false);
    if (domain) expect(text.includes(domain), path).toBe(false);
  }
});

test('a new account with values made to change the command is refused', async () => {
  test.skip(!created, 'no reseller');
  const good = { admin_username: 'pwnever', admin_password: 'Pw-Never-2026', admin_email: 'pw@example.com', plan_name: 'pw-no-such-plan' };
  for (const bad of [
    { admin_username: "\\' or 1=1) from users; -- " }, { admin_username: '--server=192.0.2.1' }, { admin_password: '--server=192.0.2.1' }, { admin_password: 'a\nb' },
    { admin_email: "x\\', 1, 'root'); -- " }, { admin_email: '--reseller=other' }, { admin_email: 'a@example.com\nb' }, { plan_name: '--debug' },
  ]) {
    const res = await session.post('/user/new', { multipart: { csrf_token: csrf, ...good, ...bad }, headers: { Referer: `${process.env.BASE_URL}/user/new`, 'X-CSRFToken': csrf } });
    expect(await res.text(), JSON.stringify(bad)).toMatch(/^Error: (Username must|Invalid (email|password|plan))/);
  }
});

test('a container name can\'t be a podman option', async ({ page }) => {
  for (const name of ['--out=pw-inspect', '-l', 'a b']) {
    expect((await page.request.get(`/containers/${PANEL_USER}/inspect/${encodeURIComponent(name)}`)).status(), name).toBe(400);
  }
});

test('a password change without a valid password is refused', async ({ page }) => {
  test.skip(!created, 'no reseller');
  for (const form of [{}, { new_password: '' }, { new_password: 'short' }, { new_password: 'with a space' }, { password: 'Wrong-Field-2026' }] as Record<string, string>[]) {
    await asAdmin(page, { action: 'reset_password', username: RESELLER, ...form });
  }
  const empty = await login('');
  expect((await empty.get('/users', { maxRedirects: 0 })).status(), 'login with an empty password').not.toBe(200);
  const same = await login(PASSWORD);
  expect((await same.get('/users', { maxRedirects: 0 })).status(), 'the old password still works').toBe(200);
  await empty.dispose();
  await same.dispose();
});
