import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureDomains, expectInstallSuccess, panelOlderThan, withProjectPage } from '../helpers';
import { panelFetch, trashItems, waitForSite } from './lib/panel';

// https://github.com/stefanpejcic/OpenPanel/pull/1518, an app goes back to the last working commit when a new one fails

const DOMAIN = 'rollback.tests.openpanel.org';
const APP = 'pwrollback';
const REPO = 'pw-rollback';
// where the panel deploys the repo, the app fetches it into its own folder
const REPO_DIR = '/var/www/html/pw-git-rollback';
const STARTUP_FILE = `/var/www/html/${DOMAIN}/index.js`;

const BASE_URL = process.env.BASE_URL!;
const USERNAME = process.env.PANEL_USERNAME!;

const app = (version: string, status = 200) =>
  `require('http').createServer((q, r) => { r.statusCode = ${status}; r.end('rollback ${version}'); }).listen(3000);\n`;
const CRASHES = `throw new Error('broken on purpose');\n`;

let dir = '';
let repoUrl = '';

test.describe.configure({ mode: 'serial' });

// the runner's own git, the panel's cert is self-signed on some test servers
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'http.sslVerify=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();

function push(code: string, message: string): string {
  fs.writeFileSync(path.join(dir, 'index.js'), code);
  git('add', '.');
  git('commit', '-q', '-m', message);
  git('push', '-q', repoUrl, 'main');
  return git('rev-parse', '--short=7', 'HEAD');
}

async function cleanup(page: Page) {
  await page.goto('/sites');
  await panelFetch(page, 'POST', `/pm2/delete/${DOMAIN}`);
  await page.goto('/git');
  await panelFetch(page, 'POST', '/git', { action: 'delete', repo: REPO }, { form: true });
  // the next install would keep the old .git and its repository url, with the old push password
  const q = new URLSearchParams({ path_param: DOMAIN, mode: 'permanent' });
  for (const [name, type] of [['.git', 'directory'], ['index.js', 'file'], ['package.json', 'file']]) {
    q.append('filename', name);
    q.append('item_type', type);
  }
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
}

async function restart(page: Page) {
  await page.goto(`/website?domain=${DOMAIN}`);
  await page.locator('#restartButton').click();
  await expect(page.getByText('Application restarted successfully.')).toBeVisible({ timeout: 90_000 });
  // the page reloads itself after a restart, that can abort this goto and any fetch from the page
  await expect(async () => { await page.goto('/sites'); }).toPass({ timeout: 60_000 });
}

async function expectStatus(page: Page, status: string, timeout = 4 * 60_000) {
  await expect.poll(async () => (await panelFetch(page, 'GET', `/pm2/last-restart/${APP}`)).json?.status,
    { timeout, intervals: [3000] }).toBe(status);
}

test.beforeAll(async ({ browser }, testInfo) => {
  let old = false;
  await withProjectPage(browser, testInfo, async page => { old = await panelOlderThan(page, '2.1.0'); });
  test.skip(old, 'apps go back to the last working commit since 2.1.0');
  await ensureDomains(browser, testInfo, DOMAIN);
  // a run that failed halfway leaves its app and repository behind
  await withProjectPage(browser, testInfo, cleanup);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-rollback-'));
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!dir) return;
  testInfo.setTimeout(3 * 60_000);
  fs.rmSync(dir, { recursive: true, force: true });
  await withProjectPage(browser, testInfo, cleanup);
});

test('push the first commit to a repository in the panel', async ({ page }) => {
  test.setTimeout(2 * 60_000);
  await page.goto('/git');
  await page.locator('#add-repository').click();
  await page.getByRole('button', { name: /Local repository/i }).click();
  await page.locator('#name').fill(REPO);
  await page.locator('#domain').selectOption(DOMAIN);
  await page.locator('#target_dir').fill(REPO_DIR);
  await page.getByRole('button', { name: 'Create', exact: true }).click();

  const creds = page.locator('#push-credentials');
  await expect(creds).toBeVisible();
  const url = new URL(`/git-http/${USERNAME}/${REPO}.git`, BASE_URL);
  url.username = encodeURIComponent(USERNAME);
  url.password = encodeURIComponent((await creds.locator('code').nth(1).textContent())!.trim());
  repoUrl = url.toString();

  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  git('config', 'user.name', 'Playwright');
  git('config', 'user.email', 'playwright@tests.openpanel.org');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name": "pw-rollback", "version": "1.0.0"}\n');
  push(app('v1'), 'v1');
});

test('install the app from the repository', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await page.goto('/nodejs/install');
  await page.locator('#service_name').fill(APP);
  await page.locator('#port').fill('3000');
  await page.locator('#domain_id').selectOption({ label: DOMAIN });
  await page.locator('#open_git_repo_field').click();
  // from 2.1.3 the form opens on the GitHub account when one is connected
  const byUrl = page.locator('#git_repo_field').getByRole('button', { name: 'Repository URL' });
  if (await page.locator('#via-github').count()) await byUrl.click();
  await page.locator('#git_repo_url').fill(repoUrl);
  // leaving the field looks for a startup file and fills it in, so wait for that before setting ours
  await page.locator('#git_repo_url').blur();
  await expect(page.locator('#git-detect-result i')).toBeVisible({ timeout: 60_000 });
  await page.locator('#startup_file').fill(STARTUP_FILE);
  await page.locator('#installButton').click();
  await expect(page.getByText(/setup completed/i).and(page.locator(':not(pre)'))).toBeVisible({ timeout: 180_000 });
  await expectInstallSuccess(page);
  await waitForSite(page, `https://${DOMAIN}/`, /rollback v1/);
});

test('a commit that crashes is rolled back', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  const good = git('rev-parse', '--short=7', 'HEAD');
  const bad = push(CRASHES, 'crashes');
  await restart(page);
  await expectStatus(page, 'rolled_back');
  await waitForSite(page, `https://${DOMAIN}/`, /rollback v1/);

  await page.goto(`/website?domain=${DOMAIN}`);
  const box = page.locator('#last-restart');
  await expect(box).toContainText('the last working one is running');
  await expect(box).toContainText(bad);
  await expect(box).toContainText(good);
  await expect(box).toContainText('kept crashing');
  await box.locator('summary').click();
  await expect(box.locator('pre')).toContainText('broken on purpose');
});

test('the failed commit is skipped on the next container start', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  // Restart on the Containers page only starts the container again, unlike Restart on the app
  await page.goto('/containers');
  const r = await panelFetch(page, 'POST', `/containers/restart/${APP}`);
  expect(r.status, r.text).toBe(200);
  await waitForSite(page, `https://${DOMAIN}/`, /rollback v1/);
});

test('a commit that only answers 500 is rolled back', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  push(app('v500', 500), 'answers 500');
  await restart(page);
  await expectStatus(page, 'rolled_back');
  await waitForSite(page, `https://${DOMAIN}/`, /rollback v1/);
  await page.goto(`/website?domain=${DOMAIN}`);
  await expect(page.locator('#last-restart')).toContainText('only answered with server errors');
});

test('a fix is deployed', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  push(app('v2'), 'v2');
  await restart(page);
  await expectStatus(page, 'ok');
  await waitForSite(page, `https://${DOMAIN}/`, /rollback v2/);
  await page.goto(`/website?domain=${DOMAIN}`);
  await expect(page.locator('#last-restart')).toHaveCount(0);
});

test('a stopped app stays stopped, also during the check', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  push(CRASHES, 'crashes again');
  await restart(page);
  const stop = await panelFetch(page, 'POST', `/pm2/stop/${APP}`, {}, { form: true });
  expect(stop.status).toBe(200);
  await expectStatus(page, '', 10_000);
  // longer than the check needs to notice the crash and go back
  await page.waitForTimeout(45_000);
  await expectStatus(page, '', 10_000);
  // the proxy hangs or answers 503 while the app is stopped
  const res = await page.goto(`https://${DOMAIN}/`, { timeout: 20_000 }).catch(() => null);
  expect(res?.status() === 200, 'the check started a stopped app').toBe(false);
});

test('remove the app and the repository', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  await cleanup(page);
  await page.goto('/sites');
  await expect(page.getByRole('row').filter({ hasText: DOMAIN })).toHaveCount(0);
  await trashItems(page, '', [{ name: 'pw-git-rollback', type: 'directory' }]);
});
