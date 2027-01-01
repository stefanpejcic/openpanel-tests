import { test, expect } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { panelFetch } from './lib/panel';

// pages and the data behind them that no other spec opens, and that none of them answers without a login

const DOMAIN = 'shared.tests.openpanel.org';
test.describe.configure({ timeout: 90_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

const DATA: [string, string[]][] = [
  ['/json/resource_usage', ['cpu', 'bandwidth']],
  ['/json/disk_inodes', ['inodes_used', 'disk_used']],
  ['/dashboard/tour/i18n', ['Next', 'Finish']],
  ['/waf/account', ['enabled']],
  ['/ai/info', ['configured', 'limit']],
  ['/json/containers/images', ['count', 'size']],
  ['/json/folders/', ['folders']],
  ['/php/domains/merge', ['suggestions']],
  ['/mysql/configuration/recommendations', ['recommendations']],
  ['/postgresql/configuration/recommendations', ['recommendations']],
  [`/json/waf/${DOMAIN}`, ['blocks', 'domain']],
  [`/json/visitors/${DOMAIN}`, ['count', 'domain']],
  [`/server/bot-control/${DOMAIN}/summary`, ['requests']],
  ['/sites/updates', ['wordpress']],
];

test('the data behind the pages comes as JSON with its fields', async ({ page }) => {
  await page.goto('/dashboard');
  const wrong: string[] = [];
  for (const [url, keys] of DATA) {
    const r = await panelFetch(page, 'GET', url);
    // a feature that isn't on the plan sends the browser back to the dashboard
    if (r.redirected && /\/dashboard/.test(r.url)) continue;
    if (r.status !== 200 || !r.json) { wrong.push(`${url} -> ${r.status}`); continue; }
    for (const k of keys) if (!(k in r.json)) wrong.push(`${url} has no ${k}`);
  }
  expect(wrong).toEqual([]);
});

const PAGES = [
  '/dashboard', '/domains', '/domains/redirect', `/domains/edit-dns-zone/${DOMAIN}`, '/sites', '/files', '/files.trash', '/file-manager/upload', '/emails', '/emails/import', '/emails/migrate', '/emails/track',
  '/emails/deliverability', '/emails/export', '/mysql', '/mysql/users', '/mysql/root-password', '/mysql/processlist', '/mysql/configuration', '/mysql/phpmyadmin', '/mysql/gavran', '/postgresql/gavran', '/postgresql', '/mongodb', '/mongodb/processlist',
  '/php/domains', '/php/default', '/cronjobs', '/cronjobs/editor', '/containers', '/containers/image', '/backups', '/backups/list', '/backups/settings', '/backups-v2', '/backup-wizard', '/ftp', '/git', '/account', '/account/activity', '/account/sessions',
  '/account/2fa', '/server/waf', '/server/bot-control', '/inodes-explorer/', '/disk-usage/', '/process-manager', '/services/mysql', '/security/ip-blocker', '/malware-scanner/quarantine', '/webmail/info@example.com',
];

test('nothing answers without a login', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const wrong: string[] = [];
  for (const url of [...PAGES, ...DATA.map(d => d[0])]) {
    const res = await context.request.get(url, { maxRedirects: 0, failOnStatusCode: false });
    const ok = res.status() === 401 || res.status() === 403 || res.status() === 404 || ([302, 303].includes(res.status()) && /\/login/.test(res.headers().location ?? ''));
    if (!ok) wrong.push(`${url} -> ${res.status()} ${res.headers().location ?? ''}`);
  }
  await context.close();
  expect(wrong).toEqual([]);
});

test('no page breaks in the browser', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const wrong: string[] = [];
  page.on('pageerror', e => wrong.push(`${new URL(page.url()).pathname}: ${e.message.slice(0, 160)}`));
  for (const url of PAGES.filter(u => !/phpmyadmin|gavran|export|webmail/.test(u))) {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded' });
    if ((res?.status() ?? 0) >= 500) wrong.push(`${url} -> ${res!.status()}`);
  }
  expect(wrong).toEqual([]);
});

test('downloads from a backup refuse bad names and other accounts', async ({ page }) => {
  await page.goto('/backups');
  test.skip(!page.url().includes('/backups'), 'backups are not on this plan');
  const post = (url: string, form: Record<string, string>) => panelFetch(page, 'POST', url, form, { form: true });
  for (const url of ['/backups/download', '/backups/download-file', '/backups/download-items']) {
    for (const backup_file of ['', '../backup.env', '/etc/passwd', 'someoneelse-2026-01-01T00-00-00.tar.gz']) {
      const r = await post(url, { backup_file, backup: backup_file, kind: 'paths', items: 'example.com', path: 'html/example.com/index.html' });
      expect([400, 403, 404], `${url} ${backup_file}: ${r.text.slice(0, 120)}`).toContain(r.status);
    }
  }
  for (const [kind, items] of [['databases', 'mysql/../../x'], ['paths', '../../etc'], ['mailboxes', 'example.com/..'], ['everything', 'x']]) {
    expect((await post('/backups/download-items', { backup_file: 'x-2026-01-01T00-00-00.tar.gz', kind, items })).status, `${kind} ${items}`).toBe(400);
  }
});

test('image versions are only listed for a service of the account', async ({ page }) => {
  await page.goto('/containers/image');
  test.skip(!page.url().includes('/containers'), 'changing images is not on this plan');
  for (const name of ['no-such-service', '$(id)', 'a b']) {
    const r = await panelFetch(page, 'GET', `/containers/image/tags/${encodeURIComponent(name)}`);
    expect(r.json?.tags ?? [], name).toEqual([]);
  }
});
