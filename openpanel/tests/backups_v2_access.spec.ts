import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { saveLogin } from '../helpers';
import { panelFetch } from './lib/panel';
import { listBackups } from './lib/backups_v2';

// who doesn't get the server's backups: an account they aren't on for, and the kinds of data a plan doesn't have
// backups are on for the second account only, BACKUPS_V2_LIMITED_USERNAME is a third one e2e-baseline.sh makes,
// backed up with a database in it and then moved to a plan without databases and emails

test.describe.configure({ timeout: 120_000 });

const LIMITED = process.env.BACKUPS_V2_LIMITED_USERNAME ?? '';
const link = (page: Page) => page.locator('a[href^="/backups-v2"]');
const ID = '0'.repeat(64);

async function loggedIn<T>(browser: Browser, username: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `op-bk2-${process.env.TEST_RUN_ID}.json`);
  await saveLogin(browser, 'modern', file, { username, password: process.env.PANEL_PASSWORD! });
  const context = await browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: file });
  fs.rmSync(file, { force: true });
  try { return await fn(await context.newPage()); } finally { await context.close(); }
}

test('an account without backups has no menu item and no page', async ({ page }) => {
  await page.goto('/dashboard');
  const list = await panelFetch(page, 'GET', '/backups-v2/list');
  test.skip(list.status === 404, 'this server has no backups_v2');
  test.skip(list.status === 200, 'backups are on for this account');
  expect(list.status).toBe(403);
  await expect(link(page)).toHaveCount(0);

  const direct = await page.goto('/backups-v2');
  expect(direct?.status() === 403 || /\/dashboard/.test(page.url()), `/backups-v2 answered ${direct?.status()}`).toBe(true);
  for (const url of ['/backups-v2/jobs', `/backups-v2/${ID}`, `/backups-v2/${ID}/files?path=`]) {
    expect((await panelFetch(page, 'GET', url)).status, url).toBe(403);
  }
  for (const url of [`/backups-v2/${ID}/restore`, `/backups-v2/${ID}/download`, '/backups-v2/jobs/cancel', '/backups-v2/older/refresh']) {
    expect((await panelFetch(page, 'POST', url, { kind: 'all' }, { form: true })).status, url).toBe(403);
  }
});

test('a plan without databases and emails neither shows nor restores them', async ({ browser }) => {
  test.skip(!LIMITED, 'BACKUPS_V2_LIMITED_USERNAME is not set, run e2e-baseline.sh on the server');
  await loggedIn(browser, LIMITED, async page => {
    await page.goto('/dashboard');
    await expect(link(page).first()).toBeAttached();
    const [b] = await listBackups(page);
    expect(b, 'the account has a backup').toBeTruthy();
    expect(b.has).toContain('files');
    for (const kind of ['database', 'mailbox']) expect(b.has).not.toContain(kind);

    await page.goto(`/backups-v2/${b.id}`);
    await expect(page.getByRole('tab', { name: 'Files' })).toBeVisible();
    for (const name of ['Databases', 'Emails']) await expect(page.getByRole('tab', { name })).toHaveCount(0);
    expect(await page.content(), 'the name of the database is not in the page either').not.toContain('pwbkhidden');

    for (const [kind, item] of [['database', 'mysql:pwbkhidden'], ['mailbox', 'info@example.com']]) {
      const restore = await panelFetch(page, 'POST', `/backups-v2/${b.id}/restore`, { kind, items: item }, { form: true });
      expect(restore.status, `restore ${kind}`).toBe(403);
      const download = await panelFetch(page, 'POST', `/backups-v2/${b.id}/download`, { kind, item }, { form: true });
      expect(download.status, `download ${kind}`).toBe(403);
    }
    const jobs = await panelFetch(page, 'GET', '/backups-v2/jobs');
    expect(jobs.json.queue ?? []).toEqual([]);
  });
});
