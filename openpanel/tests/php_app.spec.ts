import { test, expect } from '@playwright/test';
import { openSiteTab } from '../site-tabs';
import { ensureDomains, expectInstallSuccess } from '../helpers';
import { panelFetch, waitForSite, writeFile } from './lib/panel';

// a composer project through /php/install

const DOMAIN = 'phpapp.tests.openpanel.org';
const NOT_MINE = 'definitely-not-owned-domain.example';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

test.describe('PHP application', () => {

  test('1. install app and run composer install', async ({ page }) => {
    test.setTimeout(6 * 60_000);
    await writeFile(page, `${DOMAIN}/composer.json`, '{ "require": { "psr/log": "^3.0" } }');
    // only answers when composer really installed the package
    await writeFile(page, `${DOMAIN}/index.php`, `<?php
require __DIR__ . '/vendor/autoload.php';
echo interface_exists('Psr\\\\Log\\\\LoggerInterface') ? 'composer works' : 'package missing';
`);

    const res = await page.goto('/php/install');
    test.skip(!res?.ok() || !page.url().includes('/php/install'), 'PHP applications are not on this plan');
    await page.locator('#domain_id').selectOption({ label: DOMAIN });
    await page.locator('#autorun_composer_install').check();
    await page.locator('#installButton').click();
    await expect(page.getByText(/setup completed/i).and(page.locator(':not(pre)'))).toBeVisible({ timeout: 4 * 60_000 });
    await expectInstallSuccess(page);
  });

  test('2. verify app appears on /sites', async ({ page }) => {
    await page.goto('/sites');
    const row = page.getByRole('row').filter({ hasText: DOMAIN });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: 'Manage', exact: true }).click();
    await expect(page).toHaveURL(`/website?domain=${DOMAIN}`);
  });

  test('3. verify app is responding', async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await waitForSite(page, `https://${DOMAIN}/`, /composer works/);
  });

  test('4. composer install, update and their log', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await page.goto(`/website?domain=${DOMAIN}`);
    const install = await panelFetch(page, 'POST', `/php/manage/composer-install/${DOMAIN}`);
    expect(install.status, install.text).toBe(200);
    expect(install.json.message).toContain('composer install completed successfully');
    const update = await panelFetch(page, 'POST', `/php/manage/composer-update/${DOMAIN}`, { optimize_autoloader: 'on' }, { form: true });
    expect(update.status, update.text).toBe(200);

    const logs = await panelFetch(page, 'GET', `/php/manage/logs/${DOMAIN}`);
    expect(logs.status).toBe(200);
    expect(logs.text).toContain('=== composer install');
    expect(logs.text).toContain('=== composer update');
  });

  test('5. a broken composer.json is reported', async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await writeFile(page, `${DOMAIN}/composer.json`, '{ not json');
    const r = await panelFetch(page, 'POST', `/php/manage/composer-install/${DOMAIN}`);
    expect(r.status).toBe(500);
    expect(r.json.error).toContain('composer install failed');
  });

  test('6. other domains are refused', async ({ page }) => {
    await page.goto('/sites');
    for (const [method, action] of [['POST', 'composer-install'], ['POST', 'composer-update'], ['GET', 'logs'], ['POST', 'delete']]) {
      expect((await panelFetch(page, method, `/php/manage/${action}/${NOT_MINE}`)).status, action).toBe(403);
    }
  });

  test('7. remove app', async ({ page }) => {
    // stopping and removing the app's containers takes longer than 30s on a busy box
    test.setTimeout(90_000);
    await page.goto(`/website?domain=${DOMAIN}`);
    await openSiteTab(page, 'remove');
    await page.getByRole('button', { name: 'Delete Application' }).click();
    await page.getByRole('button', { name: 'Confirm delete' }).click();
    await page.waitForURL('/sites', { timeout: 60_000 });
    await expect(page.getByRole('row').filter({ hasText: DOMAIN })).toHaveCount(0);
  });

});
