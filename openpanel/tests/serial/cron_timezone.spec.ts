import { test, expect, type Page } from '@playwright/test';
import { bulkRun, bulkSelect, withProjectPage } from '../../helpers';
import { panelFetch, runId } from '../lib/panel';

// jobs run by the clock of this zone, a wrong one moves every job of the account

const JOB = `tz-${runId()}`;
let before = 'UTC';

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const zone = async (page: Page) => page.locator('form[action="/cronjobs/timezone"] select[name="timezone"]').inputValue();
const set = (page: Page, timezone: string) => panelFetch(page, 'POST', '/cronjobs/timezone', { timezone }, { form: true });

test.beforeAll(async ({ browser }, testInfo) => withProjectPage(browser, testInfo, async page => {
  testInfo.setTimeout(120_000);
  // the zone is on the summary, which needs a job; this one never runs during the test
  await page.goto('/cronjobs/new');
  await page.locator('#container').selectOption('php-fpm-8.5');
  await page.getByRole('radio', { name: /custom/i }).check();
  await page.locator('#schedule').fill('0 0 5 1 1 *');
  await page.locator('#command').fill('true');
  await page.locator('#comment').fill(JOB);
  await page.getByRole('button', { name: /schedule cronjob/i }).click();
  await expect(page.getByText('Cron job created and saved successfully!')).toBeVisible({ timeout: 60_000 });
  await page.goto('/cronjobs');
  before = await zone(page);
}));

test.afterAll(async ({ browser }, testInfo) => withProjectPage(browser, testInfo, async page => {
  await page.goto('/cronjobs');
  await set(page, before);
  await page.goto('/cronjobs');
  await bulkSelect(page, [JOB], '#cronjobs-table tbody tr');
  await bulkRun(page, 'delete');
}));

test('the zone is saved and used for the next run', async ({ page }) => {
  await page.goto('/cronjobs');
  await page.getByRole('button', { name: 'Change time zone' }).first().click({ force: true });
  const form = page.locator('form[action="/cronjobs/timezone"]');
  await form.locator('select[name="timezone"]').selectOption('Asia/Tokyo');
  await form.locator('button[type="submit"]').click();
  await expect(page.getByText('Cron time zone set to Asia/Tokyo.').first()).toBeVisible({ timeout: 60_000 });
  expect(await zone(page)).toBe('Asia/Tokyo');
  await page.goto('/cronjobs/new');
  expect(await page.content()).toContain('Asia/Tokyo');
  await page.goto('/cronjobs');
  await expect(page.locator('#cronjobs-table tbody tr', { hasText: JOB }), 'the job is still there').toHaveCount(1);
});

test('unknown zones are refused and nothing else gets into the env file', async ({ page }) => {
  await page.goto('/cronjobs');
  for (const tz of ['', 'Mars/Base', '../../etc/passwd', 'UTC\nMYSQL_TYPE=evil', 'UTC"; true']) {
    const r = await set(page, tz);
    expect(r.text.includes('Unknown time zone.'), JSON.stringify(tz)).toBe(true);
  }
  await page.goto('/cronjobs');
  expect(await zone(page)).toBe('Asia/Tokyo');
});
