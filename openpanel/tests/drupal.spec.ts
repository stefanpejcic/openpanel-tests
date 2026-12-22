import { test, expect } from '@playwright/test';
import { openSiteTab } from '../site-tabs';
import { cmsSharedTests } from './lib/cms';
import { ensureDomains, runInstaller } from '../helpers';

const DOMAIN = 'drupal.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

const SITE_NAME = 'My Drupal Site';
const ADMIN_EMAIL = `admin@${DOMAIN}`;

test.setTimeout(20 * 60 * 1000); // composer-based install, can be slow

test.describe.configure({ mode: 'serial' });

test.describe('Drupal autoinstaller', () => {

  test('1. install app', async ({ page }) => {
    await page.goto('/drupal/install');

    await page.locator('#site_name').fill(SITE_NAME);
    await page.locator('#domain_id').selectOption({ label: DOMAIN });
    await page.locator('#admin_email').fill(ADMIN_EMAIL);
    // admin_username, admin_password and db_* fields are pre-filled by the page's own JS

    await runInstaller(page, 'drupal', 18 * 60 * 1000);
  });

  test('2. verify app appears on /sites', async ({ page }) => {
    await page.goto('/sites');

    const row = page.locator(`tr[id="site-row-${DOMAIN}"]`);
    await expect(row).toBeVisible();

    await row.getByRole('link', { name: 'Manage', exact: true }).click();
    await expect(page).toHaveURL(`/website?domain=${DOMAIN}`);
  });

  test('3. verify app is responding', async ({ page }) => {
    const url = `https://${DOMAIN}/`;
    await page.goto(url);

    // since 11.5 Drupal's own front page answers visitors with "Access denied", so check the title, not the body
    await expect(async () => {
      await page.reload();
      await expect(page).toHaveTitle(new RegExp(SITE_NAME), { timeout: 2000 });
    }).toPass({ timeout: 90_000 });
    console.log('Drupal autoinstaller is fully working');
  });

  test('4. admin auto-login link generation works', async ({ page }) => {
    await page.goto(`/website?domain=${DOMAIN}`);

    await page.locator('#drupal_login_button').click();
    await expect(page.getByText(/auto-login link/i)).toBeVisible({ timeout: 15000 });

    console.log('drupal admin login link generation is working');
  });


  // cache, logs, maintenance, backups... the routes every cms app shares
  cmsSharedTests('drupal', DOMAIN, ['cache', 'logs', 'maintenance', 'backups', 'clone'], { path: '/user/login' });

  test('5. remove app', async ({ page }) => {
    // stopping and removing the app's containers takes longer than 30s on a busy box
    test.setTimeout(90_000);
    await page.goto(`/website?domain=${DOMAIN}`);
    await openSiteTab(page, 'remove');

    await page.getByRole('button', { name: 'Delete Application' }).click();
    await page.getByRole('button', { name: 'Confirm delete' }).click();

    await page.waitForURL('/sites', { timeout: 60000 });
    await expect(page.locator(`tr[id="site-row-${DOMAIN}"]`)).not.toBeVisible();

    console.log('drupal uninstall is working');
  });

});
