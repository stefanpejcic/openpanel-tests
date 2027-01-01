import { test, expect, type Page } from '@playwright/test';
import { gotoPastIntro } from '../op-settings';
import { openUserPanel } from '../op-settings';

// with the WAF on an attack-looking request to a user's domain is refused, switched off on Security > WAF
// the same request goes through, switched back on it's refused again, the WAF ends the way it started

test.describe.configure({ mode: 'serial' });

// a fixed name whose certificate caddy already keeps, a new name each run hit the Let's Encrypt limit and never got https
const DOMAIN = 'pwwaf11518.tests.openpanel.org';
const ATTACK = `https://${DOMAIN}/?id=1%27%20OR%20%271%27%3D%271`;

async function wafStatus(page: Page): Promise<string> {
  await gotoPastIntro(page, '/security/waf');
  return page.locator('select#status').inputValue();
}

async function setWaf(page: Page, on: boolean) {
  await gotoPastIntro(page, '/security/waf');
  await page.locator('select#status').selectOption(on ? 'yes' : 'no');
  await page.locator('#waf-status-form button[type="submit"]').click();
  const ok = page.getByRole('alertdialog').getByRole('button').filter({ hasText: /disable|continue|yes/i });
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await page.waitForLoadState();
  await expect.poll(() => wafStatus(page), { timeout: 120_000 }).toBe(on ? 'yes' : 'no');
}

// the domain is added on the test user's account, which has a domain limit, so it's removed even when the test fails
// a stopped run can leave the domain behind, adding it again would fail
test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  const page = await ctx.newPage();
  await page.goto(`/domains?q=${DOMAIN}`);
  if (await page.getByText(DOMAIN, { exact: true }).count()) {
    const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
    await page.request.post('/domains/delete/toggle', { form: { csrf_token: csrf, domain_name: DOMAIN }, headers: { Referer: page.url() }, timeout: 120_000 }).catch(() => null);
  }
  await ctx.close();
});

test.afterAll(async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const ctx = await browser.newContext(testInfo.project.use as any);
  const page = await ctx.newPage();
  await page.goto(`/domains?q=${DOMAIN}`);
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const r = await page.request.post('/domains/delete/toggle', { form: { csrf_token: csrf, domain_name: DOMAIN }, headers: { Referer: page.url() } }).catch(() => null);
  if (!r || r.status() >= 400) console.warn(`could not remove ${DOMAIN} (status ${r?.status() ?? 'none'}), delete it by hand`);
  await ctx.close();
});

const hit = async (page: Page, url: string) => (await page.request.get(url, { maxRedirects: 0, timeout: 15_000 }).catch(() => null))?.status() ?? 0;

test('the WAF refuses attacks while on and lets them through while off', async ({ page, browser }, testInfo) => {
  test.setTimeout(600_000);
  const start = await wafStatus(page);
  test.skip(start !== 'yes', 'the WAF is off on this server, turning it on downloads the rule sets');

  const user = await openUserPanel(browser, testInfo);
  await user.goto('/domains/new');
  await user.getByRole('textbox', { name: 'Domain*' }).fill(DOMAIN);
  await user.getByRole('button', { name: 'Add Domain' }).click();
  await expect(user.getByText(`Domain name ${DOMAIN} added successfully`)).toBeVisible({ timeout: 180_000 });
  await user.context().close();

  // the new domain gets the WAF, a normal request passes and the attack doesn't
  await expect.poll(() => hit(page, `https://${DOMAIN}/`), { timeout: 120_000 }).not.toBe(0);
  await expect.poll(() => hit(page, ATTACK), { timeout: 60_000 }).toBe(403);

  try {
    await setWaf(page, false);
    await expect.poll(() => hit(page, ATTACK), { timeout: 120_000 }).not.toBe(403);
  } finally {
    await setWaf(page, true);
  }
  await expect.poll(() => hit(page, ATTACK), { timeout: 180_000 }).toBe(403);
});
