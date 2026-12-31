import { test, expect } from '@playwright/test';
import { PANEL_USER, loginAsUser } from '../op-settings';

// ClamAV runs only while files are scanned: a stopped one isn't an error, and a scan in OpenPanel starts it

test.setTimeout(4 * 60_000);

const row = (page: any) => page.locator('tr', { hasText: 'clamav' }).first();

test('stopped ClamAV starts for a scan', async ({ page, browser }, testInfo) => {
  await page.goto('/services');
  test.skip((await row(page).count()) === 0, 'ClamAV is not a service here');
  const t = await page.locator('input[name="csrf_token"], meta[name="csrf-token"]').first().evaluate((e: any) => e.value || e.content);
  await page.request.post('/service/stop/clamav', { form: { csrf_token: t }, headers: { Referer: page.url(), 'X-CSRFToken': t } });
  await page.goto('/services');
  const text = await row(page).innerText();
  test.skip(!/Starts when needed/.test(text), `CLAMAV_IDLE_STOP is off or the module is, the row says: ${text.replace(/\s+/g, ' ').slice(0, 80)}`);

  const panel = await loginAsUser(browser, testInfo, PANEL_USER);
  await panel.goto('/malware-scanner');
  await panel.locator('#start-scan-btn').click();
  await expect(panel.locator('#start-scan-btn')).toBeHidden();
  await expect(panel.locator('#start-scan-btn')).toBeVisible({ timeout: 180_000 });
  await expect(panel.locator('#scan-results')).not.toContainText(/not running|could not be started/i);
  await panel.context().close();

  await page.goto('/services');
  await expect(row(page)).not.toContainText('Starts when needed');
});
