import { test, expect } from '@playwright/test';
import { createUser, deleteUser } from '../op-settings';

// An opened notification says who did it and what to do next, and asks once how it is now

const stamp = Date.now() % 100000;
const USER = `pwnd${stamp}`;

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  await deleteUser(await ctx.newPage(), USER);
  await ctx.close();
});

test('a new account says who created it, from where, and has steps', async ({ page }) => {
  test.setTimeout(360_000);
  await createUser(page, USER);
  const row = page.locator('article', { has: page.getByRole('heading', { name: new RegExp(`User account '${USER}' created`) }) });
  await expect(async () => {
    await page.goto(`/notifications?q=${USER}`);
    await expect(row).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  await expect(row.locator('[data-who]')).toHaveText(/^\S+ · (OpenAdmin|API) · [0-9a-f.:]+$/);
  await row.getByText('More about this').click();
  const link = row.getByRole('link', { name: 'Open the account' });
  await expect(link).toHaveAttribute('href', `/users/${USER}`);

  // the page never gets wider than the phone
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('links in the steps open and the state is asked only for the open one', async ({ page }) => {
  let asked = 0;
  await page.route('**/notifications/now/**', (r) => {
    asked++;
    return r.fulfill({ json: { lines: [{ name: '<b>x</b>', text: '<img src=x>', tone: 'bad' }], log: '<script>1</script>' } });
  });
  await page.goto('/notifications');
  const boxes = page.locator('[data-now]');
  test.skip((await boxes.count()) === 0, 'no notification with a state to check on this server');
  await page.waitForTimeout(1500);
  expect(asked).toBeLessThanOrEqual(1);

  // text from the server stays text
  const n = await page.locator('article', { has: boxes }).first().getAttribute('data-n');
  await page.locator(`tr[data-n="${n}"] .nt-title`).click();
  const out = page.locator(`article[data-n="${n}"] [data-now-out]`);
  await expect(out).toContainText('<img src=x>');
  await expect(out).toContainText('<script>1</script>');
  await expect(out.locator('img, script')).toHaveCount(0);

  const hrefs = await page.locator('.nt-help a[href^="/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')!.split('#')[0]))]);
  for (const href of hrefs.filter((h) => !/^\/(users|domains)\//.test(h)).slice(0, 12)) {
    expect((await page.request.get(href)).status(), href).toBeLessThan(400);
  }
});

test('the state of a missing notification is refused', async ({ page }) => {
  expect((await page.request.get('/notifications/now/999999')).status()).toBe(404);
});
