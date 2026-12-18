import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureDomains, waitForCert } from '../helpers';
import { panelFetch } from './lib/panel';

// the domain actions that aren't in serial/domains.spec.ts: purge cache, cloudflare-only, custom ssl check, tlsa hash, raw access log
// own domain since cloudflare-only makes it unreachable for anything else while it's on

const DOMAIN = 'extras.tests.openpanel.org';
const NOT_MINE = 'definitely-not-owned-domain.example';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

// self-signed cert for a name, made with openssl on the runner
function selfSigned(cn: string): { cert: string; key: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-ssl-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
      '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`,
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    ], { stdio: 'ignore' });
    return { cert: fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8'), key: fs.readFileSync(path.join(dir, 'key.pem'), 'utf8') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('purge cache from the domains list', async ({ page }) => {
  await page.goto('/domains');
  const form = page.locator(`form[action="/domains/purge-cache"]:has(input[name="domain_name"][value="${DOMAIN}"])`);
  test.skip(!(await form.count()), 'purge cache is not on this plan');

  const r = await panelFetch(page, 'POST', '/domains/purge-cache', { domain_name: DOMAIN }, { form: true });
  expect(r.status, r.text.slice(0, 300)).toBe(200);
  expect(new URL(r.url).pathname).toBe('/domains');
  expect(r.text).toMatch(new RegExp(`(Cache purged|Nothing to purge) for ${DOMAIN.replace(/\./g, '\\.')}`));

  // someone else's domain and an empty name are refused
  const other = await panelFetch(page, 'POST', '/domains/purge-cache', { domain_name: NOT_MINE }, { form: true });
  expect(other.status).toBe(403);
  const empty = await panelFetch(page, 'POST', '/domains/purge-cache', { domain_name: '' }, { form: true });
  expect(empty.text).toContain('Domain name must be provided');
});

test('restrict to cloudflare and lift it again', async ({ page }) => {
  await page.goto('/domains');
  const enableForm = page.locator(`form[action="/domains/cloudflare"]:has(input[name="domain_name"][value="${DOMAIN}"])`);
  await expect(enableForm).toHaveCount(1);
  // a run that died halfway leaves it on, take it off first
  if ((await enableForm.locator('input[name="cloudflare_action"]').getAttribute('value')) === 'disable') {
    await panelFetch(page, 'POST', '/domains/cloudflare', { domain_name: DOMAIN, cloudflare_action: 'disable' }, { form: true });
  }

  try {
    const on = await panelFetch(page, 'POST', '/domains/cloudflare', { domain_name: DOMAIN, cloudflare_action: 'enable' }, { form: true });
    expect(on.status).toBe(200);
    expect(on.text).toContain(`${DOMAIN} is now reachable only through Cloudflare.`);
    await page.goto('/domains');
    await expect(enableForm.locator('input[name="cloudflare_action"]')).toHaveValue('disable');
    await expect(enableForm.locator('button[type="submit"]')).toContainText('Remove Cloudflare restriction');

    // the runner isn't a cloudflare ip, so the site has to refuse it now
    await expect(async () => {
      const res = await page.request.get(`https://${DOMAIN}/`, { failOnStatusCode: false, maxRedirects: 0, timeout: 15_000 });
      expect(res.status()).toBe(403);
    }).toPass({ timeout: 60_000, intervals: [3000] });
  } finally {
    const off = await panelFetch(page, 'POST', '/domains/cloudflare', { domain_name: DOMAIN, cloudflare_action: 'disable' }, { form: true });
    expect(off.text).toContain(`Cloudflare restriction removed for ${DOMAIN}.`);
  }
  await page.goto('/domains');
  await expect(enableForm.locator('input[name="cloudflare_action"]')).toHaveValue('enable');
  await expect(async () => {
    const res = await page.request.get(`https://${DOMAIN}/`, { failOnStatusCode: false, maxRedirects: 0, timeout: 15_000 });
    expect(res.status()).not.toBe(403);
  }).toPass({ timeout: 60_000, intervals: [3000] });

  const other = await panelFetch(page, 'POST', '/domains/cloudflare', { domain_name: NOT_MINE, cloudflare_action: 'enable' }, { form: true });
  expect(other.status).toBe(403);
});

test('custom ssl check reads the pasted certificate without saving it', async ({ page }) => {
  const good = selfSigned(DOMAIN);
  const other = selfSigned(DOMAIN);

  const ok = await panelFetch(page, 'POST', '/domains/ssl/check', { domain_name: DOMAIN, certificate: good.cert, private_key: good.key }, { form: true });
  expect(ok.status, ok.text).toBe(200);
  expect(ok.json.key_match).toBe(true);
  expect(ok.json.covers).toBe(true);
  expect(ok.json.key_type).toBe('RSA');
  expect(ok.json.names).toContain(DOMAIN);
  expect(ok.json.days_left).toBeGreaterThan(25);

  // key from another pair
  const mismatch = await panelFetch(page, 'POST', '/domains/ssl/check', { domain_name: DOMAIN, certificate: good.cert, private_key: other.key }, { form: true });
  expect(mismatch.json.key_match).toBe(false);
  expect(mismatch.json.problem).toBeTruthy();

  // cert for some other name
  const wrongName = selfSigned('not-this-one.example');
  const notCovered = await panelFetch(page, 'POST', '/domains/ssl/check', { domain_name: DOMAIN, certificate: wrongName.cert, private_key: wrongName.key }, { form: true });
  expect(notCovered.json.covers).toBe(false);
  expect(notCovered.json.problem).toBeTruthy();

  const garbage = await panelFetch(page, 'POST', '/domains/ssl/check', { domain_name: DOMAIN, certificate: 'not a cert', private_key: 'not a key' }, { form: true });
  expect(garbage.json.problem).toBeTruthy();

  const notMine = await panelFetch(page, 'POST', '/domains/ssl/check', { domain_name: NOT_MINE, certificate: good.cert, private_key: good.key }, { form: true });
  expect(notMine.status).toBe(403);

  // nothing was installed, the ssl page still shows the domain's own certificate
  await page.goto(`/domains/ssl?domain_name=${DOMAIN}`);
  await expect(page.locator('body')).not.toContainText(good.cert.split('\n')[1]);
});

test('tlsa hash from the domain certificate', async ({ page }) => {
  await waitForCert(page, DOMAIN);
  const r = await panelFetch(page, 'GET', `/domains/dns/tlsa-hash/${DOMAIN}`);
  expect(r.status, r.text).toBe(200);
  expect(r.json.hash_311).toMatch(/^[0-9a-f]{64}$/i);
  expect(r.json.hash_301).toMatch(/^[0-9a-f]{64}$/i);
  expect(['letsencrypt', 'custom']).toContain(r.json.type);

  expect((await panelFetch(page, 'GET', `/domains/dns/tlsa-hash/${NOT_MINE}`)).status).toBe(403);

  // the dns editor fills the tlsa record from it
  await page.goto(`/domains/edit-dns-zone/${DOMAIN}`);
  const btn = page.locator('#tlsa_generate_btn');
  if (await btn.count()) {
    await page.evaluate(() => {
      const sel = document.querySelector('select[name="Type"]') as HTMLSelectElement | null;
      if (sel) { sel.value = 'TLSA'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    if (await btn.isVisible()) {
      await btn.click();
      await expect(page.locator('#tlsa_cert_type')).toHaveText(/certificate/i);
      await expect(page.locator('#tlsa_hash_311_preview')).toContainText(r.json.hash_311);
    }
  }
});

test('download the raw access log', async ({ page }) => {
  // one request so there's a line in the log
  await page.request.get(`https://${DOMAIN}/raw-log-check`, { failOnStatusCode: false }).catch(() => {});

  await expect(async () => {
    const res = await page.request.get(`/domains/log/${DOMAIN}/raw`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-disposition']).toContain(`${DOMAIN}-access.log`);
    expect(res.headers()['content-type']).toContain('text/plain');
    expect(await res.text()).toContain('/raw-log-check');
  }).toPass({ timeout: 60_000, intervals: [3000] });

  // the log page links to it
  await page.goto(`/domains/log/${DOMAIN}`);
  await expect(page.locator(`a[href="/domains/log/${DOMAIN}/raw"]`)).toBeVisible();

  const notMine = await page.request.get(`/domains/log/${NOT_MINE}/raw`, { failOnStatusCode: false });
  expect([400, 403]).toContain(notMine.status());
  for (const bad of ['..', '..%2F..%2Fetc', '%2Fetc%2Fpasswd']) {
    const res = await page.request.get(`/domains/log/${bad}/raw`, { failOnStatusCode: false });
    expect(res.status(), bad).not.toBe(200);
  }
});
