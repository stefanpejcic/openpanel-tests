import { test, expect, type Page } from '@playwright/test';
import { connect } from 'net';
import { bulkRun, bulkSelectKeys, confirmDialog } from '../../helpers';

// the mysql tests that restart the account's mysql (remote access on and off, the configuration editor) and the
// dashboard database count, which databases other specs make would move; the rest is in tests/mysql.spec.ts

const REMOTE_DB = 'proba';
const REMOTE_USER = 'novi_user';

async function getDatabaseCount(page: Page): Promise<number> {
  await page.goto('/dashboard');
  const text = await page
    .locator('#plan_tile_databases dd')
    .textContent();
  if (!text) throw new Error('Cannot read database count');
  const match = text.match(/(\d+)\s*\//);
  if (!match) throw new Error(`Cannot parse database count from: ${text}`);
  return parseInt(match[1], 10);
}

// the panel restarts mysql before it answers, then mysqld needs a moment to take connections again;
// /mysql/info checks that fresh on every call (no cache) and redirects to /mysql while mysql doesn't answer
async function waitForMySQL(page: Page) {
  await expect.poll(async () => (await page.request.get('/mysql/info', { maxRedirects: 0 }).catch(() => null))?.status(),
    { message: 'mysql takes connections again after the restart', timeout: 90_000, intervals: [1_000] }).toBe(200);
}

// drop a row (db or user) left behind by an earlier aborted run
async function deleteRowIfExists(page: Page, url: string, name: string) {
  await page.goto(url);
  const row = page.locator('tr', { hasText: name });
  if (!(await row.count())) return;
  await row.locator('button.btn-danger').click();
  const confirmButton = page.locator('button.btn-dark:visible');
  await expect(confirmButton.first()).toBeVisible();
  await confirmButton.first().click();
  await expect(page.locator('body')).toContainText(/successfully deleted/i);
}

const portOpen = (host: string, port: number) => new Promise<boolean>(done => {
  const c = connect({ host, port, timeout: 4000 });
  c.on('connect', () => { c.destroy(); done(true); });
  c.on('timeout', () => { c.destroy(); done(false); });
  c.on('error', () => done(false));
});

test('the dashboard database count follows a create and a delete', async ({ page }) => {
  // runs right after the mysql restart spec: creating a database took 31 s while mariadb came back
  test.setTimeout(2 * 60_000);
  await waitForMySQL(page);
  const name = 'stefan_count';
  await deleteRowIfExists(page, '/mysql', name);
  const before = await getDatabaseCount(page);

  await page.goto('/mysql/new');
  await page.getByRole('textbox', { name: 'Database Name' }).fill(name);
  await page.getByRole('button', { name: 'Create Database' }).click();
  await expect(page.locator('#dbCreated')).toContainText(name);
  await expect.poll(() => getDatabaseCount(page)).toBe(before + 1);

  await deleteRowIfExists(page, '/mysql', name);
  await expect.poll(() => getDatabaseCount(page)).toBe(before);
});

// remote access logs in from outside with this database and user, made here since the wizard test runs in parallel
test('database and user for the remote access check', async ({ page }) => {
  test.setTimeout(90_000);
  await deleteRowIfExists(page, '/mysql', REMOTE_DB);
  await deleteRowIfExists(page, '/mysql/users', REMOTE_USER);
  await page.goto('/mysql/wizard');
  await page.locator('#dbname').fill(REMOTE_DB);
  await page.locator('#username').fill(REMOTE_USER);
  await page.locator('#password').fill('stefan456g7dsd');
  await page.locator('#createAndAssign').click();
  await expect(page.locator('body')).toContainText(/setup complete/i, { timeout: 30000 });
});

test('remote access', async ({ page }) => {
  // enabling and disabling each restart mysql, plus the 10s wait below, so it runs right at the default 30s
  test.setTimeout(2 * 60_000);
  await page.goto('/mysql/remote-mysql');

  const statusText = page.locator('dd p.text-lg.font-semibold');
  await expect(statusText).toHaveText('Disabled');

  const redBars = page.locator('dd .bg-red-500').first();
  await expect(redBars).toBeAttached(); // some themes don't draw the bars

  const localServerText = await page.locator('#local_server').textContent();
  expect(localServerText?.toLowerCase()).toMatch(/mysql|mariadb/);

  await expect(page.locator('#local_port')).toHaveText('3306');

  const remoteServerText = await page.locator('#remote_server').textContent();
  const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
  expect(remoteServerText?.trim()).toMatch(ipv4Regex);

  const parts = remoteServerText!.trim().split('.').map(Number);
  expect(parts[0]).not.toBe(127);
  expect(parts[0]).not.toBe(10);
  expect(!(parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)).toBe(true);
  expect(!(parts[0] === 192 && parts[1] === 168)).toBe(true);

  const remotePortText = await page.locator('#remote_port').textContent();
  const remotePortNum = parseInt(remotePortText ?? '0', 10);
  expect(remotePortNum).toBeGreaterThanOrEqual(32768);
  expect(remotePortNum).toBeLessThanOrEqual(65535);

  // 1. ON
  const enableBtn = page.locator('dd button', { hasText: 'Click to Enable' });
  await enableBtn.click();
  await confirmDialog(page); // the page warns that the port opens to the internet
  await expect(page.locator('text=Remote MySQL access is now enabled')).toBeVisible();
  await expect(statusText).toHaveText('Enabled');
  const greenBars = page.locator('dd .bg-emerald-500').first();
  await expect(greenBars).toBeAttached();
  console.log('remote access is enabled');

  // 2. TEST
  await waitForMySQL(page);
  const response = await page.request.post('https://api.openpanel.com/remote-mysql/', {
    form: {
      host: remoteServerText?.trim(),
      port: remotePortText?.trim(),
      username: REMOTE_USER,
      password: 'stefan456g7dsd',
      database: REMOTE_DB,
    }
  });

  const text = await response.text();
  expect(text).toMatch(/Connection successful/i);
  console.log('connectin established from a remote server');

  // 3. OFF
  await page.goto('/mysql/remote-mysql');
  const disableBtn = page.locator('dd button', { hasText: 'Click to Disable' });
  await disableBtn.click();
  await expect(page.locator('text=Remote MySQL access is now disabled')).toBeVisible();
  await expect(statusText).toHaveText('Disabled');
  await expect(redBars).toBeAttached(); // some themes don't draw the bars
  console.log('remote access is disabled');
  // the port itself is closed too, not only the users
  await expect.poll(() => portOpen(remoteServerText!.trim(), remotePortNum), { timeout: 30_000 }).toBe(false);
  await waitForMySQL(page);
});

test('bulk remove remote access hosts', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const user = 'mysqlbulkremote';
  const hosts = ['10.11.12.13', '10.11.12.14'];
  const statusText = page.locator('dd p.text-lg.font-semibold');

  // the per-user host list only shows while remote access is on
  await page.goto('/mysql/remote-mysql');
  await expect(statusText).toHaveText('Disabled');
  await page.locator('dd button', { hasText: 'Click to Enable' }).click();
  await confirmDialog(page);
  await expect(page.locator('text=Remote MySQL access is now enabled')).toBeVisible();

  try {
    for (const host of hosts) {
      await page.goto('/mysql/remote-mysql');
      const form = page.locator('form[action="/mysql/remote-mysql/access/add"]');
      await page.getByRole('button', { name: 'Add Access' }).click();
      await expect(form).toBeVisible();
      await form.locator('input[name="db_user"]').fill(user);
      await form.locator('input[name="db_host"]').fill(host);
      await form.locator('input[name="password"]').fill('stefan94bulkpass');
      await form.locator('button[type="submit"]').click();
      await expect(page.locator('#remote-access-table')).toContainText(host);
    }

    await page.goto('/mysql/remote-mysql');
    // the key is user@host, the user may have the account's prefix in front
    const keys = await page.locator('#remote-access-table input.bulk-select-box').evaluateAll(
      (boxes, hosts) => boxes.map(b => (b as HTMLInputElement).value).filter(v => hosts.some(h => v.endsWith('@' + h))),
      hosts,
    );
    expect(keys).toHaveLength(2);
    await bulkSelectKeys(page, keys);
    await bulkRun(page, 'remove');
    for (const host of hosts) await expect(page.locator('#remote-access-table')).not.toContainText(host);
  } finally {
    await page.goto('/mysql/remote-mysql');
    await page.locator('dd button', { hasText: 'Click to Disable' }).click();
    await expect(page.locator('text=Remote MySQL access is now disabled')).toBeVisible();
    // mysql restarts after the toggle
    await waitForMySQL(page);
  }

  await deleteRowIfExists(page, '/mysql/users', user);
});

test('configuration editor', async ({ page }) => {
  // a restart and the wait for mysql to take connections again
  test.setTimeout(2 * 60_000);
  await page.goto(`/mysql/configuration`);
  await expect(page).toHaveURL(/.*mysql\/configuration/);
  await expect(page.locator('body')).toContainText(/max_allowed_packet/i);
  await expect(page.locator('body')).toContainText(/log_error_verbosity/i);
  await page.locator('#interactive_timeout').fill('90');
  await page.locator('#wait_timeout').fill('300');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  // settings mysql can change live are applied without a restart, the rest restart the service
  const saved = page.locator('body');
  await expect(saved).toContainText(/configuration updated and (service restarted|applied without a restart)/i);
  const restarted = /service restarted/i.test(await saved.innerText());
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#interactive_timeout')).toHaveValue('90');
  await expect(page.locator('#wait_timeout')).toHaveValue('300');
  console.log(`mysql configuration is saved (${restarted ? 'restarted' : 'applied live'})`);
  // only a restart needs time before the next test
  if (restarted) await waitForMySQL(page);
});

test('the remote access database and user are removed', async ({ page }) => {
  await deleteRowIfExists(page, '/mysql', REMOTE_DB);
  await deleteRowIfExists(page, '/mysql/users', REMOTE_USER);
});
