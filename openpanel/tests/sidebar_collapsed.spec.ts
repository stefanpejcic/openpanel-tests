import { test, expect } from '@playwright/test';

// what is painted before the scripts run has to look like the finished page
for (const style of ['modern', 'classic']) {
  test(`collapsed ${style} sidebar has its icons and no names while a page loads`, async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'menu_style', value: style, url: baseURL! }]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => sessionStorage.setItem('sidebarOpen', 'false'));
    const menu = page.locator('#sidebar [data-sidebar="content"]');
    const items = menu.locator('[data-sidebar="menu"] > li:not([data-nav-label])');
    const boxes = () => items.evaluateAll(all => all.map(e => { const r = e.getBoundingClientRect(); return [r.top, r.width, r.height].map(Math.round); }));
    await page.goto('/domains', { waitUntil: 'networkidle' });
    const grouped = await menu.locator('[data-nav-group]').count() > 0;
    test.skip(style === 'classic' && !grouped, 'this theme has one menu, without the menu style');
    expect(grouped, 'the right menu is shown').toBe(style === 'classic');
    const finished = await boxes();
    expect(finished.length).toBeGreaterThan(3);

    await page.route('**/*.js*', route => route.abort());
    await page.goto('/domains');
    expect(await boxes()).toEqual(finished);
    await expect(menu.locator('[data-nav-text]:visible')).toHaveCount(0);
    await expect(menu.locator('ul ul:visible')).toHaveCount(0);
  });
}
