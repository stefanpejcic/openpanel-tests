import { test, expect, type Page } from '@playwright/test';
import * as ftp from 'basic-ftp';
import { Readable } from 'stream';
import { ensureDomains } from '../helpers';
import { panelFetch, runId, trashItems } from './lib/panel';

// the quota of an FTP account stops uploads over it and lets them in again when it's removed

const DOMAIN = 'files.tests.openpanel.org';
const NAME = `quota${runId()}`;
const USER = `${NAME}@${DOMAIN}`;
const PASS = `Qk7-${runId()}-Vz4w`;
const DIR = `/var/www/html/${DOMAIN}`;

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));
test.afterAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use as any);
  const page = await context.newPage();
  await panelFetch(page, 'POST', '/ftp/bulk', { action: 'delete', items: [USER] });
  for (const name of ['big.bin', 'over.txt', 'again.txt']) await trashItems(page, DOMAIN, [{ name }]).catch(() => {});
  await context.close();
});

const row = (page: Page) => page.locator('tbody tr', { hasText: USER });
async function setQuota(page: Page, value: string) {
  await page.goto(`/ftp/quota/${USER}`);
  await page.locator('#quota').fill(value);
  await page.locator('#quota_unit').selectOption('M');
  await page.locator('form', { has: page.locator('#quota') }).locator('button[type="submit"]').click();
  await expect(page.getByText(value ? 'FTP quota changed successfully' : 'FTP quota removed').first()).toBeVisible({ timeout: 30_000 });
}
async function upload(host: string, name: string, size: number): Promise<string> {
  const client = new ftp.Client(20_000);
  try {
    await client.access({ host, port: 21, user: USER, password: PASS });
    await client.uploadFrom(Readable.from([Buffer.alloc(size, 'x')]), name);
    return 'ok';
  } catch (e: any) {
    return String(e.message);
  } finally {
    client.close();
  }
}

test('a quota is saved, shown in the list and refused when it is not a number', async ({ page }) => {
  await page.goto('/ftp/new');
  await page.locator('#new_ftp_username').fill(NAME);
  await page.locator('#domain').selectOption({ label: DOMAIN });
  await page.locator('#password').fill(PASS);
  await page.locator('#directory-select').evaluate((el: HTMLInputElement, v) => { el.value = v; }, DIR);
  await page.getByRole('button', { name: /Create Account/i }).click();
  await expect(page.locator('#ftpCreated')).toContainText(USER, { timeout: 60_000 });
  await setQuota(page, '1');
  await page.goto('/ftp');
  await expect(row(page).locator('[data-sort-col="quota"]')).toHaveAttribute('data-sort-value', '1');
  for (const quota of ['-5', '1.5', 'abc', '1; id']) {
    const r = await panelFetch(page, 'POST', `/ftp/quota/${USER}`, { quota, quota_unit: 'M' }, { form: true });
    expect(r.text.includes('Invalid quota'), quota).toBe(true);
  }
  await page.goto('/ftp');
  await expect(row(page).locator('[data-sort-col="quota"]')).toHaveAttribute('data-sort-value', '1');
});

test('uploads stop over the quota and work again without it', async ({ page }) => {
  await page.goto('/ftp');
  const host = (await page.locator('#ftp_server_address').textContent())!.trim();
  await upload(host, 'big.bin', 3 * 1024 * 1024);
  // the FTP server counts the files once a minute
  await expect.poll(() => upload(host, 'over.txt', 10), { timeout: 150_000, intervals: [10_000] }).not.toBe('ok');
  await page.goto('/ftp');
  await expect(row(page)).toContainText('Over quota');
  await setQuota(page, '');
  await expect.poll(() => upload(host, 'again.txt', 10), { timeout: 90_000, intervals: [5000] }).toBe('ok');
});

test('the quota page does not open for an account of somebody else', async ({ page }) => {
  await page.goto('/ftp');
  for (const name of ['someone@example.com', '..%2f..%2fx', 'root']) {
    const r = await panelFetch(page, 'POST', `/ftp/quota/${name}`, { quota: '5', quota_unit: 'M' }, { form: true });
    expect(r.text.includes('quota changed successfully'), name).toBe(false);
  }
});
