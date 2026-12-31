import { test, expect } from '@playwright/test';
import { apiClient, panelFetch } from '../lib/panel';

// the panel theme a user picks (allow_user_theme=yes), serial since it changes the look of every page of the account

test.describe.configure({ mode: 'serial' });

let allowed = false;
let themes: { folder: string; name: string }[] = [];
let original = 'default';

test.beforeAll(async () => {
  const api = await apiClient();
  const res = await api.get('/api/account/theme');
  expect(res.status()).toBe(200);
  const body = await res.json();
  allowed = body.allowed;
  themes = body.themes;
  original = body.theme || 'default';
  await api.dispose();
});

test.afterAll(async () => {
  if (!allowed) return;
  const api = await apiClient();
  await api.put('/api/account/theme', { data: { theme: original } });
  await api.dispose();
});

test('api lists the installed themes', async () => {
  expect(Array.isArray(themes)).toBe(true);
  expect(typeof allowed).toBe('boolean');
  if (allowed) expect(themes.map(t => t.folder)).toContain(original);
});

test('switching off refuses a change', async ({ page }) => {
  test.skip(allowed, 'theme switching is on, covered by the next tests');
  const r = await panelFetch(page, 'POST', '/account/theme', { theme: 'default' }, { form: true });
  expect(r.status).toBe(403);
  const shot = await page.request.get('/account/theme/screenshot/default', { maxRedirects: 0, failOnStatusCode: false });
  expect(shot.status()).toBe(404);
});

test('pick a theme from the footer menu and go back', async ({ page }) => {
  test.skip(!allowed || themes.length < 2, 'needs allow_user_theme=yes and two themes');
  const other = themes.find(t => t.folder !== original)!;

  await page.goto('/account');
  const select = page.locator('#user-theme-select');
  await expect(select).toBeAttached();
  await expect(select).toHaveValue(original);
  // the select is inside the user menu, submitting its form is what onchange does
  await select.evaluate((el: HTMLSelectElement, v) => { el.value = v; el.form!.submit(); }, other.folder);
  await page.waitForURL(/\/account/);
  await expect(page.getByText('Theme changed.').first()).toBeVisible();
  await expect(page.locator('#user-theme-select')).toHaveValue(other.folder);

  const api = await apiClient();
  expect((await (await api.get('/api/account/theme')).json()).theme).toBe(other.folder);
  await api.dispose();

  // back the way the setup wizard does it, which stays open and wants no redirect and no message on the next page
  const back = await panelFetch(page, 'POST', '/account/theme?output=json', { theme: original }, { form: true });
  expect(back.status).toBe(200);
  expect(back.redirected).toBe(false);
  expect(back.json).toEqual({ theme: original });
  await page.goto('/account');
  await expect(page.locator('#user-theme-select')).toHaveValue(original);
});

test('the dashboard the setup wizard shows behind itself has no wizard or tour', async ({ page }) => {
  await page.goto('/dashboard?preview=1');
  await expect(page.locator('main').first()).toBeVisible();
  await expect(page.locator('.ob, .driver-popover')).toHaveCount(0);
  // the wizard loads it in a frame, so the page has to allow its own origin
  const frame = await page.request.get('/dashboard?preview=1');
  expect(frame.status()).toBe(200);
  expect((frame.headers()['x-frame-options'] || 'SAMEORIGIN').toUpperCase()).toBe('SAMEORIGIN');
});

test('unknown or made up theme names are refused', async ({ page }) => {
  test.skip(!allowed, 'theme switching is off');
  for (const bad of ['no-such-theme', '../../etc', '', '/etc/passwd']) {
    const r = await panelFetch(page, 'POST', '/account/theme', { theme: bad }, { form: true });
    expect(r.status, `theme=${bad}`).toBe(400);
  }
  const api = await apiClient();
  const res = await api.put('/api/account/theme', { data: { theme: '../x' } });
  expect(res.status()).toBe(400);
  expect((await (await api.get('/api/account/theme')).json()).theme).toBe(original);
  await api.dispose();
});

test('theme screenshots', async ({ page }) => {
  test.skip(!allowed, 'theme switching is off');
  await page.goto('/dashboard');
  const def = await page.request.get('/account/theme/screenshot/default', { maxRedirects: 0, failOnStatusCode: false });
  expect(def.status()).toBe(302);
  expect(def.headers()['location']).toContain('default-theme');

  for (const bad of ['no-such-theme', '..', '%2E%2E%2F%2E%2E%2Fetc']) {
    const r = await page.request.get(`/account/theme/screenshot/${bad}`, { maxRedirects: 0, failOnStatusCode: false });
    expect(r.status(), bad).toBe(404);
  }
});

test('theme change is in the activity log', async ({ page }) => {
  test.skip(!allowed || themes.length < 2, 'no theme change made');
  await page.goto('/account/activity');
  await expect(page.locator('body')).toContainText(/changed theme to/);
});
