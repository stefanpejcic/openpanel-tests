import { test, expect, type Page } from '@playwright/test';
import { clickAndConfirm } from '../../helpers';
import { panelFetch, runId } from '../lib/panel';

// the panel, phpMyAdmin and Gavran log in as root with the saved password, so after a change all of them must still get in

const DB = `rootpw_${runId()}`;

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

const change = (page: Page, password: string) => page.evaluate(async password => {
  const r = await fetch('/mysql/root-password', { method: 'POST', headers: { Accept: 'application/json', 'X-CSRF-Token': (window as any).csrf_token }, body: new URLSearchParams({ password }) });
  return { status: r.status, body: await r.json() };
}, password);
const answers = (page: Page) => page.request.get('/mysql/info', { maxRedirects: 0 }).then(r => r.status(), () => 0);
// the list is empty and /mysql/info redirects when the panel can't log in
const databases = async (page: Page) => (await page.request.get('/mysql')).text();

test('a password that is weak or would break the config files is refused', async ({ page }) => {
  await page.goto('/mysql');
  await expect.poll(() => answers(page), { timeout: 120_000, intervals: [2000] }).toBe(200);
  await page.goto('/mysql/root-password');
  for (const bad of ['', 'short1A', 'aaaaaaaaaa', 'Strong-Pass#1234', 'Strong "Pass" 1234', 'Strong$Pass1234x', 'Str0ng\nPass1234x', 'x'.repeat(31)]) {
    const r = await change(page, bad);
    expect(r.status, JSON.stringify(bad)).toBe(400);
    expect(r.body.error).toBeTruthy();
  }
  expect(await answers(page), 'the old password still works').toBe(200);
});

test('after a change the panel still works with the databases', async ({ page }) => {
  await page.goto('/mysql/root-password');
  const password = `Nova-${runId()}-${Date.now().toString(36)}-Lz`;
  await page.locator('#password').fill(password);
  await clickAndConfirm(page, () => page.locator('form[action="/mysql/root-password"] button[type="submit"]').click());
  await expect(page.getByText('Successfully changed root password.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(password)).toBeVisible();
  // shown once
  await page.reload();
  expect(await page.content()).not.toContain(password);

  expect(await answers(page)).toBe(200);
  await page.goto('/mysql/new');
  await page.getByRole('textbox', { name: 'Database Name' }).fill(DB);
  await page.getByRole('button', { name: 'Create Database' }).click();
  await expect(page.locator('#dbCreated')).toContainText(DB);
  expect(await databases(page)).toContain(DB);
});

test('Gavran logs in with the new password', async ({ page }) => {
  const link = await page.request.get('/mysql/gavran', { maxRedirects: 0 });
  test.skip(link.status() !== 302 || !(link.headers().location ?? '').startsWith('/gavran/'), 'gavran is not on this plan');
  const res = await page.goto('/gavran/mysql/');
  expect(res?.status()).toBe(200);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.locator('body')).toContainText(DB);
});

test('the test database is removed', async ({ page }) => {
  await page.goto('/mysql');
  const r = await panelFetch(page, 'POST', '/mysql/bulk', { action: 'delete', items: [DB] });
  expect(r.json?.results?.[0]?.ok, r.text).toBe(true);
  expect(await databases(page)).not.toContain(`value="${DB}"`);
});
