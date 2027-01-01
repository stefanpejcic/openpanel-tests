import { test, expect, type Page } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { panelFetch, runId } from './lib/panel';

// import creates the mailboxes of the file and only those, migrate refuses what it can't or mustn't reach

const DOMAIN = 'shared.tests.openpanel.org';
const A = `imp-a-${runId()}@${DOMAIN}`;
const B = `imp-b-${runId()}@${DOMAIN}`;
const PASS = `Xk7-${runId()}-Qz9w`;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

const mailboxes = async (page: Page) => (await (await page.request.get('/emails')).text());
const upload = async (page: Page, csv: string, name = 'mailboxes.csv') => {
  await page.goto('/emails/import');
  await page.locator('#import-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.locator('form[enctype="multipart/form-data"] button[type="submit"]').click();
};

test.afterAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use as any);
  const page = await context.newPage();
  await panelFetch(page, 'POST', '/emails/bulk', { action: 'delete', items: [A, B] });
  await context.close();
});

test('files that are not a list of mailboxes are refused', async ({ page }) => {
  await upload(page, 'PK', 'mailboxes.xlsx');
  await expect(page.getByText('please upload a .csv file').first()).toBeVisible();
  await upload(page, 'email,password\nnot an address,secret\n');
  await expect(page.getByText('must contain valid email addresses').first()).toBeVisible();
  await upload(page, 'email\n');
  await expect(page.getByText(/at least 2 columns/).first()).toBeVisible();
});

test('the review lists what will be skipped, and the import creates the rest', async ({ page }) => {
  await upload(page, `email,password,quota\n${A},${PASS},50M\n${B},${PASS}\ninfo@example.com,${PASS}\n`);
  await expect(page.getByText('These addresses will be skipped')).toBeVisible();
  await expect(page.locator('li', { hasText: 'info@example.com' })).toContainText('domain does not exist');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  // nothing is made before the confirmation, and the passwords aren't on the page
  expect(await mailboxes(page)).not.toContain(A);
  expect(await page.content()).not.toContain(PASS);

  await page.locator('#installButton').click();
  await expect(page.locator('#statusMessage')).toContainText(`[2/2]`, { timeout: 60_000 });
  await expect.poll(async () => { const t = await mailboxes(page); return [t.includes(A), t.includes(B), t.includes('info@example.com')]; }, { timeout: 30_000 }).toEqual([true, true, false]);
});

test('the confirmation works once, and a repeated file adds nothing', async ({ page }) => {
  await page.goto('/emails/import');
  expect((await panelFetch(page, 'POST', '/emails/import/confirm', {}, { form: true })).text).toContain('No import data found');
  await upload(page, `email,password\n${A},${PASS}\n`);
  await expect(page.locator('li', { hasText: A })).toContainText('address already exists');
  await expect(page.locator('#installButton')).toHaveCount(0);
});

test('migrate does not connect to addresses inside the server', async ({ page }) => {
  await page.goto('/emails/migrate');
  test.skip(!page.url().includes('/emails/migrate'), 'migrating emails is not on this plan');
  for (const source_host of ['127.0.0.1', 'localhost', '10.0.0.1', '169.254.169.254', '[::1]']) {
    const r = await panelFetch(page, 'POST', '/emails/migrate/test', { source_host, source_port: '993', source_security: 'ssl', source_user: 'a@example.com', source_password: 'x', destination: A, destination_password: PASS }, { form: true });
    expect(r.status, `${source_host}: ${r.text.slice(0, 150)}`).toBe(400);
  }
});

test('migrate refuses a mailbox of somebody else and unknown logs', async ({ page }) => {
  await page.goto('/emails/migrate');
  test.skip(!page.url().includes('/emails/migrate'), 'migrating emails is not on this plan');
  for (const url of ['/emails/migrate/test', '/emails/migrate']) {
    const r = await panelFetch(page, 'POST', url, { source_host: 'imap.example.com', source_port: '993', source_security: 'ssl', source_user: 'a@example.com', source_password: 'x', destination: 'info@example.com', destination_password: 'x' }, { form: true });
    expect(r.status, `${url}: ${r.text.slice(0, 150)}`).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  }
  for (const id of ['nope', '..%2f..%2fbackup.env', '%2e%2e']) {
    const res = await page.request.get(`/emails/migrate/log/${id}`, { maxRedirects: 0 });
    expect(res.status(), id).not.toBe(200);
  }
  const status = await panelFetch(page, 'GET', '/emails/migrate/status');
  expect(status.status).toBe(200);
  expect(status.text).not.toContain(PASS);
  // nothing runs, so there is nothing to cancel
  expect((await panelFetch(page, 'POST', '/emails/migrate/cancel')).status).toBeGreaterThanOrEqual(400);
});
