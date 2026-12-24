import { test, expect } from '@playwright/test';

// what is painted before the scripts run has to look like the finished page
test('collapsed sidebar shows no names while a page loads', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => sessionStorage.setItem('sidebarOpen', 'false'));
  const menu = page.locator('#sidebar [data-sidebar="content"]');
  const items = menu.locator('[data-sidebar="menu"] > li:has(> a, > button):visible');
  const boxes = () => items.evaluateAll(all => all.map(e => { const r = e.getBoundingClientRect(); return [r.top, r.width, r.height].map(Math.round); }));
  await page.goto('/domains', { waitUntil: 'networkidle' });
  await page.mouse.move(900, 500);
  const finished = await boxes();
  expect(finished.length).toBeGreaterThan(3);

  await page.route('**/*.js*', route => route.abort());
  await page.route('**/domains', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/<script>\s*\(function\(\)\{\s*const side = document\.getElementById\('sidebar'\)[\s\S]*?<\/script>/, '');
    await route.fulfill({ response, body });
  });
  await page.goto('/domains');
  expect(await page.locator('#sidebar li[data-rail-group]').count(), 'the script that tags the menu is off').toBe(0);
  expect(await boxes()).toEqual(finished);
  for (const item of await items.all()) await expect(item.locator(':scope > a, :scope > button').first()).toHaveCSS('font-size', '0px');
  await expect(menu.locator('ul ul:visible')).toHaveCount(0);
});

test('collapsed sidebar keeps the search, it opens next to its icon', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => sessionStorage.setItem('sidebarOpen', 'false'));
  await page.goto('/dashboard', { waitUntil: 'networkidle' });
  const input = page.locator('#searchInput');
  await expect(input).toBeHidden();
  await page.locator('#rail-search').hover();
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  expect((await input.boundingBox())!.x).toBeGreaterThan(64);
  await input.pressSequentially('modules');
  await expect(page.locator('#sidebar-search-box [role="listbox"] a').first()).toBeVisible();
  await page.mouse.move(900, 600);
  await page.waitForTimeout(500);
  await expect(input, 'stays open while there is a search').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeHidden();
});
