import { test, expect, type Page } from '@playwright/test';
import { createUser, deleteUser, loginAsUser, withAdminPage } from '../op-settings';

// a plan with every limit at 1 is created through the form, a user on it tries to go over each limit
// in the user panel, the plan is edited and the user gets the new limit right away, all of it is removed after
// CPU, memory, disk, inodes, port speed and hourly emails are set on the account, for those saving asks if existing users get them too

test.describe.configure({ mode: 'serial', timeout: 180_000 });

const stamp = Date.now() % 100000;
const PLAN = `pwplan${stamp}`;
const USER = `pwlim${stamp}`;
const DOMAIN = `pwlim${stamp}.example.com`;
const DOMAIN2 = `pwlim${stamp}-b.example.com`;
let planId = '';
let user: Page;

const LIMITS = {
  description: `PW limits ${stamp}`, domains_limit: '1', websites_limit: '1', db_limit: '1', email_limit: '1', ftp_limit: '1',
  disk_limit: '3', inodes_limit: '250000', cpu: '1', ram: '1', bandwidth: '50', max_email_quota: '1', max_hourly_email: '25',
  upsell_url: `https://example.com/upgrade-${stamp}`,
};
let upsellPlan = '';

async function planRow(page: Page) {
  await page.goto('/plans');
  return page.locator('tbody tr').filter({ has: page.locator(`input[value="${PLAN}"]`) });
}

async function fillPlan(page: Page, values: Record<string, string>) {
  for (const [k, v] of Object.entries(values)) {
    const el = page.locator(`[name="${k}"]`).first();
    if (await el.evaluate(e => e.tagName) === 'SELECT') await el.selectOption(v);
    else await el.fill(v);
  }
}

const applyDialog = (page: Page) => page.getByRole('dialog', { name: 'Apply new limits to existing users?' });

async function savePlan(page: Page, values: Record<string, string>) {
  await page.goto(`/plans/${planId}`);
  await fillPlan(page, values);
  // the unsaved changes bar has a button with the same name
  await page.locator('#plan-edit-form').getByRole('button', { name: 'Save changes' }).click();
}

// the CPU limit the account really runs with, the user's page reads it from the cgroup
async function expectUserCores(page: Page, cores: number) {
  await page.goto(`/users/${USER}`);
  await expect(page.locator('main')).toContainText(`on the plan, ${cores} cores now`, { timeout: 5_000 });
}

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  await user?.context().close();
  await withAdminPage(browser, testInfo, async page => {
    await deleteUser(page, USER);
    const row = await planRow(page);
    if (await row.count()) {
      const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
      await page.request.post(`/plan/delete/${encodeURIComponent(PLAN)}`, { form: { csrf_token: csrf }, headers: { Referer: page.url() } });
    }
  });
});

test('a plan is created with every limit', async ({ page }) => {
  await page.goto('/plans/new');
  // any other plan is the upgrade
  const upsell = page.locator('select[name="upsell_plan_id"] option').filter({ hasNotText: /^\s*$/ });
  const opt = await upsell.evaluateAll(o => o.map(x => ({ v: (x as HTMLOptionElement).value, t: x.textContent?.trim() ?? '' })).find(x => x.v));
  await fillPlan(page, { name: PLAN, ...LIMITS, ...(opt ? { upsell_plan_id: opt.v } : {}) });
  upsellPlan = opt?.t ?? '';
  await page.locator('form button[type="submit"]').last().click();
  await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 60_000 });
  const row = await planRow(page);
  await expect(row).toHaveCount(1);
  planId = (await row.locator('td').nth(1).innerText()).trim();
  await expect(row).toContainText(LIMITS.description);
  await expect(row).toContainText('1 GB');
  await expect(row).toContainText('50 mbits');

  // the edit form shows every value back
  await page.goto(`/plans/${planId}`);
  for (const [k, v] of Object.entries(LIMITS)) {
    await expect(page.locator(`[name="${k}"]`).first(), k).toHaveValue(new RegExp(`^${v}(\\.0+)?\\s*(G|GB)?$`, 'i'));
  }
  await expect(page.locator('.op-page-header')).toContainText('No users on this plan.');
});

test('the new plan form copies the limits of an existing plan', async ({ page }) => {
  await page.goto('/plans/new');
  await expect(page.locator('#cpu')).toHaveValue('');
  await page.locator('#copy_from').selectOption(planId);
  for (const k of ['domains_limit', 'websites_limit', 'disk_limit', 'inodes_limit', 'cpu', 'ram', 'bandwidth', 'max_email_quota', 'max_hourly_email'] as const) {
    await expect(page.locator(`[name="${k}"]`), k).toHaveValue(new RegExp(`^${LIMITS[k]}(\\.0+)?$`));
  }
  // the copy still needs a name of its own
  await expect(page.locator('#name')).toHaveValue('');
});

test('a plan that can not be created keeps what was typed in', async ({ page }) => {
  await page.goto('/plans/new');
  await page.locator('#copy_from').selectOption(planId);
  await fillPlan(page, { name: PLAN, ftp_limit: '77', max_email_quota: '250M' });
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByRole('alert').first()).toContainText('already exists', { timeout: 60_000 });
  await expect(page.locator('#name')).toHaveValue(PLAN);
  await expect(page.locator('#ftp_limit')).toHaveValue('77');
  await expect(page.locator('#max_email_quota')).toHaveValue('250');
  await expect(page.locator('#max_email_quota_unit')).toHaveValue('M');
});

test('the no limit button sets 0 and puts the number back, over the capacity of the server there is a warning', async ({ page }) => {
  await page.goto(`/plans/${planId}`);
  const button = page.getByRole('button', { name: 'No limit for CPU' });
  await button.click();
  await expect(page.locator('#cpu')).toHaveValue('0');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect(page.locator('#cpu')).toHaveValue(/^1(\.0+)?$/);
  await expect(page.getByText(/^This server has \d+ cores$/)).toBeVisible();
  await page.locator('#cpu').fill('5000');
  await expect(page.getByText(/^More than this server has, \d+ cores$/)).toBeVisible();
});

test('a user on the plan gets its CPU and memory limits', async ({ page, browser }, testInfo) => {
  test.setTimeout(420_000);
  await createUser(page, USER, undefined, PLAN);
  user = await loginAsUser(browser, testInfo, USER);
  await user.goto('/server/usage/history');
  await expect(user.locator('main')).toContainText(/1(\.0)? cores?/);
});

test('domains limit', async () => {
  test.setTimeout(240_000);
  await user.goto('/domains/new');
  await user.getByRole('textbox', { name: 'Domain*' }).fill(DOMAIN);
  await user.getByRole('button', { name: 'Add Domain' }).click();
  await expect(user.getByText(`Domain name ${DOMAIN} added successfully`)).toBeVisible({ timeout: 120_000 });
  await user.goto('/domains/new');
  await user.getByRole('textbox', { name: 'Domain*' }).fill(DOMAIN2);
  await user.getByRole('button', { name: 'Add Domain' }).click();
  // the reason is in the log, which opens on its own after an error
  await expect(user.locator('#statusMessage')).toContainText(/domain limit reached|maximum allowed number of domains/i, { timeout: 120_000 });
  await expect(user.locator('#statusMessage')).toBeVisible();
});

test('at a limit the upgrade page offers the upsell plan and URL', async () => {
  test.skip(!upsellPlan, 'there is no other plan to upgrade to');
  await user.goto('/dashboard/upgrade');
  await expect(user.locator(`a[href="${LIMITS.upsell_url}"]`).first()).toBeVisible();
  await expect(user.locator('main')).toContainText(upsellPlan);
});

test('databases limit', async () => {
  // a new account's MariaDB starts in the background on first visit, the form shows once it's up
  await expect(async () => {
    await user.goto('/mysql/new');
    await expect(user.locator('#database_name')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 170_000, intervals: [10_000] });
  await user.locator('#database_name').fill('pwdb1');
  await user.getByRole('button', { name: 'Create Database' }).click();
  await expect(user).toHaveURL(/created=/, { timeout: 60_000 });
  // at the limit a second one is refused, either straight away on the page or when submitted
  await user.goto('/mysql/new');
  const button = user.getByRole('button', { name: 'Create Database' });
  if (await user.locator('#database_name').isVisible() && await button.isEnabled()) {
    await user.locator('#database_name').fill('pwdb2');
    await button.click();
  }
  await expect(user.getByText(/database limit reached|maximum number of databases/i).first()).toBeVisible({ timeout: 30_000 });
  await user.goto('/mysql');
  expect(await user.content()).not.toContain('pwdb2"');
});

test('email accounts limit and max mailbox size', async () => {
  test.setTimeout(240_000);
  await user.goto('/emails/new');
  // the mailbox size can't go over the plan's max_email_quota
  await expect(user.getByText(`Maximum allowed: ${LIMITS.max_email_quota}G`)).toBeVisible();
  for (const [i, ok] of [[1, true], [2, false]] as const) {
    await user.goto('/emails/new');
    await user.locator('[name="username"]').fill(`pw${i}`);
    await user.locator('[name="password"]').fill('Pw-Mail-Pass-2026!');
    await user.getByRole('button', { name: /create email/i }).click();
    if (ok) await expect(user.getByText(/created|added/i).first()).toBeVisible({ timeout: 120_000 });
    else await expect(user.getByText(/email account limit reached|max number of email accounts/i).first()).toBeVisible({ timeout: 60_000 });
  }
});

test('FTP accounts limit', async ({ page }) => {
  test.setTimeout(300_000);
  // the FTP server may have been stopped by another test, it's started the way the Services page does
  await page.goto('/services');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post('/service/start/openadmin_ftp', { form: { csrf_token: csrf }, headers: { Referer: page.url() }, timeout: 120_000 });
  await expect(async () => {
    await user.goto('/ftp/new');
    await expect(user.locator('form[action="/ftp/new"]')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 120_000, intervals: [5_000] });
  for (const [i, ok] of [[1, true], [2, false]] as const) {
    await user.goto('/ftp/new');
    await user.locator('[name="username"]').fill(`pwftp${i}`);
    await user.locator('[name="password"]').fill('Pw-Ftp-Pass-2026!');
    await user.locator('form[action="/ftp/new"] button[type="submit"]').click();
    if (ok) await expect(user).toHaveURL(/created=/, { timeout: 120_000 });
    else await expect(user.getByText('FTP account limit reached for your hosting plan.')).toBeVisible({ timeout: 60_000 });
  }
});

test('editing the plan raises the limit for its users right away', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`/plans/${planId}`);
  await fillPlan(page, { db_limit: '2' });
  await page.locator('form button[type="submit"]').last().click();
  await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 120_000 });
  await page.goto(`/plans/${planId}`);
  await expect(page.locator('[name="db_limit"]')).toHaveValue('2');

  await user.goto('/mysql/new');
  await user.locator('#database_name').fill('pwdb2');
  await user.getByRole('button', { name: 'Create Database' }).click();
  await expect(user).toHaveURL(/created=/, { timeout: 60_000 });
});

test('the edit page counts the users on the plan and links to them', async ({ page }) => {
  await page.goto(`/plans/${planId}`);
  const link = page.locator('.op-page-header').getByRole('link', { name: '1 user', exact: true });
  await expect(link).toHaveAttribute('href', `/users?plan=${PLAN}`);
  await expect(page.locator('.op-page-header').getByRole('link', { name: USER, exact: true })).toHaveAttribute('href', `/users/${USER}`);
});

test('a limit that is read from the plan is saved without asking', async ({ page }) => {
  await savePlan(page, { domains_limit: '2' });
  await expect(page.getByRole('alert').first()).toContainText(/updated/i, { timeout: 60_000 });
  await expect(applyDialog(page)).toHaveCount(0);
});

test('Cancel in the apply dialog saves nothing', async ({ page }) => {
  await savePlan(page, { cpu: '2' });
  // it says what changes and who is on the plan
  await expect(applyDialog(page)).toContainText('1 user is already on this plan. Apply the new CPU to existing users too');
  await expect(applyDialog(page).getByRole('link', { name: USER, exact: true })).toHaveAttribute('href', `/users/${USER}`);
  await applyDialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(applyDialog(page)).toHaveCount(0);
  await expect(page.locator('#cpu')).toHaveValue('2');
  await page.goto(`/plans/${planId}`);
  await expect(page.locator('#cpu')).toHaveValue(/^1(\.0+)?$/);
});

test('Only new users changes the plan and leaves the user on it alone', async ({ page }) => {
  await expectUserCores(page, 1);
  await savePlan(page, { cpu: '2' });
  await applyDialog(page).getByRole('button', { name: 'Only new users' }).click();
  await expect(page.getByRole('alert').first()).toContainText('not applied to 1 users', { timeout: 60_000 });
  await page.goto(`/plans/${planId}`);
  await expect(page.locator('#cpu')).toHaveValue(/^2(\.0+)?$/);
  // plan-apply runs in the background, give a wrong one time to show up
  await page.waitForTimeout(10_000);
  await expectUserCores(page, 1);
});

test('Apply to existing users changes the limit of the user on the plan', async ({ page }) => {
  await savePlan(page, { cpu: '3' });
  await applyDialog(page).getByRole('button', { name: 'Apply to existing users' }).click();
  await expect(page.getByRole('alert').first()).toContainText('Applying new limits to 1 users', { timeout: 60_000 });
  await expect(() => expectUserCores(page, 3)).toPass({ timeout: 60_000 });
});

test('a plan in use can not be deleted', async ({ page }) => {
  const row = await planRow(page);
  await row.locator('input[type="checkbox"]').check();
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post(`/plan/delete/${encodeURIComponent(PLAN)}`, { form: { csrf_token: csrf }, headers: { Referer: page.url() } });
  await expect(await planRow(page)).toHaveCount(1);
});
