import { test, expect } from '@playwright/test';
import { apiClient, panelFetch } from './lib/panel';

// LiteSpeed Enterprise license on the webserver config page, read only here, a trial or serial change isn't something to repeat every run

test('license status answers for litespeed and refuses other web servers', async ({ page }) => {
  const r = await panelFetch(page, 'GET', '/server/webserver_conf/litespeed-license');
  if (r.status === 400 && /not your web server/i.test(r.json?.error ?? '')) {
    console.log('web server is not litespeed, only the refusal is checked');
    return;
  }
  expect([200, 400], r.text).toContain(r.status);
  expect(r.json, r.text).toBeTruthy();
  expect(typeof r.json.success).toBe('boolean');
});

test('a bad serial is refused before anything runs', async ({ page }) => {
  for (const serial of ['', 'short', 'has spaces in it', '$(id)', 'a'.repeat(80), '../../etc/passwd']) {
    const r = await panelFetch(page, 'POST', '/server/webserver_conf/litespeed-license', { serial });
    expect(r.status, `serial ${JSON.stringify(serial)}`).toBe(400);
    expect(r.json?.error).toMatch(/Invalid serial number|not your web server/i);
  }
});

test('api gives the same answer', async () => {
  const api = await apiClient();
  const res = await api.get('/api/webserver-conf/litespeed-license');
  expect([200, 400]).toContain(res.status());
  const body = await res.json();
  expect(body.error ?? body.success).toBeDefined();
  const bad = await api.post('/api/webserver-conf/litespeed-license', { data: { serial: 'x y' } });
  expect(bad.status()).toBe(400);
  await api.dispose();
});
