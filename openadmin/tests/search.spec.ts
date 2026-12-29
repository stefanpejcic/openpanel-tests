import { test, expect } from '@playwright/test';

// The sidebar search box (#searchInput) debounces 300ms then queries
// /search/pages, /search/users, /search/websites in parallel and renders
// matching results into #filteredDropdown in place of the menu -- present on every page.

test('searching a known page surfaces it in the dropdown and navigates on click', async ({ page }) => {
  await page.goto('/dashboard');

  await page.locator('#searchInput').fill('Firewall');
  const dropdown = page.locator('#filteredDropdown');
  await expect(dropdown).toBeVisible({ timeout: 5000 });

  const result = dropdown.getByRole('link', { name: /Firewall/i }).first();
  await expect(result).toBeVisible();
  await result.click();

  await expect(page).toHaveURL(/security\/firewall/);
  console.log('search for "Firewall" surfaced a page result and navigated to it');
});

test('searching an existing username surfaces a user result', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard/);

  const search = page.locator('#searchInput');
  const dropdown = page.locator('#filteredDropdown');

  await expect(search).toBeVisible();

  await search.fill('testinguser');

  // Alpine uses a 300ms debounced input handler, so let Playwright
  // auto-wait for the rendered dropdown result.
  await expect(dropdown).toBeVisible();

  const userLink = dropdown.locator('a[href="/users/testinguser"]');
  const impersonationLink = dropdown.locator(
    'a[href="/login/token/testinguser"]'
  );

  await expect(userLink).toBeVisible();
  await expect(userLink).toContainText('testinguser');

  await expect(impersonationLink).toBeVisible();
  await expect(impersonationLink).toHaveAttribute(
    'title',
    'Login as testinguser into OpenPanel'
  );

  console.log(
    'search for "testinguser" surfaced a matching user result with an impersonation link'
  );
});

test('searching an existing website surfaces a website result', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard/);

  // Discover a real existing website from the search endpoint.
  const websites = await page.evaluate(async () => {
    const response = await fetch('/search/websites');
    return response.json();
  });

  const siteRows = Array.isArray(websites) ? websites : [];

  test.skip(
    siteRows.length === 0,
    'No websites present on this environment'
  );

  const siteName = String(siteRows[0][0]);

  const search = page.locator('#searchInput');
  const dropdown = page.locator('#filteredDropdown');

  await expect(search).toBeVisible();

  await search.fill(siteName);

  // Search results are populated asynchronously after the debounced input handler.
  await expect(dropdown).toBeVisible();

  const websiteLink = dropdown.locator(
    `a[href="/domains?q=${encodeURIComponent(siteName)}"]`
  );

  await expect(websiteLink).toBeVisible();
  await expect(websiteLink).toContainText(siteName);

  console.log(
    `search for "${siteName}" surfaced a matching website result`
  );
});

test('results take the place of the menu, clearing the search brings it back', async ({ page }) => {
  await page.goto('/dashboard');

  const search = page.locator('#searchInput');
  const dropdown = page.locator('#filteredDropdown');
  const menu = page.locator('#top-menu');

  await expect(search).toBeVisible();

  // Search for something specific.
  await search.fill('Firewall');

  await expect(dropdown).toBeVisible();
  await expect(
    dropdown.getByRole('link', { name: /Firewall/i }).first()
  ).toBeVisible();

  await expect(menu).toBeHidden();

  await search.fill('');
  await expect(dropdown).toBeHidden();
  await expect(menu).toBeVisible();

  await search.fill('zzznomatchzzz');
  await expect(page.locator('#sidebar-search-box').getByText('No results')).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(menu).toBeVisible();
});

test('F opens the search, but not while typing or under a dialog', async ({ page }) => {
  await page.goto('/dashboard');
  const search = page.locator('#searchInput');
  const isOpen = () => page.evaluate(() => document.documentElement.classList.contains('sidebar-open'));
  for (const wide of [true, false]) {
    // the full menu and the one with icons only
    if ((await isOpen()) !== wide) await page.evaluate(() => (window as any).toggleSidebar());
    await page.keyboard.press('f');
    await expect(search).toBeFocused();
    await expect(search).toBeVisible();
    await expect(search, 'the F itself is not typed').toHaveValue('');
    await page.keyboard.type('firef');
    await expect(search).toHaveValue('firef');
    await page.keyboard.press('Escape');
    await expect(search).not.toBeFocused();
    await expect(search).toHaveValue('');
  }

  // Ctrl+F stays the browser's own search
  await page.keyboard.press('Control+f');
  await expect(search).not.toBeFocused();

  await page.keyboard.press('Control+k');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toBeVisible();
  await page.keyboard.press('f');
  await expect(search).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
});
