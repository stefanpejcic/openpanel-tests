import { test, expect } from '@playwright/test';

const PAGES = ['/settings/open-panel', '/settings/custom-code', '/settings/defaults', '/settings/general', '/settings/notifications', '/settings/updates', '/settings/php', '/settings/defaults/files',
  '/security/bot-control', '/security/waf', '/security/waf/logs', '/domains/vhost-templates', '/domains/file-templates', '/domains/zone-templates', '/emails/settings',
  '/server/resource-usage', '/server/resource-usage/history', '/server/swap', '/server/ssh', '/plans/new'];

test('long pages have a menu of their sections', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const url of PAGES) {
    await page.goto(url);
    const links = page.getByRole('navigation', { name: 'Sections on this page' }).getByRole('link');
    const titles = await page.locator('main :is(h2[id], [data-section]):visible').evaluateAll(all => all.map(h => {
      const title = h.cloneNode(true) as HTMLElement;
      title.querySelectorAll('button, [class*=rounded], [role=tooltip]').forEach(e => e.remove());
      return (h as HTMLElement).dataset.section || title.textContent!.trim();
    }));
    await expect(links, url).toHaveText(titles);
    expect(titles.length, url).toBeGreaterThan(1);
    for (const name of await links.allInnerTexts()) expect(name.trim(), `${url}: every section has a name`).toMatch(/\w{2,}/);
    if (url === '/settings/notifications') await expect(links.nth(1)).toHaveText('Webhooks');
    expect(await links.locator('path[d^="M12 15a3 3"]').count(), `${url}: every section has its icon`).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${url}: nothing is cut off`).toBeLessThanOrEqual(0);
    await expect(links.locator('svg'), url).toHaveCount(titles.length);
    await links.last().click();
    await expect(links.last(), url).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('main :is(h2[id], [data-section]):visible').last(), url).toBeInViewport();
    const top = await page.locator('main :is(h2[id], [data-section]):visible').last().evaluate(e => e.getBoundingClientRect().top);
    expect(top, `${url}: the title is not under the top bar`).toBeGreaterThan(64);
    await expect(links.first(), `${url}: the menu stays in view`).toBeInViewport();
  }
});

test('the menu follows scrolling and is hidden on small screens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings/open-panel');
  const nav = page.getByRole('navigation', { name: 'Sections on this page' });
  await expect(nav.locator('[aria-current]')).toHaveText('Branding');
  await page.mouse.move(900, 500);
  await page.locator('#databases').evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 50));
  await expect(nav.locator('[aria-current]')).toHaveText('Databases');
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(nav).toBeHidden();
});

test('buttons on the Modules page are the same height', async ({ page }) => {
  await page.goto('/settings/modules');
  const height = (name: RegExp) => page.locator('main').getByRole('button', { name }).first().evaluate(e => Math.round(e.getBoundingClientRect().height));
  expect(await height(/^Add plugin/)).toBe(await height(/^Save changes/));
});

test('all menus inside pages have the same width and items', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/users');
  const user = (await page.locator('main a[href^="/users/"]').first().getAttribute('href'))!.split('#')[0];
  const look = async (url: string) => {
    await page.goto(url);
    const nav = page.locator('main .side-nav:visible');
    await expect(nav, url).toHaveCount(1);
    expect(await nav.locator('.side-link:visible').evaluateAll(all => all.filter(e => (e as HTMLElement).innerText.trim().length < 2).length), `${url}: every item has a name`).toBe(0);
    expect(await nav.locator('.truncate').evaluateAll(all => all.filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent)), `${url}: no name is cut off`).toEqual([]);
    return nav.evaluate(e => { const a = e.querySelector('.side-link:not([hidden])')!, r = a.getBoundingClientRect(), c = getComputedStyle(a); return [Math.round(e.getBoundingClientRect().width), Math.round(r.left), Math.round(r.width), Math.round(r.height), c.fontSize, c.borderRadius].join(' '); });
  };
  const first = await look('/settings/open-panel');
  for (const url of ['/settings/modules', '/features/default', '/security/center', '/security/bot-control', '/security/waf/logs', user]) expect(await look(url), url).toBe(first);
});

// nothing is saved here, only the switches are flipped
test('bulk buttons change only the rows that are shown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const url of ['/settings/modules', '/features/default']) {
    await page.goto(url);
    const states = () => page.evaluate(() => [...document.querySelectorAll('[data-row]:not([data-locked])')].map(r => [(r as HTMLElement).closest('section')!.dataset.area, (window as any).Alpine.$data(r).enabled]));
    const before = await states();
    await expect(page.locator('section#area-account header p'), `${url}: the count matches the switches`).toContainText(`${before.filter(([area, on]) => area === 'account' && on).length} of`);
    const nav = page.locator('main .side-nav');
    await nav.locator('.side-link', { hasText: 'Databases' }).click();
    await expect(page.locator('section[data-area]:visible')).toHaveCount(1);
    await page.getByRole('button', { name: /^Disable \d+ shown$/ }).click();
    const after = await states();
    expect(after.filter(([area]) => area === 'db').some(([, on]) => on), url).toBe(false);
    expect(after.filter(([area]) => area !== 'db'), url).toEqual(before.filter(([area]) => area !== 'db'));
  }
});

test('user page shows its menu once, as tabs only on small screens', async ({ page }) => {
  await page.goto('/users');
  const user = (await page.locator('main a[href^="/users/"]').first().getAttribute('href'))!;
  const menu = page.getByRole('navigation', { name: 'core navigation links' }), tabs = page.getByRole('navigation', { name: 'User sections' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(user);
  await expect(menu).toBeVisible();
  await expect(tabs).toBeHidden();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(menu).toBeHidden();
  await expect(tabs).toBeVisible();
});

// what stays on top covered the title, on narrow screens on every page
for (const width of [1500, 1100, 390]) {
  test(`a link to a section shows its title below the bars at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const url of ['/server/resource-usage#disk', '/server/resource-usage#disk-io', '/settings/notifications#thresholds', '/domains/vhost-templates#nginx', '/security/bot-control#traffic']) {
      await page.goto('about:blank');
      await page.goto(url);
      const gap = () => page.evaluate(() => {
        const bars = [...document.querySelectorAll('#header, [data-page-bar]')].filter(e => getComputedStyle(e).position === 'sticky');
        return Math.round(document.getElementById(location.hash.slice(1))!.getBoundingClientRect().top - Math.max(...bars.map(b => b.getBoundingClientRect().bottom)));
      });
      await page.waitForTimeout(1500);
      expect(Math.abs(await gap() - 24), `${url} is ${await gap()}px below the bars`).toBeLessThanOrEqual(6);
    }
  });
}

test('a table head stops below the usage tiles', async ({ page }) => {
  // the table has to fit, a wider one scrolls sideways and its head stays with it
  await page.setViewportSize({ width: 1920, height: 500 });
  await page.goto('/server/resource-usage');
  const head = page.locator('#io-table-wrapper thead');
  await expect(head).toHaveClass(/op-head/);
  await head.evaluate(h => { const r = h.closest('table')!.getBoundingClientRect(); scrollTo(0, scrollY + r.top - 120); });
  await page.waitForTimeout(300);
  const [top, bar] = await page.evaluate(() => [document.querySelector('#io-table-wrapper thead')!.getBoundingClientRect().top, document.querySelector('[data-page-bar]')!.getBoundingClientRect().bottom]);
  const rows = await page.locator('#io-table-wrapper tbody').evaluate(b => b.getBoundingClientRect().bottom);
  if (rows > bar + 40) expect(top).toBeGreaterThanOrEqual(bar - 3);
  const over = await page.evaluate(() => { const b = document.querySelector('[data-page-bar]')!, r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 4)); });
  expect(over, 'the table covers the tiles').toBe(true);
});

