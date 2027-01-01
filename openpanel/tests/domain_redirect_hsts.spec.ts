import { test, expect, type Page } from '@playwright/test';
import { clickAndConfirm, ensureDomains, visit } from '../helpers';
import { panelFetch } from './lib/panel';

// redirect options and HSTS, both are remembered by browsers for a long time, so a wrong one can't be taken back

const DOMAIN = 'extras.tests.openpanel.org';
const SECOND = 'shared.tests.openpanel.org';

test.describe.configure({ mode: 'serial', timeout: 90_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN, SECOND));

const clear = (page: Page, domain: string) => panelFetch(page, 'POST', '/domains/redirect/delete', { domain_name: domain }, { form: true });
test.afterAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use as any);
  const page = await context.newPage();
  for (const d of [DOMAIN, SECOND]) await clear(page, d);
  await context.close();
});

// a domain with a certificate sends http on to https first, one without only answers on http
async function location(host: string, path: string): Promise<{ status: number; to: string }> {
  let r = await visit(host, path);
  if (String(r.headers.location ?? '').startsWith(`https://${host}`)) r = await visit(host, path, true);
  return { status: r.status, to: String(r.headers.location ?? '') };
}

test('a permanent redirect keeps the path and leaves www alone', async ({ page }) => {
  await page.goto(`/domains/redirect?domain=${DOMAIN}`);
  await page.locator('#redirect_url').fill('https://example.com/new');
  await page.locator('input[name="redirect_type"][value="301"]').check();
  await page.locator('#keep_path').check();
  await page.locator('#redirect_www').uncheck();
  await page.locator('#save-redirect').click();
  await expect(page.getByText(`Successfully created redirect from domain ${DOMAIN}`).first()).toBeVisible();

  // the form opens with what was saved
  await page.goto(`/domains/redirect?domain=${DOMAIN}`);
  await expect(page.locator('input[name="redirect_type"][value="301"]')).toBeChecked();
  await expect(page.locator('#keep_path')).toBeChecked();
  await expect(page.locator('#redirect_www')).not.toBeChecked();

  await expect.poll(() => location(DOMAIN, '/shop/item?a=1').catch(e => e.message), { timeout: 20_000 })
    .toEqual({ status: 301, to: 'https://example.com/new/shop/item?a=1' });
  expect((await location(`www.${DOMAIN}`, '/shop/item').catch(() => ({ to: '' }))).to).not.toContain('example.com');
});

test('back to a temporary redirect to one address', async ({ page }) => {
  await page.goto(`/domains/redirect?domain=${DOMAIN}`);
  await page.locator('input[name="redirect_type"][value="302"]').check();
  await page.locator('#keep_path').uncheck();
  await page.locator('#redirect_www').check();
  await page.locator('#save-redirect').click();
  await expect(page.getByText(`Successfully created redirect from domain ${DOMAIN}`).first()).toBeVisible();
  await expect.poll(() => location(DOMAIN, '/shop/item').catch(e => e.message), { timeout: 20_000 })
    .toEqual({ status: 302, to: 'https://example.com/new' });
});

test('redirects that would go in a circle or break the server are refused', async ({ page }) => {
  await page.goto('/domains/redirect');
  const save = async (domain: string, url: string) => (await panelFetch(page, 'POST', '/domains/redirect', { domain_name: domain, redirect_url: url, return_to: 'redirects' }, { form: true })).status;
  const saved = async (domain: string) => {
    await page.goto(`/domains/redirect?domain=${domain}`);
    return page.locator('#redirect_url').inputValue();
  };
  for (const url of [`https://${SECOND}/`, `https://www.${SECOND}/`, 'javascript:alert(1)', 'https://example.com/{path}', 'https://example.com/"}', 'https://', 'example.com']) {
    await save(SECOND, url);
    expect(await saved(SECOND), url).toBe('');
  }
  // DOMAIN -> SECOND and back again
  await save(DOMAIN, `https://${SECOND}/`);
  expect(await saved(DOMAIN)).toBe(`https://${SECOND}/`);
  await save(SECOND, `https://${DOMAIN}/`);
  expect(await saved(SECOND)).toBe('');
});

test('a removed redirect is gone for visitors', async ({ page }) => {
  await page.goto('/domains/redirect');
  const form = page.locator('form[action="/domains/redirect/delete"]', { has: page.locator(`input[name="domain_name"][value="${DOMAIN}"]`) }).first();
  await clickAndConfirm(page, () => form.locator('button[type="submit"]').click());
  await expect(page.getByText('Successfully deleted the redirect link').first()).toBeVisible();
  await expect.poll(async () => (await location(DOMAIN, '/').catch(() => ({ to: '' }))).to, { timeout: 20_000 }).not.toContain(SECOND);
  // a second click on an old page doesn't pretend to delete something
  expect((await clear(page, DOMAIN)).text).toContain('does not have a redirect URL configured');
});

const hstsForm = (page: Page) => page.locator('form[action="/domains/hsts"]', { has: page.locator(`input[name="domain_name"][value="${DOMAIN}"]`) }).first();
const header = async () => String((await visit(DOMAIN, '/', true)).headers['strict-transport-security'] ?? '');

test('HSTS can not be turned on without a valid certificate', async ({ page }) => {
  await page.goto('/domains');
  test.skip(await hstsForm(page).count() > 0, `${DOMAIN} has a certificate, the next test turns HSTS on`);
  const r = await panelFetch(page, 'POST', '/domains/hsts', { domain_name: DOMAIN, hsts_action: 'enable' }, { form: true });
  expect(r.text).toMatch(/HSTS needs (SSL|a valid SSL certificate)/);
  expect(r.text).not.toContain('HSTS enabled for');
});

test('HSTS on and off sends and removes the header', async ({ page }) => {
  await page.goto('/domains');
  test.skip(await hstsForm(page).count() === 0, `${DOMAIN} has no valid certificate on this server`);
  const set = async (on: boolean) => {
    await page.goto('/domains');
    await expect(hstsForm(page).locator('input[name="hsts_action"]')).toHaveValue(on ? 'enable' : 'disable');
    await hstsForm(page).evaluate((f: HTMLFormElement) => f.submit());
    await expect(page.getByText(`HSTS ${on ? 'enabled' : 'disabled'} for ${DOMAIN}`).first()).toBeVisible();
  };
  // on from a run that stopped halfway
  if (await hstsForm(page).locator('input[name="hsts_action"]').inputValue() === 'disable') await set(false);
  await set(true);
  await expect.poll(() => header().catch(() => null), { timeout: 20_000 }).toMatch(/max-age=[1-9]/);
  await set(false);
  await expect.poll(() => header().catch(() => null), { timeout: 20_000 }).toBe('');
});
