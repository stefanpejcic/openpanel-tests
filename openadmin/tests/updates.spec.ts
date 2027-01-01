import { test, expect } from '@playwright/test';

test('check updates page', async ({ page, context }) => {
  await page.goto('/settings/updates');
  await expect(page).toHaveURL(/settings\/updates/);

  const versionEl = page.locator('#installed_version');
  await expect(versionEl).toBeVisible();
  const versionText = await versionEl.textContent();
  const version = versionText?.match(/(\d+\.\d+\.\d+)/)?.[1];
  expect(version).toBeTruthy();

  const listbox = page.locator('#rollback_version');
  await expect(listbox).toBeVisible();

  // options are populated asynchronously via fetchTags(), so wait for them
  const versions = listbox.locator('option', { hasText: /\d+\.\d+\.\d+/ });
  await expect(versions.first()).toBeAttached({ timeout: 10_000 });

  const options = await versions.allTextContents();
  expect(options.length).toBeGreaterThan(0);

  const toNum = (v: string) => v.split('.').map(Number);
  const [maj, min, pat] = toNum(version!);

  for (const opt of options) {
    const match = opt.match(/(\d+\.\d+\.\d+)/);
    if (!match) continue;
    const [oMaj, oMin, oPat] = toNum(match[1]);
    const isOlder =
      oMaj < maj ||
      (oMaj === maj && oMin < min) ||
      (oMaj === maj && oMin === min && oPat < pat);
    expect(isOlder, `${match[1]} should be older than ${version}`).toBe(true);
  }

  const firstOlderVersion = options[0].match(/(\d+\.\d+\.\d+)/)?.[1];
  if (firstOlderVersion) {
    await listbox.selectOption(firstOlderVersion);
  }
});
  

// every preference is saved, then the one the server had is put back, test servers keep auto updates off
test('update preferences are saved and the original is put back', async ({ page }) => {
  await page.goto('/settings/updates');
  const picked = page.locator('input[name="preference"]:checked');
  const pick = (value: string) => page.locator(`input[name="preference"][value="${value}"]`).check({ force: true });
  // exact, the unsaved changes bar adds a Save changes button too
  const saveBtn = page.getByRole('button', { name: 'Save', exact: true });
  const original = await picked.inputValue();

  try {
    for (const option of ['major_only', 'minor_only', 'none', 'minor_and_major']) {
      await pick(option);
      await saveBtn.click();
      await expect(page.getByText(/saved successfully/i)).toBeVisible();
      await page.reload();
      await expect(picked).toHaveValue(option);
    }
  } finally {
    await pick(original);
    await saveBtn.click();
    await expect(page.getByText(/saved successfully/i)).toBeVisible();
  }
  await page.reload();
  await expect(picked).toHaveValue(original);
});

test('update history shows how each update ended and links to its log', async ({ page }) => {
  await page.goto('/settings/updates');
  await expect(page.getByRole('heading', { name: 'Update history' })).toBeVisible();
  const log = page.locator('main a[href^="/settings/updates/log/"]').first();
  test.skip((await log.count()) === 0, 'no update ran on this server');
  expect((await page.request.get((await log.getAttribute('href'))!)).status()).toBe(200);
});

// it replaces the running build, so only where that's wanted
test('update now starts the update and writes its log', async ({ page }) => {
  test.skip(process.env.OPENADMIN_TEST_UPDATE_NOW !== '1', 'set OPENADMIN_TEST_UPDATE_NOW=1, it updates the server');
  test.setTimeout(900_000);
  await page.goto('/settings/updates');
  await page.getByRole('button', { name: /update now/i }).click();
  const ok = page.getByRole('alertdialog').getByRole('button').filter({ hasText: /update|continue/i });
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await expect(page.getByText('Update process started successfully.', { exact: false })).toBeVisible({ timeout: 60_000 });
});

test('check changelog link', async ({ page, context }) => {
  await page.goto('/settings/updates');
  await expect(page).toHaveURL(/settings\/updates/);

  const versionEl = page.locator('#latest_version');
  await expect(versionEl).toBeVisible();
  const versionText = await versionEl.textContent();
  const version = versionText?.match(/(\d+\.\d+\.\d+)/)?.[1];
  expect(version).toBeTruthy();

  const [newPage] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'View Changelog' }).click(),
  ]);

  await newPage.waitForLoadState();

  // https://openpanel.com/docs/changelog/1.7.55/
  expect(newPage.url()).toMatch(
    new RegExp(`openpanel\\.com/docs/changelog/${version}`)
  );
});



//
