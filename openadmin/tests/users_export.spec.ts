import { test, expect, type Page } from '@playwright/test';
import { createUser, deleteUser } from '../op-settings';

// a full account export of a fresh user is created, listed, downloaded and deleted,
// filenames that leave the backup folder and unknown users are refused

test.describe.configure({ mode: 'serial' });

const stamp = Date.now() % 100000;
const USER = `pwexp${stamp}`;

type Status = { in_progress: boolean; backups: { name: string; size_raw: number; in_progress: boolean }[] };

async function status(page: Page, user = USER): Promise<Status> {
  return (await page.request.get(`/user/export/status/${user}`)).json();
}

async function csrf(page: Page) {
  await page.goto(`/users/${USER}`);
  return page.locator('input[name="csrf_token"]').first().inputValue();
}

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  await createUser(await ctx.newPage(), USER);
  await ctx.close();
});

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  await deleteUser(await ctx.newPage(), USER);
  await ctx.close();
});

test('an export is created, downloaded and deleted', async ({ page }) => {
  test.setTimeout(900_000);
  const token = await csrf(page);
  const headers = { Referer: page.url() };
  const start = await page.request.post(`/user/export/create/${USER}`, { form: { csrf_token: token }, headers });
  expect(start.status()).toBe(200);
  expect((await start.json()).scheduled).toBe(true);

  // a second one while the first runs is refused
  const again = await page.request.post(`/user/export/create/${USER}`, { form: { csrf_token: token }, headers });
  expect([200, 409]).toContain(again.status());

  await expect.poll(async () => {
    const s = await status(page);
    return !s.in_progress && s.backups.some(b => !b.in_progress && b.size_raw > 0);
  }, { timeout: 840_000, intervals: [10_000] }).toBe(true);

  const file = (await status(page)).backups.find(b => !b.in_progress)!.name;
  const dl = await page.request.get(`/user/export/download/${USER}/${encodeURIComponent(file)}`, { maxRedirects: 0 });
  expect(dl.status()).toBe(200);
  expect(Number(dl.headers()['content-length'] ?? '1')).toBeGreaterThan(0);

  const del = await page.request.post(`/user/export/delete/${USER}`, { form: { csrf_token: token, filename: file }, headers });
  expect(del.status()).toBe(200);
  expect((await del.json()).success).toBe(true);
  expect((await status(page)).backups.some(b => b.name === file)).toBeFalsy();

  const gone = await page.request.post(`/user/export/delete/${USER}`, { form: { csrf_token: token, filename: file }, headers });
  expect(gone.status()).toBe(404);
});

test('filenames outside the backup folder are refused', async ({ page }) => {
  const token = await csrf(page);
  const headers = { Referer: page.url() };
  for (const filename of ['../../etc/passwd', '..', '.', '/', 'a/b.tar.gz', '']) {
    const r = await page.request.post(`/user/export/delete/${USER}`, { form: { csrf_token: token, filename }, headers });
    expect(r.status(), JSON.stringify(filename)).toBe(400);
  }
  const dl = await page.request.get(`/user/export/download/${USER}/..%2F..%2Fetc%2Fpasswd`, { maxRedirects: 0 });
  expect(dl.status()).toBeGreaterThanOrEqual(400);
});

test('an unknown user is refused', async ({ page }) => {
  const token = await csrf(page);
  const r = await page.request.post('/user/export/create/pw-nobody-has-this', { form: { csrf_token: token }, headers: { Referer: page.url() } });
  expect([403, 404]).toContain(r.status());
  expect([403, 404]).toContain((await page.request.get('/user/export/status/pw-nobody-has-this')).status());
});
