import { test, expect, type Page } from '@playwright/test';
import { PANEL_USER, type Snapshot, openUserPanel, restoreOpenpanelSettings, saveOpenpanelSettings, snapshotOpenpanelSettings, waitForPanelReload, withAdminPage } from '../op-settings';

// what users can still do while a list in Settings > OpenPanel > Privacy isn't downloaded

test.describe.configure({ mode: 'serial', timeout: 300_000 });
// .notatld isn't a real ending, so it never is on the list
const DOMAIN = `pwend${Date.now() % 100000}.notatld`;
let original: Snapshot;

async function setServices(page: Page, on: boolean) {
  await page.goto('/settings/open-panel');
  for (const key of ['cloudflare_ranges', 'suffix_list']) {
    const el = page.locator(`#privacy_${key}_switch`);
    await el.evaluate(e => e.scrollIntoView({ block: 'center' }));
    await el.setChecked(on, { force: true });
  }
  await saveOpenpanelSettings(page);
  await waitForPanelReload(page);
}

async function addDomain(user: Page) {
  await user.goto('/domains/new');
  await user.getByRole('textbox', { name: 'Domain*' }).fill(DOMAIN);
  await user.getByRole('button', { name: 'Add Domain' }).click();
}

async function deleteDomain(page: Page) {
  await page.goto(`/domains?q=${DOMAIN}`);
  if (!(await page.locator(`button[data-domain="${DOMAIN}"]`).count())) return;
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post('/domains/delete/toggle', { form: { csrf_token: csrf, domain_name: DOMAIN }, headers: { Referer: page.url() }, timeout: 120_000 });
  await page.goto(`/domains?q=${DOMAIN}`);
  await expect(page.locator(`button[data-domain="${DOMAIN}"]`)).toHaveCount(0);
}

const restrict = (user: Page) => user.locator('form[action="/domains/cloudflare"]:has(input[name="cloudflare_action"][value="enable"])');

test.beforeAll(async ({ browser }, testInfo) => {
  await withAdminPage(browser, testInfo, async page => { original = await snapshotOpenpanelSettings(page); });
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!original) return;
  await withAdminPage(browser, testInfo, async page => {
    await deleteDomain(page);
    await restoreOpenpanelSettings(page, original);
    await waitForPanelReload(page);
  });
});

test('with the lists on, a made up ending is refused and Cloudflare is offered', async ({ page, browser }, testInfo) => {
  await setServices(page, true);
  const user = await openUserPanel(browser, testInfo);
  await addDomain(user);
  await expect(user.locator('body')).toContainText(/unrecognized TLD/i, { timeout: 60_000 });
  await user.goto('/domains');
  test.skip(!(await user.locator('input[name="domain_name"]').count()), `${PANEL_USER} has no domains`);
  expect(await restrict(user).count()).toBeGreaterThan(0);
  await user.context().close();
});

test('with the lists off, any ending can be added and nobody is offered Cloudflare', async ({ page, browser }, testInfo) => {
  await setServices(page, false);
  const user = await openUserPanel(browser, testInfo);
  await addDomain(user);
  await expect(user.getByText(`Domain name ${DOMAIN} added successfully`)).toBeVisible({ timeout: 180_000 });
  await user.goto('/domains');
  await expect(user.getByText(DOMAIN, { exact: true }).first()).toBeVisible();
  await expect(restrict(user)).toHaveCount(0);

  // the button is gone, the address behind it refuses too
  const csrf = await user.locator('input[name="csrf_token"]').first().inputValue();
  const res = await user.request.post('/domains/cloudflare', { form: { csrf_token: csrf, domain_name: DOMAIN, cloudflare_action: 'enable' }, headers: { Referer: user.url() } });
  expect(await res.text()).toContain('Cloudflare-only access is turned off on this server.');
  await user.context().close();
});
