import { test, expect, type Page } from '@playwright/test';
import { type Snapshot, PANEL_USER, snapshotOpenpanelSettings, restoreOpenpanelSettings, saveOpenpanelSettings, waitForPanelReload, withAdminPage } from '../op-settings';

// Settings > OpenPanel > Privacy: outside services, each with its own switch, and one button for all of them

test.describe.configure({ mode: 'serial', timeout: 120_000 });
const SWITCHES = ['public_ip_url', 'country_url', 'screenshots', 'favicons', 'temporary_links', 'eol_url', 'vulnerability_check', 'image_versions', 'suffix_list', 'cloudflare_ranges', 'rbl'];
let original: Snapshot;

const open = (page: Page) => page.goto('/settings/open-panel');
const sw = (page: Page, key: string) => page.locator(`#privacy_${key}_switch`);
// the save bar at the bottom can cover a switch that was just scrolled into view
const toggle = async (page: Page, id: string, on: boolean) => {
  const el = page.locator(`#${id}`);
  await el.evaluate(e => e.scrollIntoView({ block: 'center' }));
  await el.setChecked(on, { force: true });
};
const set = (page: Page, key: string, on: boolean) => toggle(page, `privacy_${key}_switch`, on);

test.beforeAll(async ({ browser }, testInfo) => {
  await withAdminPage(browser, testInfo, async page => { original = await snapshotOpenpanelSettings(page); });
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!original) return;
  await withAdminPage(browser, testInfo, async page => {
    await restoreOpenpanelSettings(page, original);
    await waitForPanelReload(page);
  });
});

test('the usage notice is the last widget and Customize has only what is sent to us', async ({ page }) => {
  await page.goto('/dashboard');
  const card = page.locator('#dashboard-widgets > #usage-consent');
  // gone once somebody answered it, or while sharing is off
  test.skip(!(await card.count()), 'the notice was already answered on this server');
  await expect(card).toBeVisible();
  await expect(page.locator('#dashboard-widgets > [data-widget]').last()).toHaveAttribute('data-widget', 'improve');
  await expect(card.getByRole('link', { name: 'See what is sent' })).toHaveAttribute('target', '_blank');
  await card.getByRole('button', { name: 'Customize' }).click();
  const dialog = page.getByRole('dialog', { name: 'OpenPanel services' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('switch', { name: 'Anonymous usage stats' })).toBeChecked();
  await expect(dialog.locator('[name=privacy_eol_url]')).toHaveCount(1);
  for (const other of ['privacy_public_ip_url', 'privacy_suffix_list', 'privacy_cloudflare_ranges', 'privacy_favicons', 'privacy_image_versions', 'privacy_rbl', 'gravatar', 'pagespeed_check']) {
    await expect(dialog.locator(`[name=${other}]`), other).toHaveCount(0);
  }
  await expect(dialog.getByRole('link', { name: 'Privacy settings' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('every service has a switch and says what it receives', async ({ page }) => {
  await open(page);
  for (const key of SWITCHES) {
    await expect(sw(page, key), key).toBeAttached();
    await expect(sw(page, key).locator('xpath=ancestor::li').locator('dt'), key).toHaveText(['Sends:', 'To:', 'Used for:', 'If off:']);
  }
  await expect(page.locator('#pagespeed_check option')).toHaveText(['All websites', 'Only with an API key', 'Off']);
  await expect(page.getByRole('link', { name: 'All services and how to turn them off' })).toHaveAttribute('href', /outside-services/);
});

test('website icons can come from another service', async ({ page }) => {
  await open(page);
  await page.fill('#favicons', 'https://icons.example.com/?d=');
  await saveOpenpanelSettings(page);
  await open(page);
  await expect(page.locator('#favicons')).toHaveValue('https://icons.example.com/?d=');
  await expect(sw(page, 'favicons').locator('xpath=ancestor::li')).toContainText('icons.example.com');
  await page.fill('#favicons', '');
  await saveOpenpanelSettings(page);
  await open(page);
  await expect(page.locator('#favicons')).toHaveValue('');
  await expect(sw(page, 'favicons')).toBeChecked();
});

test('one service goes off and on by itself', async ({ page }) => {
  await open(page);
  await set(page, 'favicons', false);
  await set(page, 'image_versions', false);
  await saveOpenpanelSettings(page);
  await open(page);
  await expect(sw(page, 'favicons')).not.toBeChecked();
  await expect(sw(page, 'image_versions')).not.toBeChecked();
  await expect(sw(page, 'eol_url')).toBeChecked();

  // no list of versions, the admin types one
  await page.goto('/services/limits');
  await expect(page.locator('select[x-data^="hubTagSelect"]')).toHaveCount(0);

  await open(page);
  await set(page, 'favicons', true);
  await set(page, 'image_versions', true);
  await saveOpenpanelSettings(page);
  await open(page);
  await expect(sw(page, 'favicons')).toBeChecked();
  await expect(sw(page, 'image_versions')).toBeChecked();
});

test('usage stats show the report and sharing can be off on its own', async ({ page }) => {
  await open(page);
  await toggle(page, 'usage_stats', true);
  await page.getByRole('button', { name: 'See the next report' }).click();
  await expect(page.locator('#usage-report-preview')).toHaveText(/"install_id"|there is no report/);
  await toggle(page, 'usage_stats_share', false);
  await saveOpenpanelSettings(page);
  await open(page);
  await expect(page.locator('#usage_stats')).toBeChecked();
  await expect(page.locator('#usage_stats_share')).not.toBeChecked();
  await page.goto('/dashboard');
  await expect(page.locator('#usage-consent')).toHaveCount(0);
});

test('the button turns everything off, and nothing changes before saving', async ({ page }) => {
  await open(page);
  await page.locator('#privacy_all_off').click();
  await expect(page.locator('#privacy_all_off_note')).toBeVisible();
  for (const key of SWITCHES) await expect(sw(page, key), key).not.toBeChecked();
  await expect(page.locator('#pagespeed_check')).toHaveValue('no');
  await expect(page.locator('#avatar_type')).not.toHaveValue('gravatar');
  await open(page);
  await expect(sw(page, 'eol_url')).toBeChecked();

  await page.locator('#privacy_all_off').click();
  await saveOpenpanelSettings(page);
  await open(page);
  for (const key of SWITCHES) await expect(sw(page, key), key).not.toBeChecked();
  await expect(page.locator('#password_breach_check_switch')).not.toBeChecked();
  await expect(page.locator('#usage_stats_share')).not.toBeChecked();
  // the panel can't look up its own address, so it's saved
  await expect(page.locator('#public_ip_url')).toHaveValue(/^[0-9a-f.:]+$/i);

  const outside: string[] = [];
  const own = new URL(page.url()).hostname;
  page.on('request', r => { const h = new URL(r.url()).hostname; if (/^https?:/.test(r.url()) && h !== own) outside.push(r.url()); });
  for (const path of ['/dashboard', '/websites', '/users', '/settings/open-panel']) await page.goto(path, { waitUntil: 'networkidle' });
  // GitHub stays, updates come from there too
  expect(outside.filter(u => !/^https:\/\/(raw\.githubusercontent|api\.github)\.com\//.test(u)), 'the browser asks nobody else').toEqual([]);
});

test('without the Cloudflare IP ranges domains can not be restricted to Cloudflare', async ({ page }) => {
  await open(page);
  await set(page, 'cloudflare_ranges', false);
  await saveOpenpanelSettings(page);
  await page.goto('/domains');
  const domain = await page.locator('button[data-domain]').first().getAttribute('data-domain');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const res = await page.request.post('/domains/cloudflare/toggle', { form: { csrf_token: csrf, domain_name: domain!, cloudflare_action: 'enable' }, headers: { Referer: page.url() } });
  expect(await res.text()).toContain('Cloudflare IP ranges are turned off');
  await expect(async () => {
    if (await page.locator('#domain-menu').isHidden()) await page.locator(`button[data-domain="${domain}"]`).click();
    await expect(page.locator('#domain-menu')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.locator('.domain-menu-cloudflare')).toBeHidden();
  await open(page);
  await set(page, 'cloudflare_ranges', true);
  await saveOpenpanelSettings(page);
  await page.goto('/domains');
  // a scroll closes the menu, also the one that brings the button into view
  await expect(async () => {
    if (await page.locator('#domain-menu').isHidden()) await page.locator(`button[data-domain="${domain}"]`).click();
    await expect(page.locator('.domain-menu-cloudflare')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
});

test('the next report is about this week and has no names in it', async ({ page }) => {
  await page.goto('/domains');
  const domains = await page.locator('button[data-domain]').evaluateAll(all => all.map(b => (b as HTMLElement).dataset.domain!));
  await open(page);
  await page.getByRole('button', { name: 'See the next report' }).click();
  const preview = page.locator('#usage-report-preview');
  await expect(preview).toHaveText(/"install_id"/);
  const text = (await preview.textContent())!;
  const report = JSON.parse(text);
  expect(report).not.toHaveProperty('month');
  expect(report.week).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const monday = new Date(`${report.week}T00:00:00Z`);
  expect(monday.getUTCDay(), 'a week starts on Monday').toBe(1);
  // two days of room for the server's time zone
  expect(Math.abs(Date.now() - monday.getTime())).toBeLessThan(9 * 86_400_000);
  expect(report.totals.os).toMatch(/^[a-z]+ [\d.]+$/);
  expect(report.totals.users).toBeGreaterThan(0);
  for (const name of [PANEL_USER, new URL(page.url()).hostname, ...domains]) expect(text, name).not.toContain(name);
});

// the answer the dialog sends, it works also when the notice is gone
async function answer(page: Page, form: string) {
  await page.goto('/settings/open-panel');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  return page.request.post('/dashboard/usage-consent', { data: `csrf_token=${encodeURIComponent(csrf)}&${form}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: page.url() }, maxRedirects: 0 });
}

test('Customize turns off what it shows and leaves the rest alone', async ({ page }) => {
  await open(page);
  for (const key of ['eol_url', 'vulnerability_check', 'favicons', 'suffix_list', 'rbl']) await set(page, key, true);
  await toggle(page, 'usage_stats', true);
  await toggle(page, 'usage_stats_share', true);
  await saveOpenpanelSettings(page);

  // favicons, domain endings and blocklists aren't in the dialog, so a form that names them changes nothing
  expect((await answer(page, 'share=custom&usage_stats_share=on&shown=eol_url&shown=vulnerability_check&privacy_vulnerability_check=yes&shown=favicons&shown=suffix_list&privacy_rbl=no')).status()).toBe(303);
  await open(page);
  await expect(sw(page, 'eol_url')).not.toBeChecked();
  for (const key of ['vulnerability_check', 'favicons', 'suffix_list', 'rbl']) await expect(sw(page, key), key).toBeChecked();
  await expect(page.locator('#usage_stats_share')).toBeChecked();
  await page.goto('/dashboard');
  await expect(page.locator('#usage-consent'), 'an answered notice is gone').toHaveCount(0);

  await open(page);
  await set(page, 'eol_url', true);
  await saveOpenpanelSettings(page);
});

test('Turn off stops only the sharing, an unknown answer changes nothing', async ({ page }) => {
  expect((await answer(page, 'share=maybe')).status()).toBe(400);
  await open(page);
  await expect(page.locator('#usage_stats_share')).toBeChecked();
  expect((await answer(page, 'share=off')).status()).toBe(303);
  await open(page);
  await expect(page.locator('#usage_stats')).toBeChecked();
  await expect(page.locator('#usage_stats_share')).not.toBeChecked();
});
