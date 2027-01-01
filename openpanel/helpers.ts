import { test, expect, type Browser, type Dialog, type Page, type TestInfo } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';

// shared by the specs so each one can set up what it needs instead of relying on another spec running first

// one lock dir per server, shared by all workers on this machine
function lockDir(name: string): string {
  const host = new URL(process.env.BASE_URL!).host.replace(/[^\w.-]/g, '_');
  return path.join(os.tmpdir(), `openpanel-tests-${host}-${name}.lock`);
}

// runs fn while no other worker holds the same lock, a worker killed mid-way leaves the lock behind so old ones are taken over
export async function withLock<T>(name: string, fn: () => Promise<T>, staleMs = 5 * 60_000): Promise<T> {
  const dir = lockDir(name);
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs > staleMs) fs.rmSync(dir, { recursive: true, force: true });
      } catch { /* released meanwhile */ }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the ${name} lock`);
      await new Promise(r => setTimeout(r, 500));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// a page with the project's login and baseURL, for beforeAll/afterAll where the page fixture isn't available
export async function withProjectPage<T>(browser: Browser, testInfo: TestInfo, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext(testInfo.project.use as any);
  try {
    return await fn(await context.newPage());
  } finally {
    await context.close();
  }
}

export async function hasDomain(page: Page, domain: string): Promise<boolean> {
  await page.goto('/domains');
  const names = await page.locator('td[data-sort-col="domain"]').evaluateAll(tds => tds.map(td => td.getAttribute('data-sort-value') || ''));
  return names.some(n => n.toLowerCase() === domain.toLowerCase());
}

// caller must hold the domains lock, the panel and the dashboard counts aren't safe with adds from several workers at once
export async function addDomain(page: Page, domain: string) {
  await page.goto('/domains/new');
  await expect(page).toHaveURL(/domains\/new/);
  await page.getByRole('textbox', { name: 'Domain*' }).fill(domain);
  await page.getByRole('button', { name: 'Add Domain' }).click();
  await expect(page.getByText(`Domain name ${domain} added successfully`)).toBeVisible({ timeout: 60_000 });
  console.log(`Domain added: ${domain}`);
}

// Adding (or deleting) a domain restarts the webserver and recreates php-fpm and the mailserver, which kills
// app installs and mail actions running in other workers. So the setup project adds every domain the parallel
// specs use before they start, and ensureDomain() in a spec only adds one when that spec runs on its own.
// The domains spec, which adds and deletes domains, is in tests/serial/.
export const SUITE_DOMAINS = [
  'shared.tests.openpanel.org',
  'cache.tests.openpanel.org',
  'wp.tests.openpanel.org',
  'waf.tests.openpanel.org',
  'capitalize.tests.openpanel.org',
  'wordpress.tests.openpanel.org',
  'php.tests.openpanel.org',
  'files.tests.openpanel.org',
  'website-builder.tests.openpanel.org',
  'drupal.tests.openpanel.org',
  'joomla.tests.openpanel.org',
  'opencart.tests.openpanel.org',
  'nextcloud.tests.openpanel.org',
  'prestashop.tests.openpanel.org',
  'moodle.tests.openpanel.org',
  'mediawiki.tests.openpanel.org',
  'matomo.tests.openpanel.org',
  'java.tests.openpanel.org',
  'ruby.tests.openpanel.org',
  'nodejs.tests.openpanel.org',
  'rollback.tests.openpanel.org',
  'python.tests.openpanel.org',
  'extras.tests.openpanel.org',
  'flarum.tests.openpanel.org',
  'phpbb.tests.openpanel.org',
  'dokuwiki.tests.openpanel.org',
  'ojs.tests.openpanel.org',
  'sofawiki.tests.openpanel.org',
  'tinyfilemanager.tests.openpanel.org',
  'tinyphotogallery.tests.openpanel.org',
  'dotnet.tests.openpanel.org',
  'phpapp.tests.openpanel.org',
];

// for tests of something new in a version, the suite also runs on servers with an older one; the version is in the user menu
export async function panelOlderThan(page: Page, version: string): Promise<boolean> {
  await page.goto('/dashboard');
  const text = (await page.locator('#popup-menu').first().textContent()) ?? '';
  const have = text.match(/OpenPanel\s+(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  // "latest" when the panel can't tell
  if (!have) return false;
  const want = version.split('.').map(Number);
  const i = have.findIndex((n, k) => n !== want[k]);
  return i >= 0 && have[i] < want[i];
}

// adds the domain unless the account already has it
export async function ensureDomain(page: Page, domain: string) {
  await withLock('domains', async () => {
    if (!(await hasDomain(page, domain))) await addDomain(page, domain);
  });
}

export async function ensureDomains(browser: Browser, testInfo: TestInfo, ...domains: string[]) {
  // the hook can sit in the lock queue while other workers add theirs
  testInfo.setTimeout(Math.max(testInfo.timeout, 15 * 60_000));
  await withProjectPage(browser, testInfo, async page => {
    for (const domain of domains) await ensureDomain(page, domain);
  });
}

// switches a domain to a PHP version unless it's already on it, for specs whose app or script doesn't
// work on the default version yet (the 8.6 image has no redis extension and some installers don't support 8.6)
export async function ensureDomainPhp(browser: Browser, testInfo: TestInfo, domain: string, version: string) {
  await withProjectPage(browser, testInfo, async page => {
    // a version change reloads the webserver, same as adding a domain
    await withLock('domains', async () => {
      await page.goto('/php/domains');
      const row = page.locator('tbody tr').filter({ hasText: domain }).first();
      await expect(row).toBeVisible();
      const current = (await row.locator('td').nth(2).textContent())?.match(/\d+\.\d+/)?.[0];
      if (current === version) return;
      await row.locator('select[name="new_php_version"]').selectOption(version);
      await Promise.all([
        page.waitForResponse(res => res.request().method() === 'POST' && res.status() === 200, { timeout: 90_000 }),
        row.getByRole('button', { name: /change/i }).click(),
      ]);
      await expect(page.getByText(new RegExp(`updated from ${current} to ${version}`, 'i'))).toBeVisible();
      console.log(`${domain} switched from php ${current} to ${version}`);
    });
  });
}

// clicks Install on an app's install page and waits for the outcome; on a failure it fails right away with the
// installer's own output instead of waiting out the whole timeout
export async function runInstaller(page: Page, app: string, timeout: number) {
  const response = page.waitForResponse(
    r => r.url().includes(`/${app}/install`) && r.request().method() === 'POST',
    { timeout },
  );

  // "Latest" makes the server ask GitHub's API, 60 calls an hour per IP run out on repeated runs, so pick the newest listed version instead
  const versionSelect = page.locator(`#${app}_version`);
  if (await versionSelect.count()) {
    const firstVersion = versionSelect.locator('option:not([value=""])').first();
    try {
      await firstVersion.waitFor({ state: 'attached', timeout: 15000 });
      const value = await firstVersion.getAttribute('value');
      if (value) await versionSelect.selectOption(value);
    } catch {
      // the list didn't load, keep Latest
    }
  }

  await page.locator('#installButton').click();

  // the install log <pre> repeats the same text, skip it
  const outcome = page.getByText(/installation completed|install process failed/i).and(page.locator(':not(pre)')).first();
  await expect(outcome).toBeVisible({ timeout });
  const text = (await outcome.textContent()) ?? '';
  if (!/installation completed/i.test(text)) {
    const log = await response.then(r => r.text(), () => '(installer output not available)');
    expect(text, `install failed, installer output:\n${log}`).toMatch(/installation completed/i);
  }
  await expectInstallSuccess(page);
}

// installers stay on the page and show the site + login details instead of redirecting
export async function expectInstallSuccess(page: Page) {
  const card = page.locator('#installSuccess');
  await expect(card).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#succSiteUrl')).toHaveAttribute('href', /^https:\/\//);
  await expect(page.locator('#stepsContainer')).toBeHidden();
  const installPath = new URL(page.url()).pathname;
  await page.waitForTimeout(3000);
  expect(new URL(page.url()).pathname, 'install page should not redirect').toBe(installPath);

  const toggle = page.locator('#installLogToggle');
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.locator('#installLog')).toContainText(/completed/i);
}

// bulk actions bar (templates/partials/_bulk.html + static/js/bulk-actions.js), shared by every page that has row checkboxes

// ticks the row checkbox of each row that contains one of the names
export async function bulkSelect(page: Page, names: string[], rows = 'tbody tr') {
  for (const name of names) {
    const box = page.locator(rows, { hasText: name }).locator('input.bulk-select-box');
    await expect(box, `bulk checkbox for ${name}`).toHaveCount(1);
    await box.check();
  }
  await expect(page.locator('#bulk-actions-bar')).toBeVisible();
}

// same, by the row key the page puts in the checkbox value, for rows whose text isn't unique (sessions from one IP, ids)
export async function bulkSelectKeys(page: Page, keys: string[]) {
  for (const key of keys) {
    const box = page.locator(`tbody input.bulk-select-box[value="${key}"]`);
    await expect(box, `bulk checkbox for ${key}`).toHaveCount(1);
    await box.check();
  }
  await expect(page.locator('#bulk-actions-bar')).toBeVisible();
}

// select all shows the bar with every visible row counted, Clear hides it again
export async function bulkSelectAllAndClear(page: Page) {
  const bar = page.locator('#bulk-actions-bar');
  const boxes = page.locator('tbody input.bulk-select-box:visible');
  const count = await boxes.count();
  expect(count, 'rows with a bulk checkbox').toBeGreaterThan(0);
  await page.getByRole('checkbox', { name: 'Select all' }).first().check();
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(`${count} selected`);
  await bar.getByRole('button', { name: 'Clear' }).click();
  await expect(bar).toBeHidden();
  await expect(page.locator('tbody input.bulk-select-box:checked')).toHaveCount(0);
}

// clicks confirm and returns the bulk reply, the page reloads as soon as it lands so it's read on the way through, a plain waitForResponse loses the body
export async function bulkReply(page: Page, action: string, confirm: () => Promise<void>): Promise<any[]> {
  let status = 0;
  let body: any;
  let replied!: () => void;
  const reply = new Promise<void>(resolve => { replied = resolve; });
  const handler = async (route: any) => {
    const req = route.request();
    if (req.method() !== 'POST' || !(req.postData() ?? '').includes(`"action":"${action}"`)) return route.fallback();
    const response = await route.fetch({ timeout: 120_000 });
    status = response.status();
    body = await response.json().catch(() => ({}));
    await route.fulfill({ response, json: body });
    replied();
  };
  await page.route('**/*', handler);
  const reloaded = page.waitForEvent('load', { timeout: 120_000 });
  await confirm();
  await reply;
  await page.unroute('**/*', handler);
  expect(status, `bulk ${action}: ${JSON.stringify(body)}`).toBe(200);
  expect(Array.isArray(body?.results), `bulk ${action} reply has results: ${JSON.stringify(body)}`).toBe(true);
  const failed = body.results.filter((r: any) => !r.ok);
  expect(failed, `bulk ${action} failed for some items`).toEqual([]);
  await reloaded;
  return body.results;
}

// runs a bulk action on the ticked rows, fails unless every item succeeded, the page reloads with the summary after
// value can pick from a select's options when they depend on the server, e.g. the installed PHP versions
export async function bulkRun(page: Page, action: string, value?: string | ((options: string[]) => string)): Promise<{ item: string; ok: boolean; message: string }[]> {
  const bar = page.locator('#bulk-actions-bar');
  await bar.locator(`[data-bulk-action="${action}"]`).click();
  if (value !== undefined) {
    const input = bar.locator(`[data-bulk-input="${action}"]`);
    await expect(input).toBeVisible();
    if ((await input.evaluate(el => el.tagName)) === 'SELECT') {
      const options = await input.locator('option').evaluateAll(opts => opts.map(o => (o as HTMLOptionElement).value).filter(Boolean));
      await input.selectOption(typeof value === 'function' ? value(options) : value);
    } else {
      await input.fill(typeof value === 'function' ? value([]) : value);
    }
  }
  const results = await bulkReply(page, action, () => bar.locator('button[type="submit"]').click());
  await expect(page.getByText(/completed successfully for all \d+ selected item/i).first()).toBeVisible();
  return results;
}

// a new domain gets its certificate in the background, visiting it over http kicks that off
export async function waitForCert(page: Page, domain: string, timeout = 3 * 60_000) {
  test.info().setTimeout(test.info().timeout + timeout);
  await page.goto(`http://${domain}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await expect(async () => {
    // certificates are issued on demand, an https request is what asks for one
    await page.request.get(`https://${domain}/`, { failOnStatusCode: false, timeout: 15_000 }).catch(() => {});
    await page.goto(`/domains/ssl?domain_name=${domain}`);
    await expect(page.locator('#certData')).toBeVisible({ timeout: 8000 });
  }).toPass({ timeout, intervals: [5000] });
}

export type MenuStyle = 'classic' | 'modern';

// classic menu login, used by the -classic projects
export const AUTH_FILE = path.join(__dirname, '../.auth/session.json');
// same login with the modern menu (menu_style cookie), used by the default projects
export const AUTH_FILE_MODERN = path.join(__dirname, '../.auth/session-modern.json');
// the serial specs' own account, see SERIAL_ACCOUNT
export const AUTH_FILE_SERIAL = path.join(__dirname, '../.auth/session-serial.json');

// tests/serial/ changes things account-wide (stops containers, restarts mysql, switches the language...); with
// SERIAL_USERNAME set (e2e-baseline.sh makes that account and prints it for .env) those specs log in to it and run
// next to the parallel ones, without it they share PANEL_USERNAME and run after them
export const SERIAL_ACCOUNT = !!process.env.SERIAL_USERNAME;
// the serial account has its own domain, a domain can only be on one account; one whose certificate Caddy
// already keeps, Let's Encrypt allows 50 new certificates a week for openpanel.org and the test runs use them up
export const SERIAL_DOMAIN = 'bench.tests.openpanel.org';

export type Account = { username: string; password: string };
export function serialAccount(): Account {
  return {
    username: process.env.SERIAL_USERNAME || process.env.PANEL_USERNAME!,
    password: process.env.SERIAL_PASSWORD || process.env.PANEL_PASSWORD!,
  };
}
export function mainAccount(): Account {
  return { username: process.env.PANEL_USERNAME!, password: process.env.PANEL_PASSWORD! };
}
// the account of the project the current test runs in (metadata.account in playwright.config.ts)
export function panelAccount(): Account {
  let serial = false;
  try { serial = test.info().project.metadata?.account === 'serial'; } catch { /* outside a test */ }
  return serial ? serialAccount() : mainAccount();
}

// logs in with the menu style pinned and saves the session, used by auth.setup.ts and by specs that end every session
export async function saveLogin(browser: Browser, style: MenuStyle, file: string, account: Account = mainAccount()) {
  const BASE_URL = process.env.BASE_URL!;
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  // pin the menu style, so the admin's default menu_style can't change what a project tests
  await context.addCookies([{ name: 'menu_style', value: style, url: BASE_URL }]);
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/login`);
  await page.getByRole('textbox', { name: 'Username' }).fill(account.username);
  await page.getByRole('textbox', { name: 'Password' }).fill(account.password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/.*dashboard/);
  // a fresh account gets the setup wizard and tour over the dashboard, which blocks clicks in every spec
  await page.evaluate(async () => {
    const headers = { 'X-CSRF-Token': (window as any).csrf_token || '' };
    await fetch('/dashboard/onboarding/complete', { method: 'POST', headers });
    await fetch('/dashboard/tour/complete', { method: 'POST', headers });
  });
  await context.storageState({ path: file });
  await context.close();
}

// edit-file can't create missing folders, so make each one in the file manager first, then write the file
export async function makeFile(page: Page, filePath: string, content: string) {
  const parts = filePath.split('/').filter(Boolean);
  const name = parts.pop()!;
  for (let i = 0; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    await page.goto(parent ? `/files/${parent}` : '/files');
    if (await page.locator(`#filemanager_table tbody tr[data-file="${parts[i]}"]`).count()) continue;
    await page.locator('#newFolderButton').click();
    await page.locator('#newfoDrawer #foldername').fill(parts[i]);
    await page.locator('#newfoDrawer button[type="submit"][form="newFolderForm"]').click();
    await expect(page.locator(`#filemanager_table tbody tr[data-file="${parts[i]}"]`)).toBeVisible();
  }
  await page.goto(`/file-manager/edit-file/${[...parts, name].join('/')}?editor=text&new=true`);
  await page.locator('#editor-text').fill(content);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/saved successfully/i).first()).toBeVisible();
}

// data-confirm forms open the opConfirm dialog before submitting
export async function confirmDialog(page: Page) {
  const ok = page.locator('[role=alertdialog] button[data-act="ok"], [role=dialog] button[data-act="ok"]').first();
  await ok.waitFor({ state: 'visible', timeout: 5000 });
  await ok.click();
}

// a visitor's request straight to the panel's server, so it works for names without a DNS record too
export function visit(host: string, urlPath = '/', https_ = false): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const opts = { host: new URL(process.env.BASE_URL!).hostname, port: https_ ? 443 : 80, path: urlPath, headers: { Host: host }, servername: host, rejectUnauthorized: false, timeout: 15_000 };
    const req = (https_ ? https : http).get(opts, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('timeout', () => req.destroy(new Error(`${host}${urlPath} timed out`)));
    req.on('error', reject);
  });
}

// confirms in both themes: the built-in one asks with the browser's dialog, Graphite with a dialog of the page
export async function clickAndConfirm(page: Page, click: () => Promise<void>) {
  let asked = false;
  const accept = (d: Dialog) => { asked = true; d.accept(); };
  page.once('dialog', accept);
  await click();
  if (!asked) await confirmDialog(page);
  page.off('dialog', accept);
}
