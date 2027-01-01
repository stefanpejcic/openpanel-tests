import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { createUser, deleteUser, loginAsUser, withAdminPage } from '../op-settings';
import { writeFile } from '../../openpanel/tests/lib/panel';

// account backups for real: settings, backup, restore and delete, on a throwaway account and a folder on the server as the destination
// a server that already sends backups somewhere else is left alone, its passwords can't be put back after a change

test.describe.configure({ mode: 'serial', timeout: 600_000 });

const USER = `pwbk${Date.now() % 1000000}`;
const FOLDER = '/var/openpanel-e2e-backups';
const FILE = 'pw-backup-check.txt';
const LATER = 'pw-added-later.txt';

type Settings = { enabled: boolean; schedule: string; destination: { type: string; values: Record<string, string> }; [k: string]: unknown };
let before: Settings | undefined;
let made = false;

const json = async (page: Page, url: string) => {
  const r = await page.request.get(url);
  expect(r.status(), url).toBe(200);
  return r.json();
};
const settings = (page: Page): Promise<Settings> => json(page, '/backups/settings?output=json');
const account = (page: Page) => json(page, `/backups/accounts/${USER}?output=json`);
const snapshots = (page: Page) => json(page, `/backups/accounts/${USER}/snapshots`);

// sends JSON the way the pages do
async function send(page: Page, url: string, body: unknown) {
  if (!page.url().includes('/backups/')) await page.goto('/backups/accounts');
  return page.evaluate(async ([u, b]) => {
    const csrf = (document.querySelector('meta[name="csrf-token"]') as HTMLMetaElement).content;
    const r = await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf }, body: JSON.stringify(b) });
    return { status: r.status, text: await r.text() };
  }, [url, body] as const);
}

const idle = (page: Page) => expect.poll(async () => (await account(page)).running, { timeout: 300_000, intervals: [3_000] }).toBe(false);

async function backUp(page: Page) {
  const had = (await snapshots(page)).length;
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect.poll(async () => (await snapshots(page)).length, { timeout: 420_000, intervals: [3_000] }).toBe(had + 1);
  await idle(page);
  const a = await account(page);
  expect(a.last_error, 'the backup finished without an error').toBe('');
  return (await snapshots(page))[0];
}

async function asUser<T>(browser: Browser, info: TestInfo, fn: (page: Page) => Promise<T>): Promise<T> {
  const tab = await loginAsUser(browser, info, USER);
  try { return await fn(tab); } finally { await tab.context().close(); }
}
const readFile = async (tab: Page, name: string) => {
  await tab.goto(`/file-manager/edit-file/${name}?editor=text`);
  await expect(tab.locator('#editor-text')).not.toHaveValue('', { timeout: 20_000 });
  return tab.locator('#editor-text').inputValue();
};

test.afterAll(async ({ browser }, info) => {
  await withAdminPage(browser, info, async page => {
    if (made) await deleteUser(page, USER);
    if (before) {
      const { needs, ...body } = before as Settings & { needs?: unknown };
      expect((await send(page, '/backups/settings', body)).status, 'putting the settings back').toBe(200);
    }
  });
});

test('settings: a folder on the server is tested, saved and read back', async ({ page }) => {
  const r = await page.goto('/backups/settings');
  test.skip(r?.status() === 404, 'this version has no account backups');
  const now = await settings(page);
  test.skip(!!now.destination.type && now.destination.values.LOCAL_PATH !== FOLDER, 'the server already has a backup destination');
  before = now;

  await expect(page.getByRole('heading', { name: 'Backup settings', level: 1 })).toBeVisible();
  await page.getByLabel('Where to keep backups').selectOption('local');
  await page.locator('#f-LOCAL_PATH').fill(FOLDER);
  await page.getByRole('button', { name: 'Test the connection' }).click();
  await expect(page.getByText('The connection works.')).toBeVisible({ timeout: 120_000 });

  // off, so the other accounts of the server aren't touched by the schedule
  await page.getByRole('checkbox', { name: /Back up on a schedule/ }).uncheck();
  await page.locator('#often').selectOption('day');
  await page.locator('#at').fill('04:20');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();

  const saved = await settings(page);
  expect(saved.destination).toMatchObject({ type: 'local', values: { LOCAL_PATH: FOLDER } });
  expect(saved.schedule).toBe('20 4 * * *');
  expect(saved.enabled).toBe(false);
  await page.reload();
  await expect(page.locator('#f-LOCAL_PATH')).toHaveValue(FOLDER);
  await expect(page.locator('#at')).toHaveValue('04:20');
});

test('settings refuse folders of the system, unknown values and a bad schedule', async ({ page }) => {
  test.skip(!before, 'the settings were not changed');
  const s = await settings(page);
  for (const LOCAL_PATH of ['/etc', '/home/example', '/root', 'relative', '/var/../etc', '']) {
    const r = await send(page, '/backups/settings', { ...s, destination: { type: 'local', values: { LOCAL_PATH } } });
    expect(r.status, LOCAL_PATH).toBe(400);
  }
  expect((await send(page, '/backups/settings', { ...s, schedule: 'every day' })).status).toBe(400);
  expect((await send(page, '/backups/settings', { ...s, destination: { type: 'local', values: { LOCAL_PATH: FOLDER, RCLONE_CONFIG: 'x' } } })).status).toBe(400);
  expect((await settings(page)).destination.values, 'nothing of that was saved').toEqual({ LOCAL_PATH: FOLDER });
});

test('backups are turned on for one account and the first one is made', async ({ page, browser }, info) => {
  test.skip(!before, 'the settings were not changed');
  await createUser(page, USER);
  made = true;
  expect((await account(page)).enabled, 'a new account is not backed up while the settings are off').toBe(false);

  await asUser(browser, info, tab => writeFile(tab, FILE, 'first version'));

  await page.goto(`/backups/accounts?q=${USER}`);
  await page.getByRole('button', { name: `Turn on backups of ${USER}` }).click();
  await expect.poll(async () => (await account(page)).enabled).toBe(true);

  const b = await backUp(page);
  expect(b.types).toContain('files');
  expect(b.incomplete || false).toBe(false);
  await page.goto(`/backups/accounts?q=${USER}`);
  await expect(page.getByRole('link', { name: `Open the backups of ${USER}` })).toBeVisible();
});

test('the second backup only adds what changed', async ({ page, browser }, info) => {
  test.skip(!made, 'no account');
  const first = (await snapshots(page))[0];
  await asUser(browser, info, async tab => {
    await writeFile(tab, FILE, 'second version');
    await writeFile(tab, LATER, 'added later');
  });
  const second = await backUp(page);
  expect(second.id).not.toBe(first.id);
  expect(second.added_bytes, 'less is added than the first time').toBeLessThan(first.added_bytes);
});

test('one file comes back from the older backup, newer files stay', async ({ page, browser }, info) => {
  test.skip(!made, 'no account');
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: /^Open the backup from/ }).last().click();
  await page.getByRole('checkbox', { name: `Choose ${FILE}` }).check();
  await page.getByRole('radio', { name: /Put back what is in the backup/ }).check();
  await page.getByRole('button', { name: 'Restore 1 item' }).click();
  await page.locator('[data-op-confirm] [data-act=ok]').click();
  await expect.poll(async () => asUser(browser, info, async tab => await readFile(tab, FILE)), { timeout: 180_000, intervals: [5_000] }).toContain('first version');
  await idle(page);
  await asUser(browser, info, async tab => expect(await readFile(tab, LATER)).toContain('added later'));
});

test('a file downloads with its content from that backup', async ({ page }) => {
  test.skip(!made, 'no account');
  const newest = (await snapshots(page))[0];
  const r = await page.request.get(`/backups/accounts/${USER}/download?snapshot=${newest.id}&type=files&item=${encodeURIComponent(`/html/${FILE}`)}`);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-disposition']).toContain('attachment');
  expect((await r.body()).toString()).toContain('second version');
});

test('restores that lose data need the username, paths outside of the backup are refused', async ({ page }) => {
  test.skip(!made, 'no account');
  const { id } = (await snapshots(page))[0];
  const restore = (body: object) => send(page, `/backups/accounts/${USER}/restore`, { snapshot: id, mode: 'overwrite', items: [], confirm: '', ...body });
  expect((await restore({ type: 'all' })).status, 'everything, not confirmed').toBe(400);
  expect((await restore({ type: 'files', items: [`/html/${FILE}`], mode: 'exact' })).status, 'exact, not confirmed').toBe(400);
  expect((await restore({ type: 'files', items: [`/html/${FILE}`], mode: 'delete' })).status).toBe(400);
  expect((await restore({ type: 'passwords', items: ['x'] })).status).toBe(400);
  for (const path of ['/html/../../etc', '/etc']) {
    const r = await page.request.get(`/backups/accounts/${USER}/files?snapshot=${id}&path=${encodeURIComponent(path)}`);
    expect(r.status(), path).toBeGreaterThanOrEqual(400);
  }

  // the button stays off until the name is typed
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: /^Open the backup from/ }).first().click();
  await page.getByRole('checkbox', { name: `Choose ${FILE}` }).check();
  await page.getByRole('radio', { name: /Make it exactly like the backup/ }).check();
  await page.getByRole('button', { name: 'Restore 1 item' }).click();
  const ok = page.locator('[data-op-confirm] [data-act=ok]');
  await expect(ok).toBeDisabled();
  await page.locator('#op-confirm-input').fill(USER);
  await expect(ok).toBeEnabled();
  await page.locator('[data-op-confirm] [data-act=cancel]').click();
});

test('pause, resume and the history', async ({ page }) => {
  test.skip(!made, 'no account');
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(async () => (await account(page)).paused).toBe(true);
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect.poll(async () => (await account(page)).paused).toBe(false);
  const log = await json(page, `/backups/accounts/${USER}/log`);
  expect(log.filter((l: { action: string; status: string }) => l.status === 'ok').length, 'two backups and a restore').toBeGreaterThanOrEqual(3);
  expect(JSON.stringify(log)).not.toMatch(/RESTIC_PASSWORD|BEGIN [A-Z ]*PRIVATE KEY/);
});

test('a backup is deleted after a confirmation, the other one stays', async ({ page }) => {
  test.skip(!made, 'no account');
  const [newest, older] = await snapshots(page);
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: /^Delete the backup from/ }).last().click();
  await page.locator('[data-op-confirm] [data-act=ok]').click();
  await expect.poll(async () => (await snapshots(page)).map((s: { id: string }) => s.id), { timeout: 120_000 }).toEqual([newest.id]);
  expect(older.id).not.toBe(newest.id);
});

test('the keys download, and only with a POST', async ({ page }) => {
  test.skip(!made, 'no account');
  await page.goto('/backups/settings');
  const [file] = await Promise.all([page.waitForEvent('download'), (async () => {
    await page.getByRole('button', { name: 'Download all keys' }).click();
    const ok = page.locator('[data-op-confirm] [data-act=ok]');
    if (await ok.isVisible({ timeout: 3_000 }).catch(() => false)) await ok.click();
  })()]);
  expect(file.suggestedFilename()).toMatch(/\.json$/);
  const get = await page.request.get('/backups/keys/export', { maxRedirects: 0 });
  expect(get.status()).toBeGreaterThanOrEqual(300);
});

test('a new account is backed up from the start while the settings are on', async ({ page }) => {
  test.skip(!before || !made, 'the settings were not changed');
  const extra = `${USER}n`;
  const s = await settings(page);
  // once a month, so nothing runs by itself during the test
  expect((await send(page, '/backups/settings', { ...s, needs: undefined, enabled: true, schedule: '0 4 28 * *' })).status).toBe(200);
  try {
    await createUser(page, extra);
    const a = await json(page, `/backups/accounts/${extra}?output=json`);
    expect(a.enabled).toBe(true);
    expect(a.old_backups, 'the old backups are not used for it').toBe(false);
  } finally {
    await deleteUser(page, extra);
    await send(page, '/backups/settings', { ...s, needs: undefined });
  }
});

test('turned off, the account keeps its backups', async ({ page }) => {
  test.skip(!made, 'no account');
  const had = (await snapshots(page)).length;
  await page.goto(`/backups/accounts/${USER}`);
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await page.locator('[data-op-confirm] [data-act=ok]').click();
  await expect.poll(async () => (await account(page)).enabled).toBe(false);
  expect((await snapshots(page)).length).toBe(had);
});
