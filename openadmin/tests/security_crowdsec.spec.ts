import { test, expect, type Page } from '@playwright/test';

// Security > CrowdSec: status, the blocks it refuses so the server can't lock itself out,
// a manual block and unblock of a documentation address, and the allow list refresh

test.describe.configure({ mode: 'serial' });

// TEST-NET-3, never a real visitor
const TEST_IP = '203.0.113.77';
const host = new URL(process.env.BASE_URL!).hostname;

type Status = { installed: boolean; running: boolean; bouncer_running: boolean; sharing: boolean; version: string; blocked_local: number; blocked_community: number };

async function status(page: Page): Promise<Status> {
  return (await page.request.get('/security/crowdsec?output=json')).json();
}

async function post(page: Page, form: Record<string, string>) {
  await page.goto('/security/crowdsec');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const r = await page.request.post('/security/crowdsec', { form: { csrf_token: csrf, ...form }, headers: { Referer: page.url() }, maxRedirects: 0 });
  expect(r.status()).toBeLessThan(400);
  await page.goto('/security/crowdsec');
}

let st: Status;

test.beforeAll(async ({ browser }, testInfo) => {
  const ctx = await browser.newContext(testInfo.project.use as any);
  st = await status(await ctx.newPage());
  await ctx.close();
});

test('status json has every field', async ({ page }) => {
  const s = await status(page);
  for (const k of ['installed', 'running', 'bouncer_running', 'sharing']) expect(typeof (s as any)[k], k).toBe('boolean');
  for (const k of ['blocked_local', 'blocked_community']) expect(typeof (s as any)[k], k).toBe('number');
  expect(typeof s.version).toBe('string');
});

test('page shows the installer or the CrowdSec dashboard', async ({ page }) => {
  await page.goto('/security/crowdsec');
  if (!st.installed) {
    await expect(page.locator('form[action="/security/crowdsec/install"], button', { hasText: /install/i }).first()).toBeVisible();
    return;
  }
  await expect(page.getByRole('heading', { name: 'CrowdSec', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Report attackers to CrowdSec/ })).toBeVisible();
  if (!st.running) {
    await expect(page.getByRole('heading', { name: 'CrowdSec is not running' })).toBeVisible();
    return;
  }
  await expect(page.getByRole('heading', { name: 'Blocked now' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent detections' })).toBeVisible();
  await expect(page.locator('input[name="ip"][type="text"]')).toBeVisible();
  await expect(page.locator('select[name="duration"] option')).toHaveCount(4);
});

test('blocks that would hurt the server are refused', async ({ page }) => {
  test.skip(!st.installed || !st.running, 'CrowdSec is not running');
  const before = (await status(page)).blocked_local;
  const cases: [string, RegExp][] = [
    ['not-an-ip', /Enter a valid IP address or range/],
    ['127.0.0.1', /Local and private addresses can't be blocked/],
    ['10.20.30.40', /Local and private addresses can't be blocked/],
    ['192.168.0.0/24', /Local and private addresses can't be blocked/],
    ['1.0.0.0/8', /That range is too big to block from here/],
  ];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) cases.push([host, /this server's own address/]);
  for (const [ip, msg] of cases) {
    await post(page, { action: 'ban', ip, duration: '4h' });
    await expect(page.getByText(msg).first(), ip).toBeVisible();
  }
  expect((await status(page)).blocked_local).toBe(before);
});

test('an address blocked by hand is listed and can be unblocked', async ({ page }) => {
  test.skip(!st.installed || !st.running, 'CrowdSec is not running');
  const row = page.locator('tr', { has: page.locator(`input[name="ip"][type="hidden"][value="${TEST_IP}"]`) });
  try {
    await post(page, { action: 'ban', ip: TEST_IP, duration: '4h', reason: 'pw e2e' });
    await expect(page.getByText(`Blocked ${TEST_IP}.`).first()).toBeVisible();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('pw e2e');
  } finally {
    await post(page, { action: 'unban', ip: TEST_IP });
  }
  await expect(page.getByText(`Unblocked ${TEST_IP}.`).first()).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('a block reason is cut to safe characters', async ({ page }) => {
  test.skip(!st.installed || !st.running, 'CrowdSec is not running');
  const row = page.locator('tr', { has: page.locator(`input[name="ip"][type="hidden"][value="${TEST_IP}"]`) });
  try {
    await post(page, { action: 'ban', ip: TEST_IP, duration: '4h', reason: 'pw<script>"x"' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('pwscriptx');
    await expect(row).not.toContainText('<script>');
  } finally {
    await post(page, { action: 'unban', ip: TEST_IP });
  }
});

test('refresh copies the allow list into CrowdSec', async ({ page }) => {
  test.skip(!st.installed || !st.running, 'CrowdSec is not running');
  await post(page, { action: 'refresh' });
  await expect(page.getByText('Copied the CSF allow list, the login whitelist and the server\'s own IPs into CrowdSec.').first()).toBeVisible();
});

test('an unknown action is refused', async ({ page }) => {
  test.skip(!st.installed, 'CrowdSec is not installed');
  await post(page, { action: 'pwnope' });
  await expect(page.getByText('Unknown action.').first()).toBeVisible();
});
