import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';
import { panelFetch } from '../lib/panel';
import { listBackups, noBackups, type Backup, type Jobs } from '../lib/backups_v2';

// the Backups pages of an account the server backs up, only looks and downloads, backups_v2_restore.spec.ts restores

let why: string | undefined;
let backups: Backup[] = [];

test.beforeEach(async ({ page }) => {
  why ??= await noBackups(page);
  test.skip(!!why, why);
  backups = await listBackups(page);
});

const rows = (page: Page) => page.locator('a[href^="/backups-v2/"]:visible');
const newest = () => backups.find(b => !b.old)!;

async function openTab(page: Page, id: string, name: string) {
  await page.goto(`/backups-v2/${id}`);
  await page.getByRole('tab', { name }).click();
  await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
}

test('the list has every backup, newest first', async ({ page }) => {
  const times = backups.map(b => Date.parse(b.time));
  expect(times).toEqual([...times].sort((a, b) => b - a));

  await page.goto('/backups-v2');
  await expect(page.getByRole('heading', { name: 'Backups', exact: true, level: 1 })).toBeVisible();
  while (await page.getByRole('button', { name: 'Show more' }).isVisible()) await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows(page)).toHaveCount(backups.length);
  await expect(page.getByText('Incomplete', { exact: true }).filter({ visible: true })).toHaveCount(backups.filter(b => b.incomplete).length);
});

test('the list is filtered by day and type', async ({ page }) => {
  await page.goto('/backups-v2');
  await expect(rows(page).first()).toBeVisible();
  // the day of the browser's own time zone, like the page shows it
  const day = (b: Backup) => page.evaluate(t => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, b.time);
  const days = await Promise.all(backups.map(day));
  const date = page.locator('input[name="backup-date"]');
  await date.fill(days[0]);
  await expect(rows(page)).toHaveCount(Math.min(30, days.filter(d => d === days[0]).length));
  await date.fill('2001-01-01');
  await expect(rows(page)).toHaveCount(0);
  await date.fill('');
  await expect(rows(page)).toHaveCount(Math.min(30, backups.length));

  const old = backups.filter(b => b.old).length;
  const type = page.getByRole('combobox', { name: 'Type' });
  // only there when the account has both kinds
  await expect(type).toBeVisible({ visible: old > 0 && old < backups.length });
  if (!old || old === backups.length) return;
  await type.selectOption({ label: 'Older archive' });
  await expect(rows(page)).toHaveCount(Math.min(30, old));
  await type.selectOption({ label: 'New backups' });
  await expect(rows(page)).toHaveCount(Math.min(30, backups.length - old));
});

test('the restore logs have their own tab', async ({ page }) => {
  const jobs: Jobs = (await panelFetch(page, 'GET', '/backups-v2/jobs')).json;
  const logs = jobs.logs?.length ?? 0;
  await page.goto('/backups-v2');
  const [list, log] = [page.getByRole('tab', { name: /^Backups/ }), page.getByRole('tab', { name: /^Restore logs/ })];
  await expect(list).toHaveAttribute('aria-selected', 'true');
  await expect(log).toContainText(String(logs));
  await log.click();
  await expect(log).toHaveAttribute('aria-selected', 'true');
  await expect(rows(page)).toHaveCount(0);

  // a link can open it directly
  await page.goto('about:blank');
  await page.goto('/backups-v2#logs');
  await expect(log).toHaveAttribute('aria-selected', 'true');
  await list.click();
  await expect(rows(page).first()).toBeVisible();
});

test('a backup opens with a tab for everything in it', async ({ page }) => {
  await page.goto('/backups-v2');
  await page.locator(`a[href="/backups-v2/${newest().id}"]:visible`).first().click();
  await expect(page).toHaveURL(new RegExp(`/backups-v2/${newest().id}`));
  const names: Record<string, string> = { files: 'Files', vhost: 'Domains', database: 'Databases', mailbox: 'Emails', dns: 'DNS zones', crons: 'Cron jobs' };
  await expect(page.getByRole('tab')).toHaveCount(newest().has.length);
  for (const kind of newest().has) await expect(page.getByRole('tab', { name: names[kind] })).toBeVisible();
  await page.getByRole('link', { name: 'Backups', exact: true }).last().click();
  await expect(page).toHaveURL(/\/backups-v2$/);
});

test('files are browsed and downloaded', async ({ page }) => {
  test.skip(!newest().has.includes('files'), 'no files in the newest backup');
  const { id } = newest();
  const top = await panelFetch(page, 'GET', `/backups-v2/${id}/files?path=`);
  expect(top.status, top.text).toBe(200);
  await openTab(page, id, 'Files');
  const folder = page.getByRole('navigation', { name: 'Folder' });

  const dir = top.json.dirs?.[0]?.name;
  test.skip(!dir, 'no folders in the newest backup');
  await page.getByRole('button', { name: dir, exact: true }).click();
  await expect(folder).toContainText(dir);
  const inside = await panelFetch(page, 'GET', `/backups-v2/${id}/files?path=${encodeURIComponent('/' + dir)}`);
  expect(inside.status, inside.text).toBe(200);
  for (const f of (inside.json.files ?? []).slice(0, 3)) await expect(page.getByRole('checkbox', { name: f.name, exact: true })).toBeVisible();

  await folder.getByRole('button', { name: 'Website files' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `Download ${dir}`, exact: true }).click()]);
  expect(file.suggestedFilename()).toMatch(/\.tar\.gz$/);
  // gzip starts with these two bytes
  expect(fs.readFileSync(await file.path()).subarray(0, 2).toString('hex')).toBe('1f8b');
});

test('the restore dialog explains both ways and deleting needs a second yes', async ({ page }) => {
  test.skip(!newest().has.includes('files'), 'no files in the newest backup');
  let sent = 0;
  // nothing may really be restored here
  await page.route('**/restore', r => { sent++; return r.abort(); });
  await openTab(page, newest().id, 'Files');
  await expect(page.getByRole('button', { name: 'Restore selected' })).toBeDisabled();
  await page.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Restore selected' }).click();

  const dialog = page.getByRole('dialog', { name: 'Restore selected' });
  await expect(dialog.getByRole('radio', { name: /Overwrite, newer files stay/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /Make it exactly as it was/ }).check();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Delete newer files?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete and restore' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Delete and restore' })).toBeHidden();
  expect(sent, 'nothing is sent before the second yes').toBe(0);
});

test('requests for things outside of the backup are refused', async ({ page }) => {
  const { id } = newest();
  const restore = (body: Record<string, string | string[]>, backup = id) => panelFetch(page, 'POST', `/backups-v2/${backup}/restore`, body, { form: true });
  const download = (body: Record<string, string>) => panelFetch(page, 'POST', `/backups-v2/${id}/download`, body, { form: true });

  for (const path of ['../../etc', '/../../etc/passwd', '/a\nb']) {
    const r = await panelFetch(page, 'GET', `/backups-v2/${id}/files?path=${encodeURIComponent(path)}`);
    expect([400, 404], `browse ${path}`).toContain(r.status);
    expect([400, 404], `restore ${path}`).toContain((await restore({ kind: 'files', items: path })).status);
    expect([400, 404], `download ${path}`).toContain((await download({ kind: 'files', item: path })).status);
  }
  const wrong: Record<string, string | string[]>[] = [
    {}, { kind: 'passwords', items: 'x' }, { kind: 'files' }, { kind: 'files', items: '/', mode: 'delete' },
    { kind: 'database', items: 'mysql:mysql' }, { kind: 'database', items: '--account=example' }, { kind: 'database', items: 'mysql:pw_not_there' },
    { kind: 'mailbox', items: 'not-there@example.com' }, { kind: 'mailbox', items: '../x@example.com' },
    { kind: 'dns', items: 'not-there.example.net' }, { kind: 'vhost', items: '../../etc/passwd' },
  ];
  for (const body of wrong) {
    const r = await restore(body);
    expect(r.status, JSON.stringify(body)).toBe(400);
    // refused because of the name, not because it never arrived
    if (body.items && body.kind !== 'passwords' && !body.mode) expect(r.json.error, JSON.stringify(body)).not.toBe('Nothing selected.');
  }
  for (const backup of ['0000000000000000000000000000000000000000000000000000000000000000', '--account=example', 'example-2020-01-01T00-00-00.tar.gz']) {
    const r = await restore({ kind: 'all' }, backup);
    expect([400, 404], backup).toContain(r.status);
  }
  expect((await panelFetch(page, 'POST', '/backups-v2/jobs/cancel', { id: 'nope' }, { form: true })).status).toBe(404);
});

test('the destination and its login are never shown', async ({ page }) => {
  for (const url of ['/backups-v2', '/backups-v2/list', '/backups-v2/jobs', `/backups-v2/${newest().id}`]) {
    const r = await panelFetch(page, 'GET', url);
    expect(r.status, url).toBe(200);
    expect(r.text, url).not.toMatch(/openpanel-e2e-backups|LOCAL_PATH|RESTIC_|SSH_IDENTITY|AWS_|"destination"/);
  }
});

test('the pages fit a phone', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of ['/backups-v2', ...newest().has.map(k => `/backups-v2/${newest().id}?tab=${k}`)]) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${url} is wider than the screen`).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});
