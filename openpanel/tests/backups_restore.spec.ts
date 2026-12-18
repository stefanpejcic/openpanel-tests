import { test, expect, type APIRequestContext } from '@playwright/test';
import { apiClient, panelFetch } from './lib/panel';

// the restore side of /backups up to the point where a real backup is needed
// a full restore isn't tested, that needs a destination (S3, SSH...) with a finished backup on the account

const FAKE = 'pw-not-a-backup-2020-01-01T00-00-00.tar.gz';
let api: APIRequestContext;

test.beforeAll(async () => { api = await apiClient(); });
test.afterAll(async () => { await api.dispose(); });

test('restore refuses bad requests', async ({ page }) => {
  await page.goto('/backups');
  const restore = (body: Record<string, string>) => panelFetch(page, 'POST', '/backups/restore', body, { form: true });

  const none = await restore({});
  expect(none.status).toBe(400);
  expect(none.json.error).toBe('No backup file specified.');
  expect((await restore({ backup_file: FAKE, restore_target: 'everything' })).json.error).toContain('Unknown restore target');
  expect((await restore({ backup_file: FAKE, engine: 'oracle' })).json.error).toContain('Unknown database engine');
  const path = await restore({ backup_file: '../../etc/passwd' });
  expect(path.status).toBe(400);
  expect(path.json.error).toBe('Invalid backup filename.');
  // a name that isn't this account's is refused before any storage is opened
  expect([400, 403]).toContain((await restore({ backup_file: FAKE })).status);
});

test('queue refuses bad names and unknown jobs', async ({ page }) => {
  await page.goto('/backups');
  for (const backup_file of ['', '../x.tar.gz', '/etc/passwd']) {
    expect((await panelFetch(page, 'POST', '/backups/queue', { backup_file }, { form: true })).status, backup_file).toBe(400);
  }
  expect((await panelFetch(page, 'POST', '/backups/jobs/cancel', { id: 'nope' }, { form: true })).status).toBe(404);
  expect((await panelFetch(page, 'POST', '/backups/jobs/cancel', {}, { form: true })).status).toBe(404);
});

test('restore jobs and settings through the api', async () => {
  const jobs = await api.get('/api/backups/jobs');
  expect(jobs.status()).toBe(200);
  const body = await jobs.json();
  expect(Array.isArray(body.queue)).toBe(true);
  expect(Array.isArray(body.logs)).toBe(true);

  const overview = await api.get('/api/backups');
  expect(overview.status()).toBe(200);
  expect((await overview.json()).settings).toHaveProperty('BACKUP_CRON_EXPRESSION');
});
