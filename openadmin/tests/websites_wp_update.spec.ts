import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { createUser, deleteUser, loginAsUser, withAdminPage } from '../op-settings';

// WordPress updates from /websites: older WordPress sites of two accounts are updated from the row menu and with the bulk action,
// the row says why when an update fails and the owner sees the update in the activity log

test.describe.configure({ mode: 'serial' });
// a click that waits forever would eat the whole test and leave the stopped container down
test.use({ actionTimeout: 30_000 });

const stamp = Date.now() % 100000;
// two existing accounts for a server that can't have more of them (Community), only the domains made here are removed from them, each needs room for 2 more sites
const EXISTING = (process.env.WP_UPDATE_USERS || '').split(',').map(u => u.trim()).filter(Boolean);
const [USER_A, USER_B] = EXISTING.length === 2 ? EXISTING : [`pwwpa${stamp}`, `pwwpb${stamp}`];
const domainOf = (user: string) => `wpupd-${user}.tests.openpanel.org`;
const SITE_A = domainOf(USER_A);
const BLOG_A = `${SITE_A}/blog`;
const SITE_B = domainOf(USER_B);
const SITES = [SITE_A, BLOG_A, SITE_B];

let old = '';
let newest = '';
let started = false;
let stoppedPhp = '';

const row = (page: Page, site: string) => page.locator('#websites_table tbody tr').filter({ has: page.locator(`a[href="http://${site}"]`) });
const version = (page: Page, site: string) => row(page, site).locator('td[data-col="version"]');
const updateItem = (page: Page) => page.getByRole('menuitem', { name: /^Update WordPress to / });

async function openList(page: Page) {
  await page.goto('/websites?q=wpupd-');
  await expect(row(page, SITE_A)).toBeVisible();
}

async function openMenu(page: Page, site: string) {
  const button = page.getByRole('button', { name: `Actions for ${site}`, exact: true });
  // set once the scripts of the page run, a click before that does nothing
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // the menu closes when the page scrolls, so it is scrolled before the click
  await button.hover();
  await page.waitForTimeout(200);
  await button.click();
  await expect(page.getByRole('menuitem', { name: 'Detach' })).toBeVisible();
}

// the page swaps the row in by itself, a reload here would hide it when it doesn't
async function waitForUpdates(page: Page) {
  await expect(page.locator('[data-wp-updating]')).toHaveCount(0, { timeout: 5 * 60_000 });
}

async function updateFromMenu(page: Page, site: string) {
  await openMenu(page, site);
  await updateItem(page).click();
  await expect(page.getByText(`Update WordPress on ${site} to`)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText(`Updating WordPress on ${site},`)).toBeVisible();
  await waitForUpdates(page);
}

async function addDomain(panel: Page, domain: string) {
  await panel.goto('/domains/new');
  await panel.getByRole('textbox', { name: 'Domain*' }).fill(domain);
  await panel.getByRole('button', { name: 'Add Domain' }).click();
  await expect(panel.getByText(`Domain name ${domain} added successfully`)).toBeVisible({ timeout: 180_000 });
}

async function installOldWordPress(panel: Page, site: string) {
  const [domain, folder] = site.split('/');
  await panel.goto('/wordpress/install');
  const versions = panel.locator('#wordpress_version option:not([value=""])');
  await expect.poll(() => versions.count(), { timeout: 30_000 }).toBeGreaterThan(1);
  newest = (await versions.nth(0).getAttribute('value'))!;
  old = (await versions.nth(1).getAttribute('value'))!;

  await panel.locator('#domain_id').selectOption({ label: domain });
  await panel.locator('#wordpress_version').selectOption(old);
  if (folder) await panel.locator('#subdirectory').fill(folder);
  await panel.locator('#website_name').fill('Update me');
  await panel.locator('#admin_email').fill(`admin@${domain}`);
  await panel.locator('#admin_username').fill('admin');
  await panel.locator('#admin_password').fill('b67sf97sfs3sedf45');
  const reply = panel.waitForResponse(r => r.url().includes('/wordpress/install') && r.request().method() === 'POST', { timeout: 10 * 60_000 });
  await panel.locator('#installButton').click();
  expect(await (await reply).text(), `installing WordPress ${old} on ${site}`).toMatch(/WordPress installation completed/i);
}

async function adminPost(page: Page, path: string, form: Record<string, string>) {
  await page.goto('/websites');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post(path, { form: { csrf_token: csrf, ...form }, headers: { Referer: page.url() }, timeout: 180_000 });
}

// existing accounts only lose what this spec made, its sites with their databases and its domain, the empty folder of the domain stays
async function removeSites(browser: Browser, testInfo: TestInfo, user: string) {
  const domain = domainOf(user);
  const panel = await loginAsUser(browser, testInfo, user);
  await panel.goto('/wordpress');
  const left = await panel.evaluate(async ([items]) => {
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': (window as any).csrf_token };
    const r = await fetch('/wordpress/bulk', { method: 'POST', headers, body: JSON.stringify({ action: 'delete', items }) });
    return ((await r.json()).results ?? []).filter((s: any) => !s.ok && !/not found/i.test(s.message)).map((s: any) => `${s.item}: ${s.message}`);
  }, [SITES.filter(s => s.split('/')[0] === domain).reverse()]);
  await panel.context().close();
  expect(left, 'sites that could not be uninstalled').toEqual([]);
  await withAdminPage(browser, testInfo, async page => { await adminPost(page, '/domains/delete/toggle', { domain_name: domain }); });
}

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(30 * 60_000);
  await withAdminPage(browser, testInfo, async page => {
    await page.goto('/websites');
    test.skip(await page.locator('[data-bulk-action="update"]').count() === 0, 'this OpenAdmin has no WordPress updates on /websites yet');
    started = true;
    // the basic feature set has no activity log
    if (EXISTING.length !== 2) for (const user of [USER_A, USER_B]) await createUser(page, user, undefined, 'Developer plus');
  });
  for (const user of [USER_A, USER_B]) {
    const panel = await loginAsUser(browser, testInfo, user);
    await addDomain(panel, domainOf(user));
    for (const site of SITES.filter(s => s.split('/')[0] === domainOf(user))) await installOldWordPress(panel, site);
    await panel.context().close();
  }
  console.log(`WordPress ${old} installed on ${SITES.join(', ')}, newest is ${newest}`);
});

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(10 * 60_000);
  if (!started) return;
  if (stoppedPhp) await withAdminPage(browser, testInfo, page => adminPost(page, `/containers/${USER_B}/start/${stoppedPhp}`, {}));
  for (const user of [USER_A, USER_B]) {
    if (EXISTING.length === 2) await removeSites(browser, testInfo, user);
    else await withAdminPage(browser, testInfo, page => deleteUser(page, user));
  }
});

test('older WordPress sites are marked and have Update in their menu', async ({ page }) => {
  await openList(page);
  for (const site of SITES) {
    await expect(version(page, site)).toContainText(old);
    await expect(version(page, site)).toContainText(/ available/);
    await openMenu(page, site);
    await expect(updateItem(page)).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('a failed update says why on the row and can be tried again', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  const stats = (await (await page.request.get(`/containers/stats/${USER_B}`)).json()).container_stats ?? [];
  const php = stats.map((c: any) => c.Name as string).find((n: string) => /^php-fpm-|litespeed$/.test(n));
  expect(php, `no PHP container of ${USER_B} is running`).toBeTruthy();

  stoppedPhp = php;
  expect((await adminPost(page, `/containers/${USER_B}/stop/${php}`, {})).status()).toBeLessThan(400);
  try {
    await openList(page);
    await updateFromMenu(page, SITE_B);
    const text = await version(page, SITE_B).innerText();
    test.skip(/Command 'websites-update' not found/.test(text), 'opencli on this server is older than websites-update');
    expect(text).toContain(`container ${php} of user ${USER_B} is not running`);
    expect(text).toContain(old);
  } finally {
    expect((await adminPost(page, `/containers/${USER_B}/start/${php}`, {})).status()).toBeLessThan(400);
    stoppedPhp = '';
  }
  await openList(page);
  await openMenu(page, SITE_B);
  await expect(updateItem(page)).toBeVisible();
});

test('one site is updated from its menu', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await openList(page);
  await updateFromMenu(page, SITE_A);
  await expect(version(page, SITE_A)).toHaveText(new RegExp(`^\\s*${newest.replace(/\./g, '\\.')}\\s*$`));
  await openMenu(page, SITE_A);
  await expect(updateItem(page)).toHaveCount(0);
  // the other site in the same domain is left alone
  await expect(version(page, BLOG_A)).toContainText(old);
});

test('bulk update covers sites of several users and leaves out the newest ones', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await openList(page);
  for (const site of SITES) await page.getByRole('checkbox', { name: `Select ${site}`, exact: true }).check();
  await page.locator('[data-bulk-action="update"]:visible').click();
  // the page reloads right after the answer, so what was sent and the message after it are checked
  const sent = page.waitForRequest(r => r.url().endsWith('/websites/bulk'));
  await page.getByRole('button', { name: 'Confirm', exact: true }).last().click();
  expect((await sent).postDataJSON().items).toHaveLength(2);
  const flash = page.getByText(/Update WordPress: started for 2 selected item/);
  await expect(flash).toContainText(BLOG_A);
  await expect(flash).toContainText(SITE_B);
  await waitForUpdates(page);
  for (const site of SITES) await expect(version(page, site)).toHaveText(new RegExp(`^\\s*${newest.replace(/\./g, '\\.')}\\s*$`));
});

test('updated sites work and their owner sees the update in the activity log', async ({ browser }, testInfo) => {
  test.setTimeout(5 * 60_000);
  const panel = await loginAsUser(browser, testInfo, USER_B);
  await panel.goto(`/account/activity?search=${SITE_B}`);
  await expect(panel.locator('main')).toContainText(`${SITE_B} updated from ${old} to ${newest} by the administrator`);
  await panel.goto(`/website?domain=${SITE_B}`);
  await expect(panel.locator('main')).toContainText(newest);
  await panel.context().close();
});

test('an unknown website is refused', async ({ page }) => {
  const res = await adminPost(page, '/websites/update', { id: '99999999' });
  expect(await res.text()).toContain('Website not found.');
});
