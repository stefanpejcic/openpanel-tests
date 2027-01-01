import { test, expect } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { panelFetch } from './lib/panel';

// Deliverability, Track Delivery and the small checks of the emails pages

const DOMAIN = 'shared.tests.openpanel.org';
test.describe.configure({ timeout: 90_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

test('the check of a domain has every record and the page shows them', async ({ page }) => {
  await page.goto('/emails/deliverability');
  test.skip(!page.url().includes('/emails/deliverability'), 'deliverability is not on this plan');
  await expect(page.locator(`a[href="/emails/deliverability/${DOMAIN}"]`).first()).toBeVisible();
  const r = await panelFetch(page, 'GET', `/emails/deliverability/${DOMAIN}?output=json`);
  expect(r.status).toBe(200);
  expect(r.json.domain).toBe(DOMAIN);
  for (const key of ['mx', 'spf', 'dkim', 'dmarc']) expect(r.json[key]?.status, key).toBeTruthy();

  await page.goto(`/emails/deliverability/${DOMAIN}`);
  for (const name of ['SPF', 'DKIM', 'DMARC']) await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
});

test('a DKIM key that is in use is never replaced', async ({ page }) => {
  await page.goto('/emails/deliverability');
  test.skip(!page.url().includes('/emails/deliverability'), 'deliverability is not on this plan');
  const dkim = async () => (await panelFetch(page, 'GET', `/emails/deliverability/${DOMAIN}?output=json`)).json.dkim;
  let before = await dkim();
  if (!before.expected) {
    // a domain without a key gets one from the page's button
    const made = await panelFetch(page, 'POST', `/emails/deliverability/${DOMAIN}/dkim`);
    test.skip(made.status === 409, 'the mail server is not running');
    expect(made.json, made.text).toEqual({ success: true });
    before = await dkim();
  }
  expect(before.expected).toContain('p=');
  const again = await panelFetch(page, 'POST', `/emails/deliverability/${DOMAIN}/dkim`);
  expect(again.status).toBe(409);
  expect((await dkim()).expected).toBe(before.expected);
});

test('Track Delivery opens and only takes its own filters', async ({ page }) => {
  await page.goto('/emails/track');
  test.skip(!page.url().includes('/emails/track'), 'Track Delivery is not on this plan');
  const get = (q: string) => panelFetch(page, 'GET', `/emails/track/data${q}`);
  const all = await get('');
  expect(all.status).toBe(200);
  expect(Array.isArray(all.json.emails)).toBe(true);
  for (const q of ['?page=-1&per_page=99999', '?q=--user%3Droot', '?status=%27%3B&search=%00', '?page=abc']) {
    const r = await get(q);
    expect(r.status, q).toBeLessThan(500);
    if (r.json.emails) expect(r.json.total, `${q} shows no more than the account has`).toBeLessThanOrEqual(all.json.total);
    if (r.json.per_page) expect(r.json.per_page).toBeLessThanOrEqual(1000);
  }
});

test('sent this hour and the MX check answer for this account only', async ({ page }) => {
  await page.goto('/domains');
  const mine = await page.locator('td[data-sort-col="domain"]').evaluateAll(tds => tds.map(td => td.getAttribute('data-sort-value') || ''));
  const sent = await panelFetch(page, 'GET', '/emails/sent-this-hour');
  expect(sent.status).toBe(200);
  for (const c of sent.json.counters) for (const d of c.domains) expect(mine).toContain(d);
  const mx = await panelFetch(page, 'GET', '/emails/mx-check');
  expect(mx.status).toBe(200);
  for (const i of mx.json.issues) expect(mine.some(d => JSON.stringify(i).includes(d)), JSON.stringify(i).slice(0, 200)).toBe(true);
});
