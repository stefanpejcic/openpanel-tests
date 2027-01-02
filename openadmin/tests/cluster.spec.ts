import { test, expect, Page } from '@playwright/test';
import { gotoPastIntro } from '../op-settings';

// multi-server checks on the master, they only run when a slave is set in .env
const SLAVE_URL = process.env.SLAVE_URL;
test.skip(!SLAVE_URL, 'SLAVE_URL not set');

const slaveHost = () => new URL(SLAVE_URL!).hostname;

const slaveId = async (page: Page): Promise<string> => {
  const state = await (await page.request.get('/_cluster/state')).json();
  return state.servers.find((s: any) => s.address === slaveHost()).id;
};

// the page remembers the view, every test starts from the grid
async function openServers(page: Page) {
  await gotoPastIntro(page, '/server/cluster');
  // it doesn't let choices be saved
  await page.unroute('**/ui/pref');
  if (await page.locator('#ms-list table').count()) {
    const saved = page.waitForResponse((r) => r.url().includes('/ui/pref'));
    await page.getByRole('button', { name: 'Grid', exact: true }).click();
    await saved;
  }
  await expect(page.locator('#ms-list .ms-grid')).toBeVisible();
  return page.locator(`[data-ms-row="${await slaveId(page)}"]`);
}

test('servers page shows the state of the slave and its actions', async ({ page }) => {
  const row = await openServers(page);
  await expect(row).toBeVisible();
  for (const text of ['Load', 'RAM', 'Disk', 'Connections', 'Uptime', 'Accounts', 'Backups', 'Kernel', 'OpenPanel']) {
    await expect(row).toContainText(text);
  }
  await expect(row.getByRole('button', { name: /^Terminal of/ })).toBeVisible();
  await row.locator('.ms-menu summary').click();
  for (const name of ['Open its OpenAdmin', 'Make master', 'Pause', 'Remove from the cluster']) {
    await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Generate install command' })).toBeVisible();
});

test('grid and table switch has only icons and is remembered', async ({ page }) => {
  await openServers(page);
  const toTable = page.getByRole('button', { name: 'Table', exact: true });
  await expect(toTable).toHaveText('');
  await expect(toTable).toHaveAttribute('title', 'Table');
  const saved = page.waitForResponse((r) => r.url().includes('/ui/pref'));
  await toTable.click();
  expect((await saved).status()).toBe(204);
  await expect(page.locator('#ms-list table')).toBeVisible();
  await page.reload();
  await expect(page.locator('#ms-list table')).toBeVisible();
  await openServers(page);
});

test('search finds a server and the selection survives a refresh', async ({ page }) => {
  const row = await openServers(page);
  const find = page.getByRole('searchbox', { name: 'Find a server or account' });
  await find.fill('no-such-server-here');
  await expect(page.getByText('No server matches.')).toBeVisible();
  await find.fill('');
  await row.getByRole('checkbox').check();
  await expect(page.locator('#ms-run')).toContainText('1 server selected');
  // the list is swapped every 5 seconds
  await page.waitForResponse((r) => r.url().includes('/server/cluster/servers'), { timeout: 20_000 });
  await expect(row.getByRole('checkbox')).toBeChecked();
  await expect(page.locator('#ms-run')).toContainText('1 server selected');
});

test('details show the history and the uptime of the slave', async ({ page }) => {
  await page.goto(`/server/cluster/${await slaveId(page)}`);
  await expect(page.getByRole('heading', { name: 'Last 24 hours' })).toBeVisible();
  await expect(page.locator('.ms-days i')).toHaveCount(30);
  await expect(page.locator('.ms-days i').last()).not.toHaveAttribute('data-tone', 'none');
  for (const name of ['System', 'Kernel', 'OpenPanel', 'Uptime']) await expect(page.locator('.ms-list dt', { hasText: name }).first()).toBeVisible();
});

test('terminal of the slave asks the password on the master', async ({ page, context }) => {
  const password = process.env.PANEL_PASSWORD;
  test.skip(!password, 'PANEL_PASSWORD not set');
  const row = await openServers(page);
  await row.getByRole('button', { name: /^Terminal of/ }).click();
  const box = page.locator('#ms-term');
  await box.getByLabel('Your password').fill('definitely-not-the-password');
  await box.getByRole('button', { name: 'Open terminal' }).click();
  await expect(box.getByRole('alert')).toHaveText('Wrong password.');

  await box.getByLabel('Your password').fill(password!);
  const opened = context.waitForEvent('page');
  await box.getByRole('button', { name: 'Open terminal' }).click();
  const tab = await opened;
  await tab.waitForURL((u) => u.origin === new URL(SLAVE_URL!).origin && u.pathname === '/terminal');
  await expect(tab.locator('#status-text')).toHaveText('Connected', { timeout: 20_000 });
  // the token isn't left in the address
  expect(new URL(tab.url()).hash).toBe('');

  // it works once, after a reload the slave sends the admin back to the master
  await tab.reload();
  await expect(tab.locator('#term-auth-pw')).toHaveCount(0);
  const back = tab.getByRole('link', { name: 'Open the terminal from the master' });
  await expect(back).toHaveAttribute('href', /\/server\/cluster\/[0-9a-f]+#terminal=/);
  await tab.close();
});

test('terminal of a slave is refused without the password', async ({ page }) => {
  await gotoPastIntro(page, '/server/cluster');
  const status = await page.evaluate(async (id) => (await fetch('/_cluster/terminal', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cluster-Switch': '1' }, body: JSON.stringify({ to: id, password: '' }),
  })).status, await slaveId(page));
  expect(status).toBe(401);
});

test('a locked slave can not leave with its own admin', async ({ page, browser }) => {
  test.skip(!process.env.SLAVE_PASSWORD, 'SLAVE_PASSWORD not set');
  test.setTimeout(180_000);
  const details = `/server/cluster/${await slaveId(page)}`;
  const state = page.locator('.ms-lockrow b');
  const set = async (locked: boolean) => {
    await page.goto(details);
    if (((await state.innerText()) === 'Locked in the cluster') !== locked) await page.locator('.ms-lockrow button').click();
    await expect(state).toHaveText(locked ? 'Locked in the cluster' : 'Can leave on its own');
  };
  await page.goto(details);
  const before = (await state.innerText()) === 'Locked in the cluster';
  const ctx = await browser.newContext({ baseURL: SLAVE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const own = await ctx.newPage();
  try {
    await own.goto('/login');
    await own.getByRole('textbox', { name: 'Username' }).fill(process.env.SLAVE_USERNAME!);
    await own.getByRole('textbox', { name: 'Password' }).fill(process.env.SLAVE_PASSWORD!);
    await own.locator('button[type="submit"]', { hasText: 'Sign in' }).first().click();
    await expect(own).toHaveURL(/dashboard|onboarding/);

    await set(true);
    const leave = own.getByRole('button', { name: 'Leave cluster' });
    // the slave learns it with the next check of the master
    await expect(async () => {
      await own.goto('/server/cluster');
      await expect(leave).toBeDisabled({ timeout: 1_000 });
    }).toPass({ timeout: 90_000, intervals: [3_000] });

    // the form sent anyway changes nothing
    await own.evaluate(async () => {
      const f = document.querySelector<HTMLFormElement>('form[action="/server/cluster/leave"]')!;
      const token = (f.elements.namedItem('csrf_token') as HTMLInputElement).value;
      await fetch(f.action, { method: 'POST', body: new URLSearchParams({ csrf_token: token }) });
    });
    await own.goto('/server/cluster');
    await expect(own.getByText(/This server is managed by/)).toBeVisible();

    await set(false);
    await expect(async () => {
      await own.goto('/server/cluster');
      await expect(leave).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 90_000, intervals: [3_000] });
  } finally {
    await set(before);
    await ctx.close();
  }
});

// starting it would really update the servers
test('updates page has the update of the cluster', async ({ page }) => {
  await page.goto('/settings/updates#fleet');
  const fleet = page.locator('#fleet');
  await expect(fleet.getByRole('heading', { name: 'All servers of the cluster' })).toBeVisible();
  const form = page.locator('#ms-fleet');
  if (!(await form.count())) {
    await expect(fleet).toContainText(/latest version|run \d|Stopped|Updating/);
    return;
  }
  const first = form.locator('input[name="first"]:checked');
  await expect(first).toHaveCount(1);
  const box = form.locator(`input[name="nodes"][value="${await first.inputValue()}"]`);
  await expect(box).toBeChecked();
  for (const b of await form.locator('input[name="nodes"]').all()) await b.uncheck();
  await expect(form.getByRole('button', { name: /^Update to/ })).toBeDisabled();
});

test('the master can not be rebooted with the other servers', async ({ page }) => {
  await openServers(page);
  await page.evaluate(async () => {
    const f = document.querySelector<HTMLFormElement>('#ms-run')!;
    const token = (f.elements.namedItem('csrf_token') as HTMLInputElement).value;
    await fetch('/server/cluster/run', { method: 'POST', body: new URLSearchParams({ csrf_token: token, action: 'reboot', nodes: 'local' }), redirect: 'manual' });
  });
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('The master reboots under');
});

test('sidebar menu offers the slave', async ({ page }) => {
  await page.goto('/dashboard');
  const res = await page.request.get('/_cluster/state');
  expect(res.ok()).toBeTruthy();
  const state = await res.json();
  expect(state.servers.some((s: any) => s.address === slaveHost())).toBeTruthy();
});

test('lists show rows of the slave with a server column', async ({ page }) => {
  await page.goto('/plans');
  await expect(page.getByRole('columnheader', { name: /Server/ })).toBeVisible();
  await expect(page.locator('tr[data-cluster-node]').first()).toBeAttached();
  // and the ones of the master are still there
  await expect(page.locator('tr.user-row:not([data-cluster-node])').first()).toBeAttached();
});

test('row counter under a list counts the rows of every server', async ({ page }) => {
  for (const path of ['/users', '/domains', '/plans']) {
    await page.goto(path);
    const rows = page.locator('tr.user-row');
    await expect(rows.first()).toBeAttached();
    const n = await rows.count();
    await expect(page.getByText(/^\s*Showing/).last()).toHaveText(new RegExp(`Showing\\s+${n}\\s+of\\s+${n}`));
  }
});

test('install command carries an invite', async ({ page }) => {
  await gotoPastIntro(page, '/server/cluster');
  await page.getByRole('button', { name: 'Generate install command' }).click();
  await expect(page.locator('#install_cmd')).toHaveValue(/--join-cluster=opinvite-/);
});

test('pausing the slave hides its rows until resumed', async ({ page }) => {
  const row = await openServers(page);
  await row.locator('.ms-menu summary').click();
  await row.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(row).toContainText('Paused');
  try {
    await page.goto('/plans');
    const res = await page.request.get('/_cluster/state');
    const slave = (await res.json()).servers.find((s: any) => s.address === slaveHost());
    expect(slave.paused).toBeTruthy();
    await expect(page.locator(`tr[data-cluster-node="${slave.id}"]`)).toHaveCount(0);
  } finally {
    await openServers(page);
    await row.locator('.ms-menu summary').click();
    await row.getByRole('button', { name: 'Resume', exact: true }).click();
  }
  await expect(row).not.toContainText('Paused');
});

test('tasks of every server show with a server column and filter', async ({ page }) => {
  await page.goto('/tasks');
  await expect(page.locator('#tasks_table thead th[data-sort="server"]')).toBeAttached({ timeout: 15_000 });

  const merged = await (await page.request.get('/tasks?output=json&cluster=all')).json();
  const nodesOf = (t: any): string[] => t.nodes || [t.node];
  const node = merged.flatMap(nodesOf).find((n: string) => n && n !== 'local');
  expect(node, 'a task from the slave').toBeTruthy();
  // the same cron job on both servers is one row naming both
  const shared = merged.filter((t: any) => nodesOf(t).length > 1);
  if (shared.length) await expect(page.locator('#tasks_tbody tr[data-command]', { hasText: /\S, \S/ }).first()).toBeVisible();
  console.log(`tasks: ${merged.length} rows, ${shared.length} shared by servers`);

  await page.goto(`/tasks?server=${encodeURIComponent(node)}`);
  await expect(page.locator('#tasks_table thead th[data-sort="server"]')).toBeAttached();
  const want = merged.filter((t: any) => nodesOf(t).includes(node)).length;
  await expect.poll(() => page.locator('#tasks_tbody tr[data-command]').count()).toBe(want);
});

test('crons are applied on all servers by default from the master', async ({ page }) => {
  await page.goto('/server/crons');
  await expect(page.locator('.cluster-apply-open')).toHaveText(/Apply on all servers/);
});

test('health lists the slave online with its stats', async ({ page }) => {
  await gotoPastIntro(page, '/server/cluster');
  const health = await (await page.request.get('/server/cluster/health')).json();
  expect(health.role).toBe('master');
  const slave = health.servers.find((s: any) => s.address === slaveHost());
  expect(slave, 'slave in health').toBeTruthy();
  expect(slave.online).toBeTruthy();
  expect(slave.version).toMatch(/^\d+\.\d+\.\d+/);
});

test('sync brings the slave in line with the master', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/server/cluster#sync');
  const state = await (await page.request.get('/_cluster/state')).json();
  const slave = state.servers.find((s: any) => s.address === slaveHost());
  const box = page.locator(`#sync input[name="nodes"][value="${slave.id}"]`);
  // it can't be picked until the master checked it again after a pause
  await expect(async () => {
    await page.reload();
    await expect(box).toBeChecked({ timeout: 1_000 });
  }).toPass({ timeout: 60_000, intervals: [3_000] });
  // only the slave, a paused or other server keeps its settings
  for (const other of await page.locator('#sync input[name="nodes"]').all()) {
    if (await other.getAttribute('value') !== slave.id) await other.uncheck();
  }

  const diff = page.locator(`[data-diff="${slave.id}"]`);
  await expect(diff).toHaveText(/to review|In sync|Unavailable/, { timeout: 60_000 });
  console.log(`before sync: ${await diff.innerText()}`);

  await page.getByRole('button', { name: 'Sync to selected' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button').last().click();
  await expect(page.getByRole('alert').filter({ hasText: slave.name })).toBeVisible({ timeout: 180_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'FAILED' })).toHaveCount(0);

  // the slave restarts its services after a sync, give it a moment before the diff is read again
  await expect(async () => {
    await page.goto('/server/cluster#sync');
    await expect(page.locator(`[data-diff="${slave.id}"]`)).toHaveText('In sync', { timeout: 20_000 });
  }).toPass({ timeout: 120_000, intervals: [5_000] });
  await expect(page.getByText(/changed since last sync/)).toHaveCount(0);
});

test('sync makes a plan that is missing on the slave', async ({ page }) => {
  test.setTimeout(240_000);
  const name = 'sync_test_plan';
  const id = await slaveId(page);
  await gotoPastIntro(page, '/server/cluster');
  const post = (path: string, form: Record<string, string>) => page.evaluate(async ([p, f]) => {
    const token = document.querySelector<HTMLInputElement>('#ms-run input[name="csrf_token"]')!.value;
    const r = await fetch(p as string, { method: 'POST', headers: { 'X-CSRFToken': token }, body: new URLSearchParams(f as Record<string, string>) });
    return r.status;
  }, [path, form] as const);
  const diff = async () => (await (await page.request.get(`/server/cluster/diff?node=${id}&plans=1`)).json()).changes ?? [];

  // without the choice from a settings page a change stays on the master
  await page.context().clearCookies({ name: 'cluster_apply_all' });
  expect(await post('/plans/new', {
    name, description: 'small, cheap', email_limit: '0', max_email_quota: '1', max_email_quota_unit: 'G', max_hourly_email: '10', ftp_limit: '0', domains_limit: '1',
    websites_limit: '1', disk_limit: '1', inodes_limit: '0', db_limit: '1', cpu: '1', ram: '1', bandwidth: '10', feature_set: 'default',
  })).toBe(200);
  try {
    const missing = (await diff()).find((c: any) => c.key === `plan:${name}`);
    expect(missing, 'the plan is only on the master').toBeTruthy();
    expect(missing.old).toBe('');
    expect(await post('/server/cluster/sync', { nodes: id, group_plans: '1' })).toBe(200);
    expect((await diff()).filter((c: any) => c.key === `plan:${name}`)).toEqual([]);
  } finally {
    await page.context().addCookies([{ name: 'cluster_apply_all', value: '1', url: process.env.BASE_URL! }]);
    await post(`/plan/delete/${name}`, {});
    await page.context().clearCookies({ name: 'cluster_apply_all' });
  }
});

test('security pages start with only this server', async ({ page }) => {
  for (const path of ['/security/smtp-restrictions', '/security/bot-control']) {
    await page.goto(path);
    await expect(page.locator('.cluster-apply-open')).toHaveText(/Apply only on this server/);
  }
});

test('Move account asks about a reseller only when the account has one', async ({ page }) => {
  await gotoPastIntro(page, '/server/cluster');
  const field = page.locator('#move_reseller_field');
  await expect(field).toBeHidden();
  // testinguser has no owner on either server
  const from = page.locator('#move_from');
  for (const value of await from.locator('option:not([disabled])').evaluateAll(o => o.map(e => (e as HTMLOptionElement).value).filter(Boolean))) {
    await from.selectOption(value);
    const account = page.locator('#move_account option', { hasText: /^testinguser$/ });
    if (!(await account.count())) continue;
    await page.locator('#move_account').selectOption('testinguser');
    await expect(field).toBeHidden();
  }
});
