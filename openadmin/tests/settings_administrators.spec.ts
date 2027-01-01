import { test, expect } from '@playwright/test';

test('administrators page loads with table', async ({ page }) => {
  await page.goto('/administrators');
  await expect(page).toHaveURL(/administrators/);
  await expect(page.locator('#exiting_users')).toBeVisible();

  console.log('administrators page loaded');
});

test('search filters the administrators table', async ({ page }) => {
  await page.goto('/administrators');

  const rows = page.locator('#exiting_users tbody tr:not([data-cluster-node])');
  const count = await rows.count();
  test.skip(count === 0, 'No administrators to search');

  const firstUsername = (await rows.first().locator('td').first().innerText()).trim();
  await page.locator('input[x-model="searchQuery"]').fill(firstUsername);
  await page.waitForTimeout(150);

  const matchedRow = rows.filter({ hasText: firstUsername });
  await expect(matchedRow.first()).toBeVisible();
  console.log(`search filtered administrators table to "${firstUsername}"`);
});

test('create, inspect, and delete a new administrator (Enterprise only)', async ({ page }) => {
  await page.goto('/administrators');

  const createBtn = page.locator('#tour-create-admin-btn');
  const isEnterprise = await createBtn.isVisible().catch(() => false);
  test.skip(!isEnterprise, 'Create administrator is an Enterprise-only feature, not available on this license');

  // runs that stopped halfway left their tstadmin accounts, they push the new row off screen
  const csrf = await page.locator('#account-menu input[name="csrf_token"]').inputValue();
  const leftovers = await page.locator('button.account-menu-btn[data-user^="tstadmin"]').evaluateAll(b => b.map(x => (x as HTMLElement).dataset.user!));
  for (const user of leftovers) {
    await page.request.post('/administrators', { form: { csrf_token: csrf, action: 'delete', username: user }, headers: { Referer: page.url() }, maxRedirects: 0 });
  }
  if (leftovers.length) await page.reload();

  await createBtn.click();

  const testUsername = `tstadmin${Date.now() % 100000}`;
  await page.locator('#username').fill(testUsername);
  await page.locator('#password').fill('TestPassword123');
  await page.getByRole('button', { name: 'Create' }).click();

  // the create button is shown regardless of license tier, but the server
  // still hard-enforces a single-administrator limit on non-Enterprise
  // licenses -- treat that as an expected, environment-specific outcome.
  const licenseLimitError = page.getByText(/only one administrator account/i);
  // one menu button per row carries the username, that's the exact match
  const row = page.locator('#exiting_users tbody tr:not([data-cluster-node])').filter({ has: page.locator(`button.account-menu-btn[data-user="${testUsername}"]`) });

  await expect(row.or(licenseLimitError).first()).toBeVisible({ timeout: 15_000 });

  test.skip(
    await licenseLimitError.isVisible().catch(() => false),
    'License only supports a single Administrator account'
  );

  await expect(row).toBeVisible();
  await expect(row.getByText('Active')).toBeVisible();
  await expect(row.getByText('Admin', { exact: true })).toBeVisible();

  // delete the test administrator we just created
  // the new row is last, right under the "created" toast, center it so the click doesn't scroll and close the menu
  await row.locator('button.account-menu-btn').evaluate(el => el.scrollIntoView({ block: 'center' }));
  const dropdown = page.locator('#account-menu');
  await expect(async () => {
    if (await dropdown.isHidden()) await row.locator('button.account-menu-btn').click();
    await expect(dropdown).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(dropdown.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();

  // posts what the Delete item would, a click can scroll and the menu closes on any scroll
  await Promise.all([
    page.waitForURL(/\/administrators/),
    dropdown.locator('form').evaluate((f, user) => {
      const form = f as HTMLFormElement;
      (form.elements.namedItem('action') as HTMLInputElement).value = 'delete';
      (form.elements.namedItem('username') as HTMLInputElement).value = user;
      form.submit();
    }, testUsername),
  ]);

  await expect(page.locator(`button.account-menu-btn[data-user="${testUsername}"]`)).toHaveCount(0, { timeout: 30_000 });
  console.log(`created and deleted test administrator "${testUsername}"`);
});

test('rename and change-password links navigate to dedicated pages', async ({ page }) => {
  await page.goto('/administrators');

  // Target a row that has an edit action button
  const menuBtn = page.locator('#exiting_users tbody tr:not([data-cluster-node]) button.account-menu-btn').first();
  test.skip(await menuBtn.count() === 0, 'No editable administrators available');

  const username = (await menuBtn.getAttribute('data-user'))!;
  // scroll first, account_menu.js closes the menu on any scroll and Playwright scrolls smoothly while clicking
  await menuBtn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await menuBtn.click();

  const dropdown = page.locator('#account-menu');
  await expect(dropdown.getByRole('menuitem', { name: 'Rename' })).toHaveAttribute('href', `/administrators/rename/${username}`);
  await expect(dropdown.getByRole('menuitem', { name: 'Change Password' })).toHaveAttribute('href', `/administrators/password/${username}`);

  console.log(`verified rename/password links for "${username}"`);
});

test('activity log of an administrator loads and searches', async ({ page }) => {
  // our own login is always in it
  const me = process.env.PANEL_USERNAME!;
  await page.goto(`/administrators/activity/${me}`);
  await expect(page.getByRole('heading', { name: `Activity Log: ${me}` })).toBeVisible();
  const search = page.getByPlaceholder('Search by action, IP or date…');
  await expect(search).toBeVisible();
  await search.fill('no-such-action-xyz');
  await search.press('Enter');
  await expect(page).toHaveURL(/q=no-such-action-xyz/);
});
