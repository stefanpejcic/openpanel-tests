import { test, expect } from '@playwright/test';
import { createUser, deleteUser } from '../op-settings';

// Notifications: one alert of the spec's own is snoozed, unsnoozed and deleted from its menu,
// bad durations and line numbers are refused

const stamp = Date.now() % 100000;
const USER = `pwnt${stamp}`;
const TITLE = `User account '${USER}' created`;

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  await deleteUser(await ctx.newPage(), USER);
  await ctx.close();
});

test('an alert is snoozed, unsnoozed and deleted from its menu', async ({ page }) => {
  test.setTimeout(360_000);
  await createUser(page, USER);
  const list = `/notifications?q=${USER}`;
  // the menu and the buttons are on the opened notification, not in the list on the left
  const row = page.locator('article', { has: page.getByRole('heading', { name: TITLE, exact: true }) });
  // opens it, the list may start with another one about the same account
  const show = async () => {
    await page.goto(list);
    await page.locator('tr[data-n] .nt-title').getByText(TITLE, { exact: true }).first().click({ timeout: 3_000 });
  };
  await expect(async () => {
    await show();
    await expect(row).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  await row.locator(`summary[aria-label="More actions for ${TITLE}"]`).click();
  await row.getByRole('menuitem', { name: '10m' }).click();
  await expect(page.getByText('This alert type is snoozed.').first()).toBeVisible();
  await show();
  const unsnooze = row.getByRole('button', { name: /^Snoozed until .+, unsnooze$/ });
  await expect(unsnooze).toBeVisible();

  await unsnooze.click();
  await expect(page.getByText('Alert unsnoozed.').first()).toBeVisible();
  await show();
  await expect(row.getByRole('button', { name: /unsnooze$/ })).toHaveCount(0);

  await row.locator(`summary[aria-label="More actions for ${TITLE}"]`).click();
  // the first click only asks, the second one deletes, and leaving the page before the answer would cancel it
  await row.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const deleted = page.waitForResponse(r => r.url().includes('/notifications/delete/') && r.request().method() === 'POST', { timeout: 15_000 });
  await row.getByRole('menuitem', { name: 'Click again to delete' }).click();
  expect((await deleted).status()).toBeLessThan(400);
  await page.goto(list);
  await expect(row).toHaveCount(0);
});

test('a bad snooze duration or line number is refused', async ({ page }) => {
  await page.goto('/notifications');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const headers = { Referer: page.url() };
  test.skip(await page.locator('form[action^="/notifications/snooze/"]').count() === 0, 'no notifications to snooze');

  const r = await page.request.post('/notifications/snooze/1', { form: { csrf_token: csrf, duration: '99y' }, headers, maxRedirects: 0 });
  expect(r.status()).toBeLessThan(400);
  await page.goto('/notifications');
  await expect(page.getByText('Invalid snooze duration.').first()).toBeVisible();

  for (const path of ['/notifications/snooze/0', '/notifications/unsnooze/999999', '/notifications/delete/999999', '/notifications/delete/-1']) {
    const res = await page.request.post(path, { form: { csrf_token: csrf, duration: '10m' }, headers, maxRedirects: 0 });
    expect(res.status(), path).toBe(400);
  }
});

test('block IP takes only an IP the notification reported', async ({ page }) => {
  await page.goto('/notifications');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const headers = { Referer: page.url() };

  // no such notification, nothing reaches the firewall
  for (const line of ['0', '-1', '999999']) {
    const res = await page.request.post(`/notifications/block_ip/${line}`, { form: { csrf_token: csrf, ip: '203.0.113.99' }, headers, maxRedirects: 0 });
    expect(res.status(), line).toBe(400);
  }

  test.skip(await page.locator('article').count() === 0, 'no notifications');
  // a private IP is refused whatever the notification is
  const res = await page.request.post('/notifications/block_ip/1', { form: { csrf_token: csrf, ip: '10.0.0.5' }, headers, maxRedirects: 0 });
  expect(res.status()).toBeLessThan(400);
  await page.goto('/notifications');
  await expect(page.getByText("This IP can't be blocked from here.").first()).toBeVisible();
});
