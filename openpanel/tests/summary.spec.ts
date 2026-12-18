import { test, expect } from '@playwright/test';
import { apiClient, panelFetch } from './lib/panel';
import { withLock } from '../helpers';

// the daily summary (/summary); the email switch rewrites the account's notifications file, which notifications.spec.ts
// saves too, so both write it under the shared 'notifications' lock

test.describe.configure({ mode: 'serial' });

let dates: string[] = [];
let emailWas = false;
let emailAvailable = false;

test.beforeAll(async () => {
  const api = await apiClient();
  const res = await api.get('/api/summary');
  if (res.status() === 403) return;
  expect(res.status()).toBe(200);
  const body = await res.json();
  dates = body.dates;
  emailWas = body.email;
  emailAvailable = body.email_available;
  await api.dispose();
});

test.afterAll(async () => {
  if (!emailAvailable) return;
  const api = await apiClient();
  await withLock('notifications', () => api.put('/api/summary/email', { data: { enabled: emailWas } }));
  await api.dispose();
});

test('summary page loads the newest day or the empty state', async ({ page }) => {
  const res = await page.goto('/summary');
  test.skip(res?.status() === 403 || !/\/summary/.test(page.url()), 'summary is not on this plan');
  expect(res?.ok()).toBeTruthy();
  if (dates.length) {
    await expect(page.locator('#summary-checks-title')).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { name: 'Daily summary' })).toBeVisible();
  }
});

test('each saved day opens by its date, the api agrees', async ({ page }) => {
  test.skip(!dates.length, 'no summary saved yet on this account');
  const api = await apiClient();
  for (const d of dates.slice(0, 3)) {
    const res = await page.goto(`/summary/${d}`);
    expect(res?.status(), d).toBe(200);
    await expect(page.locator('#summary-checks-title')).toBeVisible();
    // ?date= is what the day picker uses
    expect((await page.goto(`/summary?date=${d}`))?.status()).toBe(200);

    const day = await api.get(`/api/summary/${d}`);
    expect(day.status()).toBe(200);
    expect(await day.json()).toBeTruthy();
  }
  const latest = await api.get('/api/summary/latest');
  expect(latest.status()).toBe(200);
  await api.dispose();
});

test('a day without a summary or a made up date is a 404', async ({ page }) => {
  for (const d of ['1999-01-01', 'not-a-date', '..%2F..%2Fetc%2Fpasswd', '2026-13-45']) {
    const res = await page.request.get(`/summary/${d}`, { failOnStatusCode: false });
    expect(res.status(), d).toBe(404);
    expect(await res.text()).not.toContain('root:x:0:0');
  }
  const api = await apiClient();
  for (const d of ['1999-01-01', '..%2F..%2Fetc']) {
    expect((await api.get(`/api/summary/${d}`)).status(), d).toBe(404);
  }
  await api.dispose();
});

test('latest.json for the dashboard toast', async ({ page }) => {
  await page.goto('/dashboard');
  const r = await panelFetch(page, 'GET', '/summary/latest.json');
  expect(r.status).toBe(200);
  expect(typeof r.json.found).toBe('boolean');
  if (r.json.found) {
    expect(r.json.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.json.url).toBe(`/summary/${r.json.date}`);
    expect(typeof r.json.attention).toBe('number');
  }
});

test('turn the summary email on and off', async ({ page }) => {
  test.skip(!emailAvailable, 'email notifications are not on this plan');
  await withLock('notifications', async () => {
  const on = await panelFetch(page, 'POST', '/summary/email', { on: '1' }, { form: true });
  expect(on.status, on.text).toBe(200);
  expect(on.json.on).toBe(true);
  const api = await apiClient();
  expect((await (await api.get('/api/summary')).json()).email).toBe(true);

  const off = await panelFetch(page, 'POST', '/summary/email', { on: '0' }, { form: true });
  expect(off.json.on).toBe(false);
  expect((await (await api.get('/api/summary')).json()).email).toBe(false);

  // only 0 or 1
  const bad = await panelFetch(page, 'POST', '/summary/email', { on: 'yes' }, { form: true });
  expect(bad.status).toBe(400);
  expect((await api.put('/api/summary/email', { data: {} })).status()).toBe(400);

  const viaApi = await api.put('/api/summary/email', { data: { enabled: true } });
  expect(viaApi.status()).toBe(200);
  expect((await viaApi.json()).on).toBe(true);
  await api.dispose();
  });

  await page.goto('/account/activity');
  await expect(page.locator('body')).toContainText(/turned (on|off) daily summary emails/);
});
