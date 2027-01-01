import { test, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { PANEL_USER } from '../op-settings';

// a reseller sees and changes backups of their own accounts only, testinguser belongs to the administrator and nothing here may reach it

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const RESELLER = `pwrbk${Date.now() % 100000}`;
const PASSWORD = 'Pw-Reseller-2026';
const ID = '0123456789abcdef'.repeat(4);
let session: APIRequestContext | undefined;
let csrf = '';
let created = false;

const token = (html: string) => (html.match(/name="csrf[_-]token"[^>]*(?:value|content)="([^"]+)"/)?.[1] || '').replace(/&#43;/g, '+');
async function asAdmin(page: Page, form: Record<string, string>) {
  await page.goto('/resellers');
  const csrf_token = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post('/resellers', { form: { csrf_token, ...form }, headers: { Referer: page.url() } });
}
const post = (url: string, data: unknown) => session!.post(url, { data, headers: { 'X-CSRFToken': csrf, Referer: `${process.env.BASE_URL}/backups/accounts` }, maxRedirects: 0 });

test.afterAll(async ({ browser }, info) => {
  await session?.dispose();
  if (!created) return;
  const ctx = await browser.newContext(info.project.use as any);
  await asAdmin(await ctx.newPage(), { action: 'delete', username: RESELLER });
  await ctx.close();
});

test('a reseller opens both pages and sees no other accounts', async ({ page }) => {
  const r = await page.goto('/backups/settings');
  test.skip(r?.status() === 404, 'this version has no account backups');
  await page.goto('/resellers');
  test.skip(await page.getByRole('button', { name: 'Enable Resellers' }).isVisible().catch(() => false), 'resellers are off');
  await asAdmin(page, { action: 'create', username: RESELLER, password: PASSWORD });
  session = await pwRequest.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  await session.post('/login', { form: { csrf_token: token(await (await session.get('/login')).text()), username: RESELLER, password: PASSWORD }, headers: { Referer: `${process.env.BASE_URL}/login` } });
  const list = await session.get('/backups/accounts', { maxRedirects: 0 });
  test.skip(list.status() !== 200, 'the reseller could not be made, resellers need Enterprise');
  created = true;
  csrf = token(await list.text());
  expect(csrf).not.toBe('');

  expect(await (await session.get('/backups/accounts?output=json')).json()).toEqual([]);
  const form = await (await session.get('/backups/settings')).text();
  expect(form).toContain('Use the administrator');
  expect(form, 'a folder on the server is for the administrator').not.toContain('A folder on this server');
});

test("backups of someone else's account can't be read", async () => {
  test.skip(!created, 'no reseller');
  const base = `/backups/accounts/${PANEL_USER}`;
  for (const url of [base, `${base}?output=json`, `${base}/snapshots`, `${base}/log`, `${base}/stats`, `${base}/files?snapshot=${ID}&path=/html`, `${base}/download?snapshot=${ID}&type=files&item=/html`]) {
    const r = await session!.get(url, { maxRedirects: 0 });
    expect(r.status(), url).not.toBe(200);
  }
});

test("backups of someone else's account can't be changed", async ({ page }) => {
  test.skip(!created, 'no reseller');
  const url = `/backups/accounts/${PANEL_USER}`;
  const before = await (await page.request.get(`${url}?output=json`)).json();
  for (const action of ['enable', 'disable', 'run', 'cancel', 'pause', 'resume', 'prune', 'check', 'unlock', 'reindex']) {
    expect((await post(`${url}/${action}`, {})).status(), action).toBeGreaterThanOrEqual(300);
  }
  expect((await post(`${url}/restore`, { snapshot: ID, type: 'all', items: [], mode: 'exact', confirm: PANEL_USER })).status()).toBeGreaterThanOrEqual(300);
  expect((await post(`${url}/delete`, { snapshot: ID })).status()).toBeGreaterThanOrEqual(300);
  expect((await post('/backups/keys/export', { account: PANEL_USER })).status()).toBeGreaterThanOrEqual(300);

  const after = await (await page.request.get(`${url}?output=json`)).json();
  for (const k of ['enabled', 'paused', 'snapshots', 'last_run']) expect(after[k], k).toEqual(before[k]);
});

test("the administrator's settings stay out of reach", async ({ page }) => {
  test.skip(!created, 'no reseller');
  const mine = await (await page.request.get('/backups/settings?output=json')).json();
  const theirs = await (await session!.get('/backups/settings?output=json')).json();
  expect(theirs.destination?.type || '', 'nothing of the administrator is shown').toBe('');
  const r = await post('/backups/settings', { ...theirs, enabled: true, destination: { type: 'local', values: { LOCAL_PATH: '/var/pw-reseller' } } });
  expect(r.status(), 'a folder on the server').toBe(400);
  expect(await (await page.request.get('/backups/settings?output=json')).json()).toEqual(mine);
});
