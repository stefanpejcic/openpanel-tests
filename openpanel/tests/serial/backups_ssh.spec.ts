import { test, expect, type APIRequestContext } from '@playwright/test';
import { apiClient } from '../lib/panel';

// a real backup and restore through an SSH destination on the test server itself
// prepare.sh makes a random ssh user, folder and key for it and prints the BACKUP_SSH_* values for .env

const env = {
  host: process.env.BACKUP_SSH_HOST ?? '',
  port: process.env.BACKUP_SSH_PORT || '22',
  user: process.env.BACKUP_SSH_USER ?? '',
  path: process.env.BACKUP_SSH_PATH ?? '',
  key: process.env.BACKUP_SSH_KEY ?? '',
};
const SSH_KEYS = ['SSH_HOST_NAME', 'SSH_PORT', 'SSH_REMOTE_PATH', 'SSH_USER', 'SSH_PASSWORD', 'SSH_IDENTITY_FILE', 'SSH_IDENTITY_PASSPHRASE', 'SSH_HOST_PUBLIC_KEY'];

const id = Math.random().toString(36).slice(2, 8);
const FILE = `pwbk-${id}.txt`;
const CONTENT = `backup test ${id}`;
const DB = `pwbk${id}`;
const CRON = { schedule: '0 0 3 * * *', command: `echo pwbk-${id}`, container: '', comment: `pwbk${id}` };

type Backup = { backup_file: string; databases?: string[]; has_files?: boolean; has_crons?: boolean; error?: string };

let api: APIRequestContext;
let original: { target: string; values: Record<string, string>; cron: string } | undefined;
let backup: Backup | undefined;

test.describe.configure({ mode: 'serial' });
test.skip(!env.host || !env.user || !env.path || !env.key, 'BACKUP_SSH_* is not set, run prepare.sh on the server');

test.beforeAll(async () => { api = await apiClient(); });

test.afterAll(async () => {
  if (!api) return;
  // put the account's own destination and schedule back, an empty SSH section means no destination
  if (original) {
    if (original.target && original.target !== 'ssh') {
      await api.put('/api/backups/destination', { data: { target: original.target } });
    }
    const values: Record<string, string> = Object.fromEntries(SSH_KEYS.map(k => [k, '']));
    if (original.target === 'ssh') Object.assign(values, original.values);
    const res = await api.put('/api/backups/settings', { data: { values, settings: { BACKUP_CRON_EXPRESSION: original.cron } } });
    if (!res.ok()) console.log(`WARNING: backup settings not put back: ${res.status()} ${await res.text()}`);
  }
  await api.delete('/api/file-manager/delete?' + new URLSearchParams({ path_param: '', mode: 'permanent', filename: FILE, item_type: 'file' }));
  await api.delete(`/api/mysql/databases/${DB}`);
  await api.delete('/api/crons', { data: CRON });
  await api.dispose();
});

async function readFile(): Promise<string | null> {
  const res = await api.get(`/api/file-manager/download-file/${FILE}?path_param=`);
  return res.ok() ? res.text() : null;
}

async function hasDatabase(): Promise<boolean> {
  const res = await api.get('/api/mysql/databases', { timeout: 140_000 });
  expect(res.status()).toBe(200);
  return ((await res.json()).databases as { name: string }[]).some(d => d.name === DB);
}

async function hasCron(): Promise<boolean> {
  const res = await api.get('/api/crons');
  expect(res.status()).toBe(200);
  return (await res.text()).includes(CRON.comment);
}

test('1. SSH destination is saved and reachable', async () => {
  const before = await (await api.get('/api/backups/settings')).json();
  original = { target: before.target ?? '', values: before.values ?? {}, cron: before.settings?.BACKUP_CRON_EXPRESSION || '@daily' };

  const dest = await api.put('/api/backups/destination', { data: { target: 'ssh' } });
  expect(dest.status(), await dest.text()).toBe(200);

  // every minute, so a backup runs while the test waits
  const res = await api.put('/api/backups/settings', {
    data: {
      values: {
        SSH_HOST_NAME: env.host, SSH_PORT: env.port, SSH_REMOTE_PATH: env.path, SSH_USER: env.user,
        SSH_PASSWORD: '', SSH_IDENTITY_FILE: env.key, SSH_IDENTITY_PASSPHRASE: '', SSH_HOST_PUBLIC_KEY: '',
      },
      settings: { BACKUP_CRON_EXPRESSION: '* * * * *' },
    },
  });
  expect(res.status(), await res.text()).toBe(200);

  const saved = await (await api.get('/api/backups/settings')).json();
  expect(saved.target).toBe('ssh');
  expect(saved.values.SSH_HOST_NAME).toBe(env.host);
  // the first connect pins the server's host key, so the panel did reach it
  expect(saved.values.SSH_HOST_PUBLIC_KEY, 'host key pinned on save').toBeTruthy();

  // an empty folder lists without an error
  // with no backups yet the list is null
  const list = await (await api.get('/api/backups/list')).json();
  expect(list?.error ?? '', 'listing the SSH folder').toBe('');
});

test('2. data to back up', async () => {
  // on a new account the first database starts the mysql container
  test.setTimeout(5 * 60_000);
  const file = await api.put(`/api/file-manager/edit-file/${FILE}`, { data: { content: CONTENT } });
  expect(file.status(), await file.text()).toBe(200);
  const db = await api.post('/api/mysql/databases', { data: { name: DB }, timeout: 4 * 60_000 });
  expect([200, 201], await db.text()).toContain(db.status());
  // any container the account has, the job only has to be in the backup
  const { containers } = await (await api.get('/api/crons')).json();
  CRON.container = containers.find((c: string) => c.startsWith('php-fpm')) ?? containers[0];
  const cron = await api.post('/api/crons', { data: CRON });
  expect(cron.status(), await cron.text()).toBe(201);
  expect(await readFile()).toBe(CONTENT);
});

test('3. a backup with that data is uploaded', async () => {
  test.setTimeout(12 * 60_000);
  const deadline = Date.now() + 10 * 60_000;
  let last = '';
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 30_000));
    const re = await api.post('/api/backups/reindex');
    if (re.status() === 202) {
      // the reindex runs in the background
      for (let i = 0; i < 30; i++) {
        const s = await (await api.get('/api/backups/list?status=1')).json();
        if (!s.reindexing) break;
        await new Promise(r => setTimeout(r, 3_000));
      }
    }
    const body = (await (await api.get('/api/backups/list')).json()) ?? [];
    if (!Array.isArray(body)) { last = JSON.stringify(body); continue; }
    last = `${body.length} backups: ${body.map((b: Backup) => b.backup_file).join(', ')}`;
    // the newest one that was taken after step 2
    backup = (body as Backup[]).find(b => !b.error && b.databases?.includes(DB) && b.has_files && b.has_crons);
    if (backup) break;
  }
  expect(backup, `no backup with ${DB} on the SSH destination, last listing: ${last}`).toBeTruthy();
});

test('4. deleted data is restored from the backup', async () => {
  test.setTimeout(15 * 60_000);
  test.skip(!backup, 'no backup');
  const name = backup!.backup_file;

  // stop new backups first, a run during the restore would only slow it down
  await api.put('/api/backups/settings', { data: { settings: { BACKUP_CRON_EXPRESSION: '@daily' } } });

  await api.delete('/api/file-manager/delete?' + new URLSearchParams({ path_param: '', mode: 'permanent', filename: FILE, item_type: 'file' }));
  await api.delete(`/api/mysql/databases/${DB}`);
  await api.delete('/api/crons', { data: CRON });
  expect(await readFile()).toBeNull();
  expect(await hasDatabase()).toBe(false);
  expect(await hasCron()).toBe(false);

  const restore = async (data: Record<string, unknown>) => {
    const res = await api.post('/api/backups/restore', { data: { backup_file: name, ...data }, timeout: 10 * 60_000 });
    const text = await res.text();
    expect(res.status(), `${JSON.stringify(data)}: ${text}`).toBe(200);
    return JSON.parse(text);
  };

  expect((await restore({ restore_target: 'paths', items: [FILE] })).success).toBe(true);
  expect(await readFile()).toBe(CONTENT);

  expect((await restore({ restore_target: 'database', database: DB })).success).toBe(true);
  expect(await hasDatabase()).toBe(true);

  expect((await restore({ restore_target: 'crons' })).success).toBe(true);
  expect(await hasCron()).toBe(true);
});
