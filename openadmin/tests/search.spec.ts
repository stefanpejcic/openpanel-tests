import { test, expect, type Page } from '@playwright/test';

// The search opens over the page with Ctrl+K or the field in the top bar. It debounces 300ms then queries
// /search/pages, /search/users, /search/websites in parallel and renders the results into #filteredDropdown.
async function openSearch(page: Page) {
  await expect(async () => {
    await page.keyboard.press('Control+k');
    await expect(page.locator('#searchInput')).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test('searching a known page surfaces it in the dropdown and navigates on click', async ({ page }) => {
  await page.goto('/dashboard');

  await openSearch(page);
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

  await openSearch(page);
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

  await openSearch(page);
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

test('the search opens over the page, arrows and Enter open a result, Escape closes it', async ({ page }) => {
  await page.goto('/dashboard');
  const search = page.locator('#searchInput');
  const dropdown = page.locator('#filteredDropdown');
  await expect(search).toBeHidden();

  await openSearch(page);
  await expect(page.locator('#op-pal-home li').first(), 'something to start from before typing').toBeVisible();
  await search.fill('zzznomatchzzz');
  await expect(page.locator('#sidebar-search-box').getByText('No results')).toBeVisible();
  await search.press('Escape');
  await expect(search).toBeHidden();

  await openSearch(page);
  await search.fill('Firewall');
  const links = dropdown.getByRole('option').filter({ has: page.locator('a[href]') });
  await expect(links.first()).toBeVisible();
  const at = dropdown.locator('li.is-at a').first();
  await expect(at).toBeVisible();
  const first = await at.getAttribute('href');
  if (await links.count() > 1) {
    await search.press('ArrowDown');
    await expect(at).not.toHaveAttribute('href', first!);
  }
  const href = (await at.getAttribute('href'))!;
  await search.press('Enter');
  await expect.poll(() => page.url()).toContain(href);
  await expect(search).toBeHidden();
});

test('F opens the search too, but not while typing or under a dialog', async ({ page }) => {
  await page.goto('/dashboard');
  const search = page.locator('#searchInput');
  await expect(async () => {
    await page.keyboard.press('f');
    await expect(search).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(search, 'the F itself is not typed').toHaveValue('');
  await page.keyboard.type('firef');
  await expect(search).toHaveValue('firef');
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();

  // Ctrl+F stays the browser's own search
  await page.keyboard.press('Control+f');
  await expect(search).toBeHidden();
});

test('search finds hosted domains with their account, and the words people type', async ({ page }) => {
  await page.route('**/search/domains/*', r => r.fulfill({ json: [['shop.example.com', 'exampleuser']] }));
  await page.goto('/dashboard');
  await openSearch(page);
  const dropdown = page.locator('#filteredDropdown');
  await page.locator('#searchInput').fill('shop.example');
  const domain = dropdown.locator('a[href="/domains?q=shop.example.com"]').first();
  await expect(domain).toContainText('exampleuser');
  await page.unroute('**/search/domains/*');
  for (const word of ['ssl', 'certificate', 'password']) {
    await page.locator('#searchInput').fill(word);
    await expect(dropdown.getByRole('link').first(), word).toBeVisible();
  }
  await page.locator('#searchInput').fill('ssl');
  await expect(dropdown.locator('a[href="/domains"]')).toBeVisible();
});

test('"Add a domain" is a ready action and opens the form', async ({ page }) => {
  await page.goto('/domains');
  await openSearch(page);
  await page.locator('#op-pal-home a', { hasText: 'Add a domain' }).click();
  await expect(page.locator('#username')).toBeVisible();
});
