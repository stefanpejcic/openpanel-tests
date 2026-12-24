import { test, expect, type Page } from '@playwright/test';
import { openSiteTab } from '../site-tabs';
import { bulkReply, bulkRun, bulkSelect, bulkSelectAllAndClear, ensureDomainPhp, ensureDomains, expectInstallSuccess, panelOlderThan } from '../helpers';

// own domain, the waf, maintenance and remove tests change what it serves
// WP_DOMAIN runs it on another account's domain, e.g. a fresh one for the quota test (openpanel-tests/opencli/quota.sh)
const domain = process.env.WP_DOMAIN || 'wordpress.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, domain);
});

const WP_ADMIN = {
  url: `https://${domain}/wp-admin`,
  username: 'admin',
  password: 'b67sf97sfs3sedf45',
};

test.setTimeout(5 * 60 * 1000);


// the wp-admin tests load so many files that the domain's rate limit answers 429 for a bit, with an empty body, so a blank
// page here is the limit and not WordPress: ask again until it lets go
async function gotoSite(page: Page, url: string) {
  await expect(async () => {
    const res = await page.goto(url);
    expect(res?.status(), `${url} is rate limited`).not.toBe(429);
  }).toPass({ timeout: 90_000, intervals: [5000] });
}


test('list wordpress sites', async ({ page }) => {
  await page.goto('/wordpress');
  await expect(page).toHaveURL(/wordpress/);
  await expect(page.locator('body')).toContainText(/install wordpress|no wordpress sites|wordpress/i, { timeout: 20000 });
  console.log('wordpress list page accessible');
});


// before 2.0.41 an old PHP ended in "exit status 255" after the files and the database were made
test('install is refused before anything is unpacked when the PHP version is too old', async ({ page, browser }, testInfo) => {
  test.setTimeout(15 * 60 * 1000);
  test.skip(await panelOlderThan(page, '2.0.41'), 'the check is new in 2.0.41');

  await page.goto('/php/domains');
  const row = page.locator('tbody tr').filter({ hasText: domain }).first();
  const before = (await row.locator('td').nth(2).textContent())?.match(/\d+\.\d+/)?.[0];
  expect(before, `no PHP version shown for ${domain}`).toBeTruthy();

  await ensureDomainPhp(browser, testInfo, domain, '5.6');
  try {
    await page.goto('/wordpress/install');
    await page.locator('#domain_id').selectOption({ label: domain });
    await page.locator('#website_name').fill('Too old');
    await page.locator('#admin_email').fill(`admin@${domain}`);
    await page.locator('#admin_username').fill(WP_ADMIN.username);
    await page.locator('#admin_password').fill(WP_ADMIN.password);

    // the first use of a PHP version downloads its image
    const response = page.waitForResponse(
      r => r.url().includes('/wordpress/install') && r.request().method() === 'POST',
      { timeout: 6 * 60_000 },
    );
    await page.locator('#installButton').click();
    const log = await (await response).text();
    expect(log).toMatch(/WordPress [\d.]+ needs PHP [\d.]+ or newer and this domain runs PHP 5\.6/);
    expect(log).not.toContain('Extracting files');

    await page.goto('/wordpress');
    await expect(page.locator('tbody tr').filter({ hasText: domain })).toHaveCount(0);
  } finally {
    await ensureDomainPhp(browser, testInfo, domain, before!);
  }
});


test('install wordpress', async ({ page }) => {
  test.setTimeout(10 * 60 * 1000);

  await page.goto('/wordpress/install');
  await expect(page).toHaveURL(/wordpress\/install/);

  await page.locator('#domain_id').selectOption({ label: domain });

  await page.locator('#website_name').fill('My Site');
  await page.locator('#site_description').fill('another site testing');

  await page.locator('#admin_email').fill(`admin@${domain}`);
  await page.locator('#admin_username').fill(WP_ADMIN.username);
  await page.locator('#admin_password').fill(WP_ADMIN.password);

  await page.locator('#installButton').click();

  // slower while other workers install apps too
  await expect(page.getByText(/WordPress installation completed!/i).and(page.locator(':not(pre)')).first()).toBeVisible({ timeout: 5 * 60_000 });
  console.log('wordpress install completed');
  await expectInstallSuccess(page);
  await expect(page.locator('#succUser')).toHaveText(WP_ADMIN.username);

  await page.goto('/wordpress');
  await expect(page.locator('body')).toContainText(domain, { timeout: 20000 });
  console.log('wordpress site appears in list');

  // the first requests right after the install can come back empty, so reload until the post shows
  await expect(async () => {
    await page.goto(`http://${domain}`);
    await expect(page.locator('body')).toContainText('Hello world!', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  console.log('wordpress install is working');
});


test.describe.serial('wp-admin tests', () => {
  test.beforeEach(async ({ page }) => {
    // the login shares the test's budget, a site that is busy updating needs more than one try
    test.setTimeout(8 * 60 * 1000);
    // right after a plugin or core update the site can briefly serve a maintenance page, for the form or for the login itself
    await expect(async () => {
      await page.goto(WP_ADMIN.url.replace(/\/wp-admin$/, '/wp-login.php'), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await expect(page.locator('#user_login'), `no login form, page shows: ${(await page.locator('body').innerText()).slice(0, 200)}`).toBeVisible({ timeout: 30000 });
      await page.fill('#user_login', WP_ADMIN.username);
      await page.fill('#user_pass', WP_ADMIN.password);
      await page.click('#wp-submit');
      // a core update leaves the database update to the first login
      const dbUpdate = page.locator('a.button[href*="upgrade.php?step=1"]');
      const bar = page.locator('#wpadminbar');
      await expect(bar.or(dbUpdate).first(), `not logged in, ${page.url()} shows: ${(await page.locator('body').innerText()).slice(0, 200)}`).toBeVisible({ timeout: 30000 });
      if (await dbUpdate.isVisible()) {
        await dbUpdate.click();
        await page.goto(WP_ADMIN.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      }
      await expect(bar).toBeVisible({ timeout: 30000 });
    }).toPass({ timeout: 240000 });
  });

  test('wp-admin - upgrade wordpress core', async ({ page }) => {
    // the beforeEach login shares this budget, so the update itself gets the 5 minutes it waits for below
    test.setTimeout(10 * 60 * 1000);

    await page.goto(`${WP_ADMIN.url}/update-core.php`, { waitUntil: 'domcontentloaded' });

    const upgradeButton = page.locator('input#upgrade[name="upgrade"]');
    if (await upgradeButton.count()) {
      await expect(upgradeButton).toBeVisible();
      const offered = await upgradeButton.getAttribute('value');
      console.log(`WordPress core update available (${offered}), clicking update button...`);
      await Promise.all([
        page.waitForURL(/update\.php|update-core\.php/, { timeout: 60_000, waitUntil: 'commit' }),
        upgradeButton.click(),
      ]);
      // the update page streams its progress and can stay blank until the download from wordpress.org
      // finishes (#1485: <body></body> for 5 min), so if it never renders, check the result on a fresh load:
      // update-core.php stops offering the same update once core is updated (it shows "Re-install" instead)
      const done = /WordPress has been updated|Update Complete|Welcome to WordPress|Success/i;
      const rendered = await expect(page.locator('body')).toContainText(done, { timeout: 4 * 60 * 1000 })
        .then(() => true, () => false);
      if (!rendered) {
        console.log('update page never rendered, checking update-core.php instead');
        await expect(async () => {
          await page.goto(`${WP_ADMIN.url}/update-core.php`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          await expect(page.locator('#wpadminbar')).toBeVisible({ timeout: 10_000 });
          if (!/re-?install/i.test(offered ?? '')) {
            const btn = page.locator('input#upgrade[name="upgrade"]');
            const now = (await btn.count()) ? await btn.getAttribute('value') : null;
            expect(now, 'core update still offered').not.toBe(offered);
          }
        }).toPass({ timeout: 4 * 60 * 1000 });
      }
      console.log('WordPress core update completed');
    } else {
      console.log('WordPress core already up to date');
    }
  });

test('wp-admin - install scrollchart plugin', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);

  const scrollchartCard = page
    .locator('.plugin-card')
    .filter({ hasText: 'Scrollchart' })
    .first();

  // right after the core upgrade wp-admin can hang or show maintenance for a bit, so reload the search
  await expect(async () => {
    await page.goto(`${WP_ADMIN.url}/plugin-install.php?s=Scrollchart&tab=search&type=term`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await expect(scrollchartCard).toBeVisible({ timeout: 20000 });
  }).toPass({ timeout: 150000 });

  const installButton = scrollchartCard.locator('.install-now');

  if (await installButton.count()) {
    console.log('Installing Scrollchart plugin...');
    await installButton.click();

    // usually the card updates over ajax, sometimes wp-admin goes to the classic update.php page instead
    await expect(
      scrollchartCard.filter({ hasText: /Installed|Activate/i }).or(page.getByText(/Successfully installed the plugin/i)).first()
    ).toBeVisible({ timeout: 60000 });
  } else {
    console.log('Plugin may already be installed.');
  }

  await page.goto(`${WP_ADMIN.url}/plugins.php`, { waitUntil: 'domcontentloaded' });

  await expect(page.locator('body')).toContainText('Scrollchart', {
    timeout: 30000,
  });

  console.log('SUCCESS: Scrollchart found on Installed Plugins page');
});

test('wp-admin - upload media', async ({ page }) => {
  test.setTimeout(6 * 60 * 1000);
  // 5 MB of plain text, a .txt WordPress accepts without image processing, unique per run
  const name = `quota-upload-${process.env.TEST_RUN_ID || Date.now()}.txt`;
  const line = 'openpanel quota upload test '.repeat(4) + '\n';
  const buffer = Buffer.from(line.repeat(Math.ceil((5 * 1024 * 1024) / line.length)));

  // the plain form instead of the drag and drop uploader. The domain's rate limit can answer 429 for a bit after the
  // earlier tests, to the form, the upload or the list, so each of them is tried again
  await expect(async () => {
    await page.goto(`${WP_ADMIN.url}/media-new.php?browser-uploader`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await expect(page.locator('#async-upload')).toBeAttached({ timeout: 10000 });
    await page.locator('#async-upload').setInputFiles({ name, mimeType: 'text/plain', buffer });
    const [res] = await Promise.all([
      // the upload goes through the site's own php, over a minute while the installers load the server
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/media-new.php'), { timeout: 150000 }),
      page.locator('#html-upload').click(),
    ]);
    expect(res.status(), 'upload answered').toBe(302);
  }).toPass({ timeout: 200000, intervals: [10000] });

  await expect(async () => {
    const res = await page.goto(`${WP_ADMIN.url}/upload.php?mode=list&s=${encodeURIComponent(name.replace(/\.txt$/, ''))}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    expect(res?.status(), 'list answered').toBe(200);
  }).toPass({ timeout: 60000, intervals: [10000] });
  await expect(page.locator('#the-list')).toContainText(name.replace(/\.txt$/, ''), { timeout: 30000 });
  console.log(`SUCCESS: ${name} (${buffer.length} bytes) is in the media library`);
});

test('wp-admin - install nexusslash theme', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);

  const nexusslashTheme = page.locator('.theme[data-slug="nexusslash"]').first();

  // the search goes out to api.wordpress.org and sometimes comes back empty, so reload it
  await expect(async () => {
    // not networkidle, wp-admin's heartbeat and the theme API search keep the network busy so it can hang
    await page.goto(`${WP_ADMIN.url}/theme-install.php?search=nexusslash`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await expect(nexusslashTheme).toBeVisible({ timeout: 20000 });
  }).toPass({ timeout: 120000 });
  await expect(nexusslashTheme.locator('.theme-name')).toHaveText(/NexusSlash/i);

  const installButton = nexusslashTheme.locator(
    'a.theme-install[data-slug="nexusslash"]'
  );

  if (await installButton.count()) {
    console.log('Installing NexusSlash theme...');

    await installButton.click();

    // Wait for the Install button to become Activate
    const activateButton = nexusslashTheme.locator(
      'a.activate, a.theme-activate, .button.activate'
    );

    // the theme zip comes from wordpress.org, same allowance as the plugin install
    await expect(activateButton).toBeVisible({
      timeout: 60000,
    });

    console.log('NexusSlash installation completed.');
  } else {
    console.log('NexusSlash theme may already be installed.');
  }

  await page.goto(`${WP_ADMIN.url}/themes.php`, {
    waitUntil: 'domcontentloaded',
  });

  await expect(page.locator('body')).toContainText(/NexusSlash/i, {
    timeout: 30000,
  });

  console.log('SUCCESS: NexusSlash found on Installed Themes page');
});
});

test('wordpress security hardening page', async ({ page }) => {
  await page.goto(`/wordpress/secure/${domain}`);
  await expect(page).toHaveURL(/wordpress\/secure/);
  await expect(page.locator('body')).toContainText('[]');
  console.log('wordpress security page accessible');
});


test('wordpress vulnerability scan', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);
  await page.goto(`/json/wp_vulnerability/${domain}`);
  await expect(page.locator('body')).toContainText(/core_version_|plugin_|theme_/i, { timeout: 30000 });
  console.log('wordpress vulnerability scan page working');
});


test('wp-cli check update preferences check', async ({ page }) => {
  await page.goto(`/wordpress/wp-cli/update_info?domain=${domain}&docroot=/var/www/html/wordpress.tests.openpanel.org`);  
  await expect(page.locator('body')).toContainText(/WP_AUTO_UPDATE_CORE|WP_AUTO_UPDATE_PLUGINS|WP_AUTO_UPDATE_THEMES/i, { timeout: 30000 });
  console.log('wp-cli update check working');
});


test('generate backup', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);
  await page.goto(`/website?domain=${domain}`);

  // route is POST-only and needs the csrf header
  const result = await page.evaluate(async (d) => {
    const res = await fetch(`/wordpress/backup/run/${d}?docroot=/var/www/html/${d}&backup_database=true&backup_files=true`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': (window as any).csrf_token },
    });
    return { status: res.status, body: await res.text() };
  }, domain);

  expect(result.status, result.body).toBe(200);
  expect(result.body).toContain('Backup completed successfully!');
  console.log('wordpress backup generated');
});


test('list backup', async ({ page }) => {
  test.setTimeout(3 * 60 * 1000);
  await page.goto(`/wordpress/backup/get_dates/${domain}?docroot=/var/www/html/wordpress.tests.openpanel.org`);
  await expect(page.locator('body')).toContainText(/hasFilesBackup|hasDbBackup|date/i, { timeout: 2 * 60 * 1000 });
  console.log('wordpress backup available');
});


test('wordpress reload data', async ({ page }) => {
  await page.goto('/wordpress/reload_data');
  // should return JSON or redirect back
  const body = await page.locator('body').textContent();
  expect(body).toBeTruthy();
  console.log('wordpress reload data working');
});


// TODO: cover wp-manager tabs: security, updates, debugging, backup, clone, remove

test('wp manager data', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  // WP version (e.g. 6.5.2)
  const wpVersion = await page.locator('#wp-version').textContent();
  expect(wpVersion).toMatch(/\b\d+\.\d+(\.\d+)?\b/);

  // PHP version (e.g. 8.1.12)
  const phpVersion = await page.locator('#php-version').textContent();
  expect(phpVersion).toMatch(/\b\d+\.\d+(\.\d+)?\b/);

  // MySQL / MariaDB version (e.g. 10.6.12-MariaDB or 8.0.36)
  const mysqlVersion = await page.locator('#mysql-version').textContent();
  expect(mysqlVersion).toMatch(/\b(\d+\.\d+(\.\d+)?)([-\w]*)\b/i);

  // Created date
  const createdDate = await page.locator('#created_date').textContent();
  expect(createdDate?.trim().length).toBeGreaterThan(0);

  // files size (e.g. 83M, 1.2 GB, 512KB)
  // both sizes load after the page and show Calculating.. until then
  await expect(page.locator('#filesSize')).toHaveText(/\b\d+(\.\d+)?\s?(K|M|G|T)?B?\b/i, { timeout: 60_000 });

  // db size (e.g. 0.78 MB)
  await expect(page.locator('#databaseSize')).toHaveText(/\b\d+(\.\d+)?\s?(K|M|G|T)?B\b/i, { timeout: 60_000 });

  // db logins
  // localhost means the socket, accounts that have it mounted use that instead of the mysql/mariadb service name
  await expect(page.locator('#database-host')).toHaveText(/localhost|mysql|mariadb/i);
  const selectors = [
    '#database-table-prefix',
    '#database-password',
    '#database-name',
    // #wp_cache_type went away when caching moved to its own Cache tab, the cache flush test covers that
  ];

  for (const selector of selectors) {
    const text = await page.locator(selector).textContent();
    expect(text?.trim().length).toBeGreaterThan(0);
  }

  console.log('wp manager options are functional');
});


test('live preview', async ({ page }) => {
  test.skip(true, 'https://github.com/stefanpejcic/OpenPanel/issues/1209 preview hostname gives Cloudflare 522');
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Live Preview' }).click();

  const previewPage = await popupPromise;
  await previewPage.waitForLoadState();
  await expect(previewPage.locator('body')).toContainText('Hello world!');

  console.log('live preview is working');
});


test('wp-admin autologin', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  // the link works once, so a login that ran into the rate limit (see gotoSite) needs a new one
  await expect(async () => {
    const popupPromise = page.waitForEvent('popup', { timeout: 30_000 });
    await page.locator('#login_button_text').click();

    const previewPage = await popupPromise;
    await previewPage.waitForLoadState();
    const text = await previewPage.locator('body').innerText();
    await previewPage.close();
    expect(text).toContain('admin');
  }).toPass({ timeout: 2 * 60_000, intervals: [10_000] });

  console.log('wp-admin login is working');
});


test('general options', async ({ page }) => {
  const domain = 'wordpress.tests.openpanel.org';
  const websiteUrl = `/website?domain=${domain}`;

  const newBlogName = 'Test Blog Name';
  const newBlogDescription = 'Test Blog Description';
  const newAdminEmail = 'test@example.com';

  const expectedSuccessToast = 'General options saved successfully.';

  // Open website settings
  await page.goto(websiteUrl);
  await openSiteTab(page, 'settings');

  // General settings locators
  const blogName = page.locator('#blogname');
  const blogDescription = page.locator('#blogdescription');
  const adminEmail = page.locator('#admin_email');

  const usersCanRegister = page.locator('#users_can_register');
  const blogPublic = page.locator('#blog_public');
  const defaultPingStatus = page.locator('#default_ping_status');

  // Wait until settings are loaded, they arrive a moment after the tab opens and would overwrite anything changed before
  await expect(blogName).toBeVisible();
  await expect(blogName).not.toHaveValue('');
  await expect(blogDescription).toBeVisible();
  await expect(adminEmail).toBeVisible();

  // Update text values
  await blogName.fill(newBlogName);
  await blogDescription.fill(newBlogDescription);
  await adminEmail.fill(newAdminEmail);

  // Toggle checkboxes and remember expected states
  const expectedUsersCanRegister = !(await usersCanRegister.isChecked());
  const expectedBlogPublic = !(await blogPublic.isChecked());
  const expectedDefaultPingStatus = !(await defaultPingStatus.isChecked());

  await usersCanRegister.click();
  await blogPublic.click();
  await defaultPingStatus.click();

  // Verify checkbox state changed before saving
  await expect(usersCanRegister).toBeChecked({
    checked: expectedUsersCanRegister,
  });

  await expect(blogPublic).toBeChecked({
    checked: expectedBlogPublic,
  });

  await expect(defaultPingStatus).toBeChecked({
    checked: expectedDefaultPingStatus,
  });

  // Start waiting for backend response BEFORE clicking Save
  const saveResponsePromise = page.waitForResponse(
    response =>
      response.url().includes('/wordpress/wp-cli/update_site_information') &&
      response.request().method() === 'POST',
    { timeout: 30_000 }
  );

  // Save
  await page.locator('#saveGeneralBtn').click();

  // Verify loading toast appears
  const loadingToast = page.getByText(
    'Saving general settings... Please wait.',
    { exact: true }
  );

  await expect(loadingToast).toBeVisible({
    timeout: 5_000,
  });

  // Wait for backend operation
  const saveResponse = await saveResponsePromise;

  expect(
    saveResponse.ok(),
    `Save request failed with HTTP ${saveResponse.status()}`
  ).toBeTruthy();

  const saveResult = await saveResponse.json();

  expect(saveResult.error).toBeFalsy();

  // Verify backend returned exactly the expected success message
  expect(saveResult.message).toBe(expectedSuccessToast);

  // Verify the SUCCESS TOAST itself appears with the exact expected text
  const successToast = page.getByText(expectedSuccessToast, {
    exact: true,
  });

  await expect(successToast).toBeVisible({
    timeout: 15_000,
  });

  // Optional extra assertion:
  // make sure the actual visible text is exactly what we expect
  await expect(successToast).toHaveText(expectedSuccessToast);

  // Reload to verify persistence
  await page.goto(websiteUrl);
  await openSiteTab(page, 'settings');

  // Wait until saved values are loaded again
  await expect(blogName).toHaveValue(newBlogName, {
    timeout: 20_000,
  });

  // Verify persisted text values
  await expect(blogDescription).toHaveValue(newBlogDescription);
  await expect(adminEmail).toHaveValue(newAdminEmail);

  // Verify persisted checkbox states
  await expect(usersCanRegister).toBeChecked({
    checked: expectedUsersCanRegister,
  });

  await expect(blogPublic).toBeChecked({
    checked: expectedBlogPublic,
  });

  await expect(defaultPingStatus).toBeChecked({
    checked: expectedDefaultPingStatus,
  });

  console.log('general options are working');
});


test('maintenance mode', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');
  await openSiteTab(page, 'maintenance');

  // Wait for the status span to appear and get its text
  await page.waitForSelector('#current_maintenance_mode_status span');
  const statusText = await page.locator('#current_maintenance_mode_status span').innerText();
  const wasEnabled = statusText.trim().toLowerCase() === 'enabled';

  // --- Round 1: toggle to the opposite state and verify ---
  await expect(page.locator('#runMaintenance_action')).toHaveAttribute('data-action', wasEnabled ? 'disable' : 'enable');
  await page.locator('#runMaintenance_action').click();

  if (wasEnabled) {
    await expect(page.getByText('Maintenance mode is now disabled.')).toBeVisible();
  } else {
    await expect(page.getByText('Maintenance mode is now enabled.')).toBeVisible();
  }

  await page.waitForTimeout(5000);

  const randomUri = `https://wordpress.tests.openpanel.org?${Math.random().toString(36).slice(2)}`;
  await gotoSite(page, randomUri);

  if (wasEnabled) {
    await expect(page.locator('body')).toContainText('Hello world!');
  } else {
    await expect(page.locator('body')).toContainText('Briefly unavailable for scheduled maintenance.');
  }

  // --- Round 2: toggle back to original state and verify ---
  await page.goto('/website?domain=wordpress.tests.openpanel.org');
  await openSiteTab(page, 'maintenance');
  // the button only gets its enable/disable action once the status has loaded
  await expect(page.locator('#runMaintenance_action')).toHaveAttribute('data-action', wasEnabled ? 'enable' : 'disable');
  await page.locator('#runMaintenance_action').click();

  if (wasEnabled) {
    await expect(page.getByText('Maintenance mode is now enabled.')).toBeVisible();
  } else {
    await expect(page.getByText('Maintenance mode is now disabled.')).toBeVisible();
  }

  await page.waitForTimeout(5000);

  const randomUri2 = `https://wordpress.tests.openpanel.org?${Math.random().toString(36).slice(2)}`;
  await gotoSite(page, randomUri2);

  if (wasEnabled) {
    await expect(page.locator('body')).toContainText('Briefly unavailable for scheduled maintenance.');
  } else {
    await expect(page.locator('body')).toContainText('Hello world!');
  }

  console.log('maintenance mode on/off is working');
});


test('cache flush', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  // the old Purge WP Cache button became Purge all on the Cache tab, it also clears Varnish and Redis
  await openSiteTab(page, 'caching');
  const purge = page.getByRole('button', { name: /Purge all/ });
  await expect(purge).toBeEnabled({ timeout: 30000 });
  await purge.click();
  await expect(page.getByText(/All caches purged for wordpress\.tests\.openpanel\.org/)).toBeVisible({ timeout: 30000 });

  console.log('flush wp cache is working');
});


test('live visitors count', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  // 1. Get initial value
  const initialText = await page.locator('#visitors_data').innerText();
  const initialValue = parseInt(initialText, 10);

  // 2. Trigger a real request, another spec may reload caddy right then and close the kept connection
  await page.request.get('https://wordpress.tests.openpanel.org', { maxRetries: 2 });

  // 3. Reload page
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  // 4. Wait up to 60s for value to change
  await page.waitForFunction(
    (selector, oldValue) => {
      const el = document.querySelector(selector);
      if (!el) return false;

      const current = parseInt(el.textContent || '0', 10);
      return current !== oldValue;
    },
    '#visitors_data',
    initialValue,
    { timeout: 60_000 }
  );

  console.log('live visitor counter is working');
});


test('waf on/off', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  await page.locator('#waf_toggle_btn').click();
  const message = await page.getByText(/Firewall for wordpress\.tests\.openpanel\.org is now (On|Off)/).innerText();
  const isOn = message.includes('On');

  // a clean request passes either way, only an attack-looking one shows the firewall is on
  const attackUrl = `https://wordpress.tests.openpanel.org/?q=<script>alert(1)</script>`;
  const status = async () => (await page.request.get(attackUrl, { failOnStatusCode: false, maxRetries: 2 })).status();
  if (isOn) {
    await expect.poll(status, { timeout: 30_000 }).toBeGreaterThanOrEqual(403);
  } else {
    await expect.poll(status, { timeout: 30_000 }).toBe(200);
  }
  console.log('wp manager firewall on/off is working as expected!');
});


test('bulk actions', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  // the bulk bar is only in the table view, cards are the default
  await page.goto('/wordpress?view=table');
  await bulkSelectAllAndClear(page);

  await bulkSelect(page, [domain], '#sites-table tbody tr');
  await bulkRun(page, 'backup');

  await bulkSelect(page, [domain], '#sites-table tbody tr');
  await bulkRun(page, 'update');

  // /sites has its own bulk bar for every app type
  await page.goto('/sites');
  await page.getByRole('checkbox', { name: `Select ${domain}` }).check();
  await page.getByRole('button', { name: 'Backup', exact: true }).click();
  await bulkReply(page, 'backup', () => page.getByRole('button', { name: 'Confirm', exact: true }).click());
});


test('wp remove', async ({ page }) => {
  await page.goto('/website?domain=wordpress.tests.openpanel.org');

  await openSiteTab(page, 'remove');

  // Match despite the icon glyph being part of the accessible name
  const uninstallButton = page.getByRole('button', {
    name: /Uninstall WordPress/,
  });

  await expect(uninstallButton).toBeVisible();
  await uninstallButton.click();

  const confirmButton = page.getByRole('button', {
    name: /Confirm Uninstall/,
  });

  await expect(confirmButton).toBeVisible();
  await confirmButton.click();

  await expect(
    page.getByText('WordPress uninstalled successfully!', { exact: true })
  ).toBeVisible({ timeout: 30_000 });

  await page.goto('/sites');

  await expect(
    page.locator('tr[id="site-row-wordpress.tests.openpanel.org"]')
  ).toHaveCount(0);

  console.log('website uninstall is working');
});

  // 6. install again and test detach
  // TODO: remove files


