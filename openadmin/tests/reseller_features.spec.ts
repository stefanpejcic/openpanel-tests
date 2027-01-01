import { test, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { PANEL_USER, createUser, deleteUser, loginAsUser } from '../op-settings';

// what a reseller can set for their accounts: branding, nameservers, theme, notifications, messages, the usage report and imports.
// The accounts are made here, testinguser is only used as someone else's account and never changed.

test.describe.configure({ mode: 'serial', timeout: 240_000 });

const ID = Date.now() % 100000;
const RESELLER = `pwrsf${ID}`;
const ACCOUNT = `pwacc${ID}`;
const PASSWORD = 'Pw-Reseller-2026';
const BRAND = `Example Hosting ${ID}`;
const SUPPORT = 'https://example.com/support';
let session: APIRequestContext;
let csrf = '';
let madeReseller = false;
let madeAccount = false;

const token = (html: string) => (html.match(/name="csrf[_-]token"[^>]*(?:value|content)="([^"]+)"/)?.[1] || '').replace(/&#43;/g, '+');

async function asAdmin(page: Page, path: string, form: Record<string, string>) {
  await page.goto('/resellers');
  const t = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post(path, { form: { csrf_token: t, ...form }, headers: { Referer: page.url() } });
}

async function asReseller(path: string, form: Record<string, string>) {
  const res = await session.post(path, { form: { csrf_token: csrf, ...form }, headers: { Referer: `${process.env.BASE_URL}/account`, 'X-CSRFToken': csrf } });
  return { status: res.status(), text: await res.text() };
}

async function message(data: Record<string, unknown>) {
  const res = await session.post('/users/message', { data, headers: { Referer: `${process.env.BASE_URL}/users`, 'X-CSRFToken': csrf } });
  return res.text();
}

test.afterAll(async ({ browser }, testInfo) => {
  await session?.dispose();
  const ctx = await browser.newContext(testInfo.project.use as any);
  const page = await ctx.newPage();
  if (madeAccount) await deleteUser(page, ACCOUNT);
  if (madeReseller) await asAdmin(page, '/resellers', { action: 'delete', username: RESELLER });
  await ctx.close();
});

test('a reseller with one account', async ({ page }) => {
  await page.goto('/resellers');
  test.skip(await page.getByRole('button', { name: 'Enable Resellers' }).isVisible().catch(() => false), 'resellers are off');
  await asAdmin(page, '/resellers', { action: 'create', username: RESELLER, password: PASSWORD });
  session = await pwRequest.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  await session.post('/login', { form: { csrf_token: token(await (await session.get('/login')).text()), username: RESELLER, password: PASSWORD }, headers: { Referer: `${process.env.BASE_URL}/login` } });
  const users = await session.get('/users', { maxRedirects: 0 });
  test.skip(users.status() !== 200, 'the reseller could not be made, resellers need Enterprise');
  madeReseller = true;
  csrf = token(await users.text());

  const plan = (await (await page.request.get('/plans?output=json')).json()).plans?.[0];
  test.skip(!plan, 'no plans');
  await asAdmin(page, '/resellers', { action: 'update', username: RESELLER, allowed_plans: String(plan.id), max_accounts: '1', max_disk_blocks: '0' });
  madeAccount = true;
  await createUser(page, ACCOUNT, undefined, plan.name);
  await asAdmin(page, `/user/edit/${ACCOUNT}`, { reseller: RESELLER });
  expect(await (await session.get('/users')).text(), 'the account belongs to the reseller').toContain(`/users/${ACCOUNT}`);
});

test('their branding, nameservers and theme are saved', async () => {
  test.skip(!madeReseller, 'no reseller');
  await asReseller('/resellers', { action: 'update_branding', brand_name: BRAND, support_url: SUPPORT, logo_url: '', logo_dark_url: '', favicon_url: '' });
  await asReseller('/resellers', { action: 'update_theme', theme: 'default' });
  const html = await (await session.get('/account')).text();
  expect(html).toContain(`value="${BRAND}"`);
  expect(html).toContain(`value="${SUPPORT}"`);
  expect(html, 'the card of the theme is picked').toMatch(/<input type="radio" name="theme" value="default"[^>]* checked>/);
  if (!html.includes('id="ns1"')) return;
  await asReseller('/resellers', { action: 'update_nameservers', ns1: 'ns1.example.com', ns2: 'ns2.example.com', ns3: '', ns4: '' });
  expect(await (await session.get('/account')).text()).toContain('value="ns1.example.com"');
});

test('values that aren\'t addresses are refused and keep the old ones', async () => {
  test.skip(!madeReseller, 'no reseller');
  for (const bad of [{ support_url: 'javascript:alert(1)' }, { logo_url: 'javascript:alert(1)' }, { favicon_url: '"><script>x</script>' }] as Record<string, string>[]) {
    const { text } = await asReseller('/resellers', { action: 'update_branding', ...bad });
    expect(text, JSON.stringify(bad)).toMatch(/Error: /);
  }
  await asReseller('/resellers', { action: 'update_nameservers', ns1: 'not a host', ns2: 'ns2.example.com' });
  const html = await (await session.get('/account')).text();
  expect(html).toContain(`value="${SUPPORT}"`);
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('value="not a host"');
});

test('users of the reseller see it in OpenPanel, others don\'t', async ({ browser }, testInfo) => {
  test.skip(!madeAccount, 'no account');
  const own = await loginAsUser(browser, testInfo, ACCOUNT);
  await own.goto('/dashboard');
  await expect(own).toHaveTitle(new RegExp(BRAND));
  await expect(own.locator('#support-link').first()).toHaveAttribute('href', SUPPORT);
  await own.context().close();

  const other = await loginAsUser(browser, testInfo, PANEL_USER);
  await other.goto('/dashboard');
  await expect(other).not.toHaveTitle(new RegExp(BRAND));
  await expect(other.locator(`#support-link[href="${SUPPORT}"]`)).toHaveCount(0);
  await other.context().close();
});

test('notification settings keep the contact email and the alerts', async () => {
  test.skip(!madeReseller, 'no reseller');
  const before = await (await session.get('/settings/notifications')).text();
  const keys = [...before.matchAll(/<input type="checkbox" name="([a-z_]+)" id="\1"/g)].map(m => m[1]);
  expect(keys.length).toBeGreaterThan(0);
  // only the first alert stays on
  await asReseller('/settings/notifications', { email: 'reseller@example.com', [keys[0]]: 'on' });
  const after = await (await session.get('/settings/notifications')).text();
  expect(after).toContain('value="reseller@example.com"');
  expect(after).toMatch(new RegExp(`id="${keys[0]}"\\s+checked`));
  for (const k of keys.slice(1)) expect(after, k).not.toMatch(new RegExp(`id="${k}"\\s+checked`));
  await asReseller('/settings/notifications', { email: 'not an email' });
  expect(await (await session.get('/settings/notifications')).text()).toContain('value="reseller@example.com"');
});

test('a message needs a subject, a text and a reply address, and reaches only their accounts', async () => {
  test.skip(!madeAccount, 'no account');
  const good = { items: [ACCOUNT], all: false, subject: 'Maintenance', message: 'Tonight at 22h.', reply_to: 'reseller@example.com' };
  expect(await message({ ...good, subject: ' ' })).toContain('Enter a subject and a message.');
  expect(await message({ ...good, message: '' })).toContain('Enter a subject and a message.');
  expect(await message({ ...good, reply_to: '' })).toContain('Enter the address your customers can reply to.');
  expect(await message({ ...good, reply_to: 'nope' })).toContain('Enter a valid reply-to address.');
  expect(await message({ ...good, items: [] })).toContain('Nothing selected.');
  // someone else's account is never mailed
  const other = await message({ ...good, items: [PANEL_USER] });
  expect(other).toContain(PANEL_USER);
  expect(other).not.toMatch(/"success"\s*:\s*true/);
});

test('the usage report lists only their accounts, also as CSV', async ({ page }) => {
  test.skip(!madeAccount, 'no account');
  const html = await (await session.get('/reports/usage')).text();
  expect(html).toContain(`/users/${ACCOUNT}"`);
  expect(html).not.toContain(`/users/${PANEL_USER}"`);
  const res = await session.get('/reports/usage?output=csv');
  expect(res.headers()['content-type']).toContain('text/csv');
  const csv = await res.text();
  expect(csv).toContain(ACCOUNT);
  expect(csv).not.toContain(PANEL_USER);

  expect((await session.get('/reports/usage?month=..%2F..%2Fetc')).status()).toBeLessThan(500);

  // administrators don't have it
  expect((await page.request.get('/reports/usage')).status()).toBe(403);
  await page.goto('/users');
  await expect(page.locator('a[href="/reports/usage"]')).toHaveCount(0);
});

test('all four backup types can be imported, but only their own uploads', async () => {
  test.skip(!madeReseller, 'no reseller');
  const html = await (await session.get('/user/import')).text();
  for (const type of ['openpanel', 'cpanel', 'cyberpanel', 'directadmin']) expect(html, type).toContain(type);
  for (const type of ['openpanel', 'cpanel', 'cyberpanel', 'directadmin']) {
    for (const path of ['/etc/passwd', '/home/reseller_imports/../../etc/passwd', '/root/backup.tar.gz']) {
      const { text } = await asReseller(`/import/${type}`, { path, plan_name: 'pw-no-such-plan' });
      expect(text, `${type} ${path}`).toMatch(/You haven(&#39;|')t uploaded any backups yet|Resellers can only restore backups they uploaded|Backup file not found/);
      expect(text, `${type} ${path}`).not.toContain('has started');
    }
  }
});
