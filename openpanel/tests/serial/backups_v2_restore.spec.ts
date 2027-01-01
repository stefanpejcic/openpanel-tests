import { test, expect, type APIRequestContext } from '@playwright/test';
import { SERIAL_DOMAIN, ensureDomains, panelAccount } from '../../helpers';
import { apiClient } from '../lib/panel';
import { imap, jobDone, noBackups, type Backup, type Jobs } from '../lib/backups_v2';

// real restores from a backup the server made on its own, every one is checked by reading the data back
// the user can't start a backup, so the specs wait for the next one of the schedule (every 10 minutes, e2e-baseline.sh sets it)

const id = Math.random().toString(36).slice(2, 8);
const DOMAIN = SERIAL_DOMAIN;
const DIR = `pwbk-${id}`;
const [A, B, LATER] = [`${DIR}/a.txt`, `${DIR}/b.txt`, `${DIR}/later.txt`];
const DB = `pwbk${id}`;
const BOX = `pwbk${id}@${DOMAIN}`;
const PASS = `Pw-${id}-Test-2027!`;
const TXT = `pwbk-${id}`;
const CRON = { schedule: '0 0 3 1 1 *', command: `echo pwbk-${id}`, container: '', comment: `pwbk${id}` };
const LATER_CRON = { ...CRON, command: `echo later-${id}`, comment: `pwbklater${id}` };

let api: APIRequestContext;
let why: string | undefined;
let backup: Backup | undefined;
let hasMail = false;

test.describe.configure({ mode: 'serial', timeout: 10 * 60_000 });

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(10 * 60_000);
  api = await apiClient();
  const page = await browser.newPage(testInfo.project.use as any);
  why = await noBackups(page);
  await page.close();
  if (!why) await ensureDomains(browser, testInfo, DOMAIN);
});
test.beforeEach(() => test.skip(!!why, why));

test.afterAll(async () => {
  test.setTimeout(3 * 60_000);
  if (!api) return;
  if (!why) {
    // a restore that still waits would bring the data back after it's deleted
    const jobs: Jobs = await (await api.get('/api/backups-v2/jobs')).json();
    for (const j of jobs.queue ?? []) await api.post('/api/backups-v2/jobs/cancel', { data: { id: j.id } });
    await api.delete('/api/file-manager/delete?' + new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' }));
    await api.delete(`/api/mysql/databases/${DB}`);
    await api.delete(`/api/emails/${BOX}`);
    await deleteRecord();
    for (const c of [CRON, LATER_CRON]) await api.delete('/api/crons', { data: c });
  }
  await api.dispose();
});

async function write(path: string, content: string) {
  const res = await api.put(`/api/file-manager/edit-file/${path}`, { data: { content } });
  expect(res.status(), await res.text()).toBe(200);
}

async function read(path: string): Promise<string | null> {
  const [dir, name] = path.split('/');
  const res = await api.get(`/api/file-manager/download-file/${name}?path_param=${dir}`);
  return res.ok() ? res.text() : null;
}

async function sql(text: string) {
  const res = await api.post(`/api/mysql/databases/${DB}/import`, { multipart: { file: { name: 'pwbk.sql', mimeType: 'application/sql', buffer: Buffer.from(text) } }, timeout: 120_000 });
  expect(res.ok(), await res.text()).toBe(true);
}

async function dump(): Promise<string> {
  const res = await api.get(`/api/mysql/databases/${DB}/export?format=sql`, { timeout: 120_000 });
  expect(res.status()).toBe(200);
  return res.text();
}

const zone = async () => (await api.get(`/api/dns/${DOMAIN}/raw`)).text();

async function deleteRecord() {
  const res = await api.get(`/api/dns/${DOMAIN}`);
  if (!res.ok()) return;
  const rec = (await res.json()).records?.find((r: { line?: string }) => r.line?.includes(TXT));
  if (rec) await api.delete(`/api/dns/${DOMAIN}/records/${rec.line_number}`);
}

const crons = async () => (await api.get('/api/crons')).text();
const inbox = async () => (await imap(BOX, PASS, [`SEARCH SUBJECT "${TXT}"`]))[0].match(/^\* SEARCH(.*)$/m)?.[1].trim() ?? '';

async function queue(data: { kind: string; items?: string[]; mode?: string }): Promise<string> {
  const res = await api.post(`/api/backups-v2/${backup!.id}/restore`, { data });
  expect(res.status(), await res.text()).toBe(202);
  const { ids } = await res.json();
  expect(ids).toHaveLength(1);
  return ids[0];
}

async function restore(data: { kind: string; items?: string[]; mode?: string }) {
  const job = await jobDone(api, await queue(data));
  expect(job.status, job.message).toBe('done');
}

test('1. data to back up', async () => {
  const folder = await api.post('/api/file-manager/new-directory', { data: { path: '', foldername: DIR } });
  expect(folder.ok(), await folder.text()).toBe(true);
  await write(A, 'a from the backup');
  await write(B, 'b from the backup');

  // on a new account the first database starts the mysql container
  const db = await api.post('/api/mysql/databases', { data: { name: DB }, timeout: 4 * 60_000 });
  expect([200, 201], await db.text()).toContain(db.status());
  await sql("CREATE TABLE notes (body VARCHAR(50)); INSERT INTO notes VALUES ('row-from-the-backup');");

  const rec = await api.post(`/api/dns/${DOMAIN}/records`, { data: { name: TXT, type: 'TXT', record: TXT, ttl: 3600 } });
  expect(rec.status(), await rec.text()).toBe(201);

  const { containers } = await (await api.get('/api/crons')).json();
  CRON.container = containers.find((c: string) => c.startsWith('php-fpm')) ?? containers[0];
  LATER_CRON.container = CRON.container;
  const cron = await api.post('/api/crons', { data: CRON });
  expect(cron.status(), await cron.text()).toBe(201);

  const box = await api.post('/api/emails', { data: { domain: DOMAIN, username: BOX.split('@')[0], password: PASS, send_welcome: false }, timeout: 120_000 });
  expect(box.status(), await box.text()).toBe(201);
  // the mail server reads the new mailbox a moment later
  await expect(async () => {
    await imap(BOX, PASS, [{ append: `From: pw@example.com\r\nSubject: ${TXT}\r\n\r\nfrom the backup` }]);
  }).toPass({ timeout: 90_000, intervals: [5_000] });
  expect(await inbox()).not.toBe('');
  hasMail = true;
});

test('2. the server backs it up on its own', async () => {
  test.setTimeout(35 * 60_000);
  let last = '';
  await expect.poll(async () => {
    const res = await api.get('/api/backups-v2');
    expect(res.status()).toBe(200);
    const { backups } = await res.json();
    last = (backups as Backup[]).slice(0, 2).map(b => `${b.time} ${b.incomplete ? 'incomplete' : ''}`).join(', ');
    for (const b of (backups as Backup[]).filter(b => !b.old && !b.incomplete).slice(0, 3)) {
      const open = await api.get(`/api/backups-v2/${b.id}`);
      if (!open.ok()) continue;
      const d = await open.json();
      const names = (list: { name: string }[] | null) => (list ?? []).map(x => x.name);
      if (!names(d.databases).includes(DB) || !names(d.mailboxes).includes(BOX)) continue;
      // the files are read first, so look for them too
      const files = await api.get(`/api/backups-v2/${b.id}/files?path=${encodeURIComponent('/' + DIR)}`);
      if (files.ok() && (await files.text()).includes('b.txt')) { backup = b; return true; }
    }
    return false;
  }, { timeout: 32 * 60_000, intervals: [15_000], message: 'a backup with the new data' }).toBe(true).catch(e => { throw new Error(`${e.message}\nnewest backups: ${last}`); });
  expect(backup!.has).toEqual(expect.arrayContaining(['files', 'database', 'mailbox', 'dns', 'crons']));
});

test('3. a file is downloaded as it was', async () => {
  await write(A, 'a changed later');
  const res = await api.post(`/api/backups-v2/${backup!.id}/download`, { data: { kind: 'files', item: `/${A}` } });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-disposition']).toContain('attachment');
  expect(await res.text()).toBe('a from the backup');
});

test('4. one file comes back from the page, the rest stays as it is', async ({ page }) => {
  await write(A, 'a changed later');
  await write(B, 'b changed later');
  await write(LATER, 'added later');
  await page.goto(`/backups-v2/${backup!.id}?tab=files`);
  await page.getByRole('button', { name: DIR, exact: true }).click();
  await page.getByRole('checkbox', { name: 'a.txt', exact: true }).check();
  await page.getByRole('button', { name: 'Restore selected' }).click();
  const dialog = page.getByRole('dialog', { name: 'Restore selected' });
  await expect(dialog.getByRole('radio', { name: /Overwrite, newer files stay/ })).toBeChecked();
  const [sent] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/restore') && r.request().method() === 'POST'),
    dialog.getByRole('button', { name: 'Restore', exact: true }).click(),
  ]);
  expect(sent.status()).toBe(202);
  const job = await jobDone(api, (await sent.json()).ids[0]);
  expect(job.status, job.message).toBe('done');
  expect(await read(A)).toBe('a from the backup');
  expect(await read(B)).toBe('b changed later');
  expect(await read(LATER)).toBe('added later');
});

test('5. a folder comes back and newer files stay', async () => {
  await restore({ kind: 'files', items: [`/${DIR}`], mode: 'overwrite' });
  expect(await read(B)).toBe('b from the backup');
  expect(await read(LATER)).toBe('added later');
});

test('6. a folder is made exactly as it was, after a new backup', async () => {
  await write(A, 'a changed later');
  const before = (await (await api.get('/api/backups-v2')).json()).backups as Backup[];
  await restore({ kind: 'files', items: [`/${DIR}`], mode: 'exact' });
  expect(await read(A)).toBe('a from the backup');
  expect(await read(LATER), 'the file added later is deleted').toBeNull();

  // what was deleted is in the backup made right before it
  const after = (await (await api.get('/api/backups-v2')).json()).backups as Backup[];
  expect(after[0].id).not.toBe(before[0].id);
  const saved = await api.post(`/api/backups-v2/${after[0].id}/download`, { data: { kind: 'files', item: `/${LATER}` } });
  expect(saved.status()).toBe(200);
  expect(await saved.text()).toBe('added later');
});

test('7. a database', async () => {
  await sql("DELETE FROM notes; INSERT INTO notes VALUES ('row-added-later');");
  expect(await dump()).not.toContain('row-from-the-backup');
  await restore({ kind: 'database', items: [`mysql:${DB}`] });
  const now = await dump();
  expect(now).toContain('row-from-the-backup');
  expect(now).not.toContain('row-added-later');
});

test('8. a mailbox', async () => {
  test.skip(!hasMail, 'no mailbox');
  await imap(BOX, PASS, ['STORE 1:* +FLAGS (\\Deleted)', 'EXPUNGE']);
  expect(await inbox()).toBe('');
  await restore({ kind: 'mailbox', items: [BOX] });
  await expect.poll(inbox, { timeout: 60_000, intervals: [3_000] }).not.toBe('');
});

test('9. a DNS zone', async () => {
  await deleteRecord();
  expect(await zone()).not.toContain(TXT);
  await restore({ kind: 'dns', items: [DOMAIN] });
  expect(await zone()).toContain(TXT);
});

test('10. cron jobs', async () => {
  await api.delete('/api/crons', { data: CRON });
  const later = await api.post('/api/crons', { data: LATER_CRON });
  expect(later.status(), await later.text()).toBe(201);
  await restore({ kind: 'crons' });
  const now = await crons();
  expect(now).toContain(CRON.comment);
  expect(now, 'the jobs are replaced').not.toContain(LATER_CRON.comment);
});

test('11. restores wait in a queue and one that waits is cancelled', async ({ page }) => {
  await write(B, 'b changed later');
  // it backs the files up first, so the next one has to wait
  const first = await queue({ kind: 'files', items: [`/${DIR}`], mode: 'exact' });
  await sql("DELETE FROM notes; INSERT INTO notes VALUES ('not-restored');");
  const second = await queue({ kind: 'database', items: [`mysql:${DB}`] });

  await page.goto('/backups-v2');
  const waiting = page.getByRole('region', { name: 'Queue' }).getByRole('listitem');
  await expect(waiting).toHaveCount(2);
  await waiting.last().getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Remove this restore from the queue?')).toBeVisible();
  const [sent] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/backups-v2/jobs/cancel')),
    page.locator('[data-act=ok]').click(),
  ]);
  expect(sent.status()).toBe(200);
  expect((await jobDone(api, second)).status).toBe('cancelled');
  const job = await jobDone(api, first);
  expect(job.status, job.message).toBe('done');
  expect(await read(B)).toBe('b from the backup');
  expect(await dump(), 'the cancelled one changed nothing').toContain('not-restored');

  // both are in the logs, which are in their own tab
  await page.goto('/backups-v2');
  await page.getByRole('tab', { name: /^Restore logs/ }).click();
  await expect(page.getByText('Cancelled before it started.').filter({ visible: true }).first()).toBeVisible();
});

test('12. a restore that runs is cancelled and the next one works', async () => {
  await write(B, 'b changed later');
  const job = await queue({ kind: 'files', items: [`/${DIR}`], mode: 'exact' });
  await expect.poll(async () => {
    const jobs: Jobs = await (await api.get('/api/backups-v2/jobs')).json();
    return jobs.queue?.find(j => j.id === job)?.status ?? 'over';
  }, { timeout: 60_000, intervals: [300] }).not.toBe('queued');
  const res = await api.post('/api/backups-v2/jobs/cancel', { data: { id: job } });
  const end = await jobDone(api, job);
  // on a fast server it can be over before the cancel arrives
  if (res.ok() && end.status !== 'done') expect(end.status, end.message).toBe('cancelled');
  await restore({ kind: 'files', items: [`/${B}`] });
  expect(await read(B)).toBe('b from the backup');
});
