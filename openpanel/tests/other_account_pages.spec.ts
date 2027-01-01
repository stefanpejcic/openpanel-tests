import { test, expect, type Browser, type Page } from '@playwright/test';
import { ensureDomain, saveLogin, serialAccount } from '../helpers';
import { panelPost } from './lib/panel';
import fs from 'fs';
import os from 'os';
import path from 'path';

// api_other_account.spec.ts does this for /api, here are the pages and forms of the panel: one account opens and sends them
// with the domain and mailbox of the other one. Nothing may show its data and nothing on it may change.
// Needs the second account (SERIAL_USERNAME), only GETs are sent as it.

const MY_DOMAIN = 'shared.tests.openpanel.org';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.skip(!process.env.SERIAL_USERNAME, 'SERIAL_USERNAME is not set, there is no second account');

let theirs = '';
let other: Page;
let before: Record<string, string> = {};

// what the owner sees, without the parts that change on their own
async function state(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const url of [`/domains/export-dns-zone/${theirs}`, `/domains/redirect?domain=${theirs}`, `/domains/vhosts?domain=${theirs}`]) {
    const res = await other.request.get(url);
    const text = await res.text();
    const values = url.includes('export-dns') ? text.replace(/;;.*$/gm, '') : [...text.matchAll(/<(?:textarea[^>]*>[\s\S]*?<\/textarea|input[^>]*name="redirect_url"[^>]*)>/g)].map(m => m[0]).join('\n');
    out[url] = `${res.status()} ${values}`;
  }
  await other.goto('/domains');
  out.domains = (await other.locator('td[data-sort-col="domain"]').allInnerTexts()).map(t => t.trim()).sort().join(',');
  return out;
}

async function otherPage(browser: Browser): Promise<Page> {
  // an own session, the serial specs end the one they share
  const file = path.join(os.tmpdir(), `op-other-${process.env.TEST_RUN_ID}.json`);
  await saveLogin(browser, 'modern', file, serialAccount());
  const context = await browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: file });
  fs.rmSync(file, { force: true });
  return context.newPage();
}

test.beforeAll(async ({ browser }) => {
  other = await otherPage(browser);
  await other.goto('/domains');
  const names = await other.locator('td[data-sort-col="domain"]').evaluateAll(tds => tds.map(td => td.getAttribute('data-sort-value') || ''));
  theirs = names.find(Boolean) || '';
  if (theirs) before = await state();
});

test.afterAll(async () => { await other?.context().close(); });

test('the other account has a domain to try with', async ({ page }) => {
  expect(theirs, 'the second account needs one domain').not.toBe('');
  await page.goto('/domains');
  await expect(page.locator(`td[data-sort-col="domain"][data-sort-value="${theirs}"]`)).toHaveCount(0);
});

const PAGES = [
  '/domains/edit-dns-zone/D', '/domains/export-dns-zone/D', '/domains/dns/tlsa-hash/D', '/domains/redirect?domain=D', '/domains/ssl?domain=D', '/domains/vhosts?domain=D',
  '/domains/docroot?domain=D', '/domains/log/D', '/domains/log/D/raw', '/domains/stats/D', '/domains/capitalize/D', '/website?domain=D', '/server/waf/D', '/server/waf/log/D',
  '/json/waf/D', '/json/visitors/D', '/server/bot-control/D', '/server/bot-control/D/summary', '/emails/default/D', '/emails/deliverability/D?output=json', '/emails/edit/info@D',
  '/emails/filter/info@D/raw', '/emails/filter/info@D/gui', '/emails/aliases/info@D', '/emails/info/info@D', '/emails/configuration/thunderbird/info@D', '/webmail/info@D',
  '/php/manage/logs/D', '/pm2/logs/D', '/pm2/backups/D', '/wordpress/backup/get_dates/D', '/wordpress/backup/download/D', '/website/wp_info/D', '/files/D', '/json/folders/D',
];

test('no page opens for a domain or mailbox of the other account', async ({ page }) => {
  await page.goto('/dashboard');
  const wrong: string[] = [];
  const marks = [`/var/www/html/${theirs}`, 'DocumentRoot', 'IN SOA', 'IN\tSOA'];
  for (const url of PAGES.map(p => p.replace(/(^|[/=@])D(?=$|[/?])/g, `$1${theirs}`))) {
    const res = await page.request.get(url, { maxRedirects: 0, failOnStatusCode: false, timeout: 60_000 });
    const text = res.status() < 300 ? await res.text() : '';
    if (res.status() >= 500) wrong.push(`${url} -> ${res.status()}`);
    for (const mark of marks) if (text.includes(mark)) wrong.push(`${url} shows ${mark}`);
  }
  expect(wrong).toEqual([]);
});

// every form that changes a domain, a website or a mailbox; each one also gets the other account's domain under all names the panel uses
const NAMED = ['domain', 'Domain', 'domain_name', 'domain_url', 'selected_domain', 'target_domain', 'source_domain', 'site', 'website', 'site_name'];
const FORMS: [string, Record<string, string>?][] = [
  ['/domains/delete'],
  ['/domains/suspend', { comment: 'taken' }],
  ['/domains/docroot', { new_docroot: '/var/www/html/taken', docroot: '/var/www/html/taken' }],
  ['/domains/vhosts', { vhost_content: 'taken' }],
  ['/domains/vhosts?domain=D', { vhost_content: 'taken' }],
  ['/domains/hsts', { hsts_action: 'enable' }],
  ['/domains/cloudflare', { cloudflare_action: 'enable' }],
  ['/domains/purge-cache'],
  ['/domains/redirect', { redirect_url: 'https://example.com/taken' }],
  ['/domains/redirect/delete'],
  ['/domains/ssl', { action: 'auto' }],
  ['/domains/ssl?domain=D', { action: 'auto' }],
  ['/domains/capitalize/D', { capitalized_domain: 'D' }],
  ['/domains/dns/add-record/D', { Name: 'taken', Type: 'A', TTL: '3600', Record: '192.0.2.1' }],
  ['/domains/dns/delete-record/5'],
  ['/domains/dns/update-record/5/D', { newContent: 'taken 3600 IN A 192.0.2.1', Name: 'taken', Type: 'A', TTL: '3600', Record: '192.0.2.1' }],
  ['/domains/save-dns-zone/D', { zone_content: '$TTL 1h\n' }],
  ['/domains/restart-dns-zone/D'],
  ['/emails/new', { username: 'taken', email_password: 'Xk29-taken-Pw', password: 'Xk29-taken-Pw' }],
  ['/emails/edit/info@D', { password: 'Xk29-taken-Pw', email_password: 'Xk29-taken-Pw' }],
  ['/emails/filter/info@D/raw', { content: 'discard;' }],
  ['/emails/aliases/new', { username: 'taken', target: 'taken@example.com' }],
  ['/emails/aliases/info@D', { target: 'taken@example.com' }],
  ['/emails/default/D', { target: 'taken@example.com' }],
  ['/emails/deliverability/D/dkim'],
  ['/server/waf', { modsec_action: 'off' }],
  ['/server/waf/D', { modsec_action: 'off', action: 'off' }],
  ['/server/waf/disable-rule/D', { rule_id: '900000' }],
  ['/server/waf/enable-rule/D', { rule_id: '900000' }],
  ['/server/waf/purge-log/D'],
  ['/server/waf/profiles/D', { profile: 'wordpress', profiles: 'wordpress', state: 'on' }],
  ['/server/bot-control/D', { policy: 'block' }],
  ['/php/domains', { new_php_version: '8.4' }],
  ['/website/cache/purge'],
  ['/website-builder/remove'],
  ['/website-builder/detach'],
  ['/wordpress/clone', { site: 'D', target_domain: 'D' }],
  ['/wordpress/backup/run/D?docroot=/var/www/html/D&backup_files=true'], ['/wordpress/backup/delete/D', { backup_date: '2026-01-01' }], ['/wordpress/backup/restore/D', { backup_date: '2026-01-01' }],
  ['/pm2/delete/D'], ['/pm2/stop/D'], ['/pm2/backup/D'], ['/php/manage/delete/D'],
];
const BULK: [string, string, string?][] = [
  ['/domains/bulk', 'suspend'], ['/domains/bulk', 'redirect', 'https://example.com/taken'], ['/domains/bulk', 'waf', 'Off'], ['/domains/bulk', 'cloudflare', 'enable'], ['/domains/bulk', 'purge'], ['/domains/bulk', 'delete'],
  ['/php/domains/bulk', 'version', '8.4'], ['/server/waf/bulk', 'disable'], ['/server/bot-control/bulk', 'policy', 'block'], ['/emails/default/bulk', 'remove'],
];

test('no form changes a domain or mailbox of the other account', async ({ page }) => {
  await page.goto('/dashboard');
  const swap = (s: string) => s === 'D' ? theirs : s.replace(/(^|[/=@])D(?=$|[/?&])/g, `$1${theirs}`);
  const wrong: string[] = [];
  for (const [url, form] of FORMS) {
    const fields = { ...Object.fromEntries(NAMED.map(n => [n, theirs])), ...Object.fromEntries(Object.entries(form ?? {}).map(([k, v]) => [k, swap(v)])) };
    const res = await panelPost(page, swap(url), fields);
    const text = res.status() < 300 ? await res.text() : '';
    if (res.status() >= 500) wrong.push(`POST ${url} -> ${res.status()}`);
    if (/"success":\s*true|successfully|saved/i.test(text.slice(0, 2000)) && !text.includes('<html')) wrong.push(`POST ${url} -> ${text.slice(0, 120)}`);
  }
  const token = await page.evaluate(() => (window as any).csrf_token);
  for (const [url, action, value] of BULK) {
    const res = await page.request.post(url, { data: { action, value, items: [theirs] }, headers: { 'X-CSRF-Token': token, Referer: page.url() }, failOnStatusCode: false });
    if (res.status() !== 200) wrong.push(`${url} ${action} was not tried, ${res.status()} ${(await res.text()).slice(0, 100)}`);
    const results = res.status() === 200 ? (await res.json()).results ?? [] : [];
    for (const r of results) if (r.ok) wrong.push(`${url} ${action} -> ${JSON.stringify(r)}`);
  }
  expect(wrong).toEqual([]);
});

test('the other account looks the same as before', async () => {
  expect(await state()).toEqual(before);
});

test('the same forms do work on an own domain, so they were not refused for something else', async ({ page }) => {
  await ensureDomain(page, MY_DOMAIN);
  await page.goto('/domains');
  const res = await panelPost(page, '/domains/redirect', { domain_name: MY_DOMAIN, redirect_url: 'https://example.com/mine' });
  expect(res.status()).toBe(302);
  await page.goto(`/domains/redirect?domain=${MY_DOMAIN}`);
  await expect(page.locator('#redirect_url')).toHaveValue('https://example.com/mine');
  await panelPost(page, '/domains/redirect/delete', { domain_name: MY_DOMAIN });
  await page.goto(`/domains/redirect?domain=${MY_DOMAIN}`);
  await expect(page.locator('#redirect_url')).toHaveValue('');
});
