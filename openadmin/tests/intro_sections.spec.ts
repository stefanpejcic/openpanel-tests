import { test, expect } from '@playwright/test';

// what a page is for, shown while its feature isn't in use. Nothing is saved or installed here, every POST is caught
const pages = ['/domains/dns-cluster', '/server/cluster', '/server/migrate', '/security/bot-control', '/resellers', '/security/crowdsec', '/security/imunify/',
  '/emails/accounts', '/emails/rspamd', '/services/ftp', '/security/waf', '/security/firewall'];

for (const url of pages) {
  test(`section on ${url} fits, plays once and closes for good`, async ({ page }) => {
    const posts: string[] = [];
    await page.route('**/*', r => {
      if (r.request().method() !== 'POST') return r.continue();
      posts.push(new URL(r.request().url()).pathname + ' ' + (r.request().postData() || ''));
      return r.fulfill({ status: 204 });
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url);
    const box = page.locator('[data-intro]');
    test.skip(await box.count() === 0, 'in use on this server or already closed by this admin');

    expect((await box.boundingBox())!.height).toBe(320);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 'page scrolls').toBeLessThanOrEqual(0);
    expect(await box.evaluate(b => b.getAnimations({ subtree: true }).every(a => a.effect!.getTiming().iterations === 1)), 'an animation loops').toBe(true);
    const line = await page.locator('main .op-page-header').first().evaluate(e => getComputedStyle(e).borderBottomWidth);
    expect(line, 'no line under the page header').toBe('1px');
    await expect(page.locator('[data-intro-off]:visible')).toHaveCount(0);
    for (const link of await box.locator('a[target=_blank]').all()) expect(await link.getAttribute('href')).toContain('openpanel.com/docs/');

    // the buttons point at something real on the page
    for (const b of await box.locator('button:not([data-x])').all()) {
      const target = (await b.getAttribute('data-click')) || (await b.getAttribute('data-focus'));
      await expect(page.locator(target!), target!).toHaveCount(1);
    }

    await box.hover();
    await box.locator('[data-x]').click();
    await expect(box).toBeHidden();
    await expect.poll(() => posts.filter(p => p.startsWith('/ui/pref')).length).toBe(1);
    expect(posts[0]).toMatch(/"key":"intro_[a-z-]+","value":"1"/);
    if (await page.locator('[data-intro-off]').count()) await expect(page.locator('[data-intro-off]:visible').first()).toBeVisible();
  });
}

test('a page that does not exist leads back to the dashboard', async ({ page }) => {
  const res = await page.goto('/domans');
  expect(res!.status()).toBe(404);
  await expect(page.locator('#error-code')).toHaveText('404');
  await expect(page.getByText('Page not found', { exact: true }).last()).toBeVisible();
  expect(await page.content()).not.toMatch(/http\.(cat|dog)|httpgoats|agiliq/);
  await page.locator('#error-page').getByRole('link', { name: 'Open dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});
