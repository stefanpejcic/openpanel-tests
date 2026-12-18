import { test, expect, type Page } from '@playwright/test';

// Settings > Modules > Gavran: its container runs while the module is on and is removed when it's off,
// phpMyAdmin keeps running next to it either way. This replaces the phpMyAdmin or Gavran choice in
// Settings > OpenPanel, which is gone since both run side by side.

const ROWS = '#exiting_users tbody tr:not([data-cluster-node])';

// Active, Inactive, or missing when /services has no row for the container
async function serviceStatus(page: Page, realName: string): Promise<string> {
  await page.goto('/services');
  const row = page.locator(ROWS).filter({ has: page.locator('td', { hasText: new RegExp(`^\\s*${realName}\\s*$`) }) }).first();
  if (await row.count() === 0) return 'missing';
  const text = await row.innerText();
  if (/\bInactive\b/.test(text)) return 'Inactive';
  return /\bActive\b/.test(text) ? 'Active' : 'unknown';
}

async function enabledModules(page: Page): Promise<string[]> {
  await page.goto('/settings/modules');
  return page.locator('#tour-modules-grid [data-row]:not([data-locked])').evaluateAll(rows =>
    rows.filter(el => (window as any).Alpine.$data(el).enabled).map(el => el.querySelector('input[name]')?.getAttribute('name') ?? '').filter(Boolean));
}

async function saveModules(page: Page, on: string[]) {
  await page.goto('/settings/modules');
  // same as settings_modules.spec.ts: each card's state is set, then the form is marked changed
  await page.evaluate(names => {
    document.querySelectorAll('[data-row]:not([data-locked])').forEach(el => {
      const name = el.querySelector('input[name]')?.getAttribute('name');
      if (name) (window as any).Alpine.$data(el).enabled = names.includes(name);
    });
    document.querySelector('form:has(#tour-modules-grid)')?.dispatchEvent(new CustomEvent('modules-dirty', { bubbles: true }));
  }, on);
  const saved = page.waitForResponse(r => r.url().includes('/settings/modules') && r.request().method() === 'POST');
  await page.locator('#tour-save-modules-btn').click();
  expect((await saved).status()).toBeLessThan(400);
  await page.waitForLoadState();
}

test('the database client choice is gone from Settings > OpenPanel', async ({ page }) => {
  await page.goto('/settings/open-panel');
  await expect(page.locator('select#db_client')).toHaveCount(0);
  await expect(page.locator('button[formaction="/settings/open-panel/db-client"]')).toHaveCount(0);
});

test('Gavran is a module that can be switched', async ({ page }) => {
  await page.goto('/settings/modules');
  await expect(page.locator('#tour-modules-grid input[name="gavran"]')).toHaveCount(1);
});

test('switching the Gavran module off removes its container and on starts it again, phpMyAdmin keeps running', async ({ page }) => {
  // the container is started in the background after the save, the first start can pull the image
  test.setTimeout(10 * 60_000);
  const original = await enabledModules(page);
  test.skip(await serviceStatus(page, 'gavran') === 'missing', 'Gavran is not on the services list of this server');
  const wasOn = original.includes('gavran');
  const phpmyadmin = await serviceStatus(page, 'phpmyadmin');
  const flipped = wasOn ? original.filter(m => m !== 'gavran') : [...original, 'gavran'];
  try {
    await saveModules(page, flipped);
    await expect.poll(() => serviceStatus(page, 'gavran'), { timeout: 5 * 60_000, intervals: [5_000] }).toBe(wasOn ? 'Inactive' : 'Active');
    expect(await serviceStatus(page, 'phpmyadmin'), 'phpMyAdmin is not touched').toBe(phpmyadmin);

    await saveModules(page, original);
    await expect.poll(() => serviceStatus(page, 'gavran'), { timeout: 5 * 60_000, intervals: [5_000] }).toBe(wasOn ? 'Active' : 'Inactive');
  } finally {
    // the modules list goes back even when a check failed, a failed save above must not leave Gavran flipped
    if ((await enabledModules(page)).includes('gavran') !== wasOn) await saveModules(page, original);
  }
});
