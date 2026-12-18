import { test, expect, type APIRequestContext } from '@playwright/test';
import { apiClient, panelFetch } from '../lib/panel';
import { SERIAL_DOMAIN } from '../../helpers';

// Snuffleupagus per PHP version (/php/snuffleupagus), serial since turning it on recreates that version's php-fpm container

test.describe.configure({ mode: 'serial' });
test.setTimeout(5 * 60_000);

let api: APIRequestContext;
let version = '';
let wasMode = '';
let available = true;
let originalRules = '';

test.beforeAll(async () => {
  api = await apiClient();
  const res = await api.get('/api/php/snuffleupagus');
  if (res.status() === 403) { available = false; return; }
  const body = await res.json();
  available = body.available;
  if (!available) return;
  // a supported version, one that already runs php-fpm if there is one so the rules can be checked
  const supported = (body.versions as any[]).filter(v => v.supported);
  const pick = supported.find(v => v.running) ?? supported[0];
  if (!pick) { available = false; return; }
  version = pick.version;
  wasMode = pick.enabled ? pick.mode : '';
  originalRules = (await (await api.get(`/api/php/${version}/snuffleupagus`)).json()).user_rules ?? '';
});

test.afterAll(async () => {
  if (!api) return;
  if (available && version) {
    if (wasMode) await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'mode', mode: wasMode } });
    else await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'disable' } });
  }
  await api.dispose();
});

async function state() {
  return (await (await api.get(`/api/php/${version}/snuffleupagus`)).json()).state;
}

test('overview page lists the php versions', async ({ page }) => {
  test.skip(!available, 'snuffleupagus is not available here (litespeed, plan or no supported version)');
  const res = await page.goto('/php/snuffleupagus');
  expect(res?.ok()).toBeTruthy();
  await expect(page.locator('body')).toContainText(version);
  await expect(page.locator(`a[href*="php${version}/snuffleupagus"]`).first()).toBeAttached();
});

test('turn it on in log mode from the version page', async ({ page }) => {
  test.skip(!available, 'not available');
  await page.goto(`/php/php${version}/snuffleupagus`);
  await expect(page.locator('body')).toContainText(`PHP ${version}`);
  const r = await panelFetch(page, 'POST', `/php/php${version}/snuffleupagus`, { action: 'enable', mode: 'simulation' }, { form: true });
  expect(r.status).toBe(200);
  expect(r.text).toContain(`Snuffleupagus is logging dangerous calls on PHP ${version}, nothing is blocked.`);
  const st = await state();
  expect(st.enabled).toBe(true);
  expect(st.mode).toBe('simulation');
});

test('switch to block mode through the api', async () => {
  test.skip(!available, 'not available');
  const res = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'mode', mode: 'enforce' } });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.success).toBe(true);
  expect(body.message).toContain(`blocking dangerous calls on PHP ${version}`);
  expect(body.state.mode).toBe('enforce');
});

test('rules are checked by php before they are saved', async () => {
  test.skip(!available, 'not available');
  // the rules check needs the version's container running with the extension loaded
  let ready = false;
  for (let i = 0; i < 30 && !ready; i++) {
    const st = await state();
    ready = st.running && st.loaded && !st.pending;
    if (!ready) await new Promise(r => setTimeout(r, 5000));
  }
  test.skip(!ready, `php-fpm ${version} is not running with snuffleupagus loaded, rules can't be checked`);

  const broken = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'rules', rules: 'sp.this_is_not_a_rule(;' } });
  expect(broken.status()).toBe(422);
  expect((await broken.json()).error).toMatch(/^rules error:/);
  // the broken text never got saved
  expect((await (await api.get(`/api/php/${version}/snuffleupagus`)).json()).user_rules).toBe(originalRules);

  const good = `${originalRules.trimEnd()}\nsp.disable_function.function("pw_test_fn_nope").drop();\n`.trimStart();
  const ok = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'rules', rules: good } });
  expect(ok.status(), await ok.text()).toBe(200);
  expect((await (await api.get(`/api/php/${version}/snuffleupagus`)).json()).user_rules).toContain('pw_test_fn_nope');

  // allow one file to call one function, the page's "allow" button
  const allow = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'allow', function: 'system', file: '/var/www/html/pw-allow-test.php' } });
  expect(allow.status(), await allow.text()).toBe(200);
  expect((await allow.json()).message).toContain('/var/www/html/pw-allow-test.php is now allowed to call system()');

  // put the rules back the way they were
  const back = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'rules', rules: originalRules } });
  expect(back.status(), await back.text()).toBe(200);
});

test('allow refuses files outside the website folder and odd function names', async () => {
  test.skip(!available, 'not available');
  for (const [fn, file] of [
    ['system', '/etc/passwd'],
    ['system', '/var/www/html/a".allow();sp.x("'],
    ['sys tem', '/var/www/html/x.php'],
    ['system")', '/var/www/html/x.php'],
  ]) {
    const res = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'allow', function: fn, file } });
    expect(res.status(), `${fn} ${file}`).toBe(400);
  }
});

test('bad versions and actions are refused', async ({ page }) => {
  test.skip(!available, 'not available');
  for (const v of ['5.1', '../8.3', 'abc', '99.9']) {
    expect((await api.get(`/api/php/${encodeURIComponent(v)}/snuffleupagus`)).status(), v).toBe(400);
  }
  const unknown = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'explode' } });
  expect(unknown.status()).toBe(400);
  const page404 = await panelFetch(page, 'GET', '/php/php99.9/snuffleupagus');
  expect(page404.url).toMatch(/\/php\/snuffleupagus$/);
});

test('site manager card data for a domain', async ({ page }) => {
  test.skip(!available, 'not available');
  const r = await panelFetch(page, 'GET', `/php/snuffleupagus/site?domain=${SERIAL_DOMAIN}`);
  expect([200, 404]).toContain(r.status);
  const other = await panelFetch(page, 'GET', '/php/snuffleupagus/site?domain=definitely-not-owned-domain.example');
  expect(other.status).not.toBe(200);
});

test('turn it off', async () => {
  test.skip(!available, 'not available');
  const res = await api.post(`/api/php/${version}/snuffleupagus`, { data: { action: 'disable' } });
  expect(res.status()).toBe(200);
  expect((await res.json()).message).toContain(`Snuffleupagus turned off for PHP ${version}.`);
  expect((await state()).enabled).toBe(false);
});
