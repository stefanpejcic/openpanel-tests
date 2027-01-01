import { test, expect, type Page } from '@playwright/test';

// what only the Graphite theme has, it's the default one on new servers
test.beforeEach(async ({ page }) => {
  await page.goto('/dashboard');
  test.skip(!(await page.locator('link[href*="graphite.css"]').count()), 'the server shows another theme');
});

async function pickDomain(page: Page) {
  const domain = page.locator('#domain_id');
  const values = await domain.locator('option[value]:not([value=""])').evaluateAll(o => o.map(x => [(x as HTMLOptionElement).value, x.textContent!.trim()]));
  test.skip(!values.length, 'the account has no domains');
  await domain.selectOption(values[0][0]);
  return values[0][1];
}

test('the card next to an install form follows what is typed', async ({ page }) => {
  await page.goto('/wordpress/install');
  const card = page.locator('.gi-side');
  await expect(card.getByRole('button', { name: 'Start installation' })).toBeVisible();
  await expect(card.getByRole('heading')).toHaveText('Select a domain');

  const name = await pickDomain(page);
  await page.locator('#subdirectory').fill('shop');
  await page.locator('#website_name').fill('Example shop');
  await expect(card.locator('.gi-bar p')).toHaveText(`${name}/shop`);
  await expect(card.locator('.gi-page b')).toHaveText('Example shop');
  await expect(card.getByRole('heading')).toHaveText(`${name}/shop`);
  await expect(card.locator('dl > div').filter({ hasText: 'WordPress version' })).toBeVisible();
  await expect(card.locator('dl > div').filter({ hasText: 'Folder' })).toContainText('/shop');
  // the password never shows up in it
  expect(await card.innerText()).not.toContain(await page.locator('#admin_password').inputValue());

});

// answers the install request by itself, nothing is created
async function install(page: Page, path: string) {
  await page.route(`**${path}`, r => r.request().method() === 'POST'
    ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'Website creation completed' }) + '\n' }) : r.continue());
  await page.goto(path);
  await pickDomain(page);
  await page.locator('#installForm').evaluate((f: HTMLFormElement) => { f.noValidate = true; });
  await page.locator('#installButton').click();
}

test('a new website builder site is celebrated, with animations turned off it is not', async ({ page }) => {
  await install(page, '/website-builder/install');
  await expect(page.locator('#installSuccess')).toBeVisible();
  await expect(page.locator('.gi-confetti')).toHaveCount(1);
  await expect(page.locator('.gi-confetti')).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await install(page, '/website-builder/install');
  await expect(page.locator('#installSuccess')).toBeVisible();
  await expect(page.locator('.gi-confetti')).toHaveCount(0);
});

test('the header has its height from the start', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'dashboard_view', value: 'tools', url: baseURL! }]);
  const html = await (await page.request.get('/dashboard')).text();
  expect(html).toMatch(/class="op-hero[^"]*is-tools[^"]*"/);

  await page.addInitScript(() => {
    (window as any).shift = 0;
    new PerformanceObserver(l => l.getEntries().forEach((e: any) => { if (!e.hadRecentInput) (window as any).shift += e.value; })).observe({ type: 'layout-shift', buffered: true });
  });
  for (const path of ['/domains', '/mysql', '/website-builder/install']) {
    await page.goto(path);
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => (window as any).shift), path).toBeLessThan(0.1);
  }
});

test('the closed menu leaves no empty space under Favorites', async ({ page }) => {
  await page.locator('#sidebar_toggle_button').click();
  await expect(page.locator('html')).not.toHaveClass(/sidebar-open/);
  const list = page.locator('#favorites-list');
  test.skip(!(await list.count()), 'favorites are turned off');
  const spare = () => list.evaluate(x => {
    const group = x.closest('[data-sidebar="group"]')!, button = group.querySelector('button')!;
    return group.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
  });
  await expect.poll(spare).toBeLessThan(20);
});

test('the file editor fills the window', async ({ page }) => {
  await page.goto('/file-manager/edit-file/graphite-e2e.txt?new=true');
  const box = page.locator('#editor-container');
  await expect(box).toBeVisible();
  // nothing of the page frame lies over it
  const frame = await page.evaluate(() => ['::before', '::after'].map(p => getComputedStyle(document.body, p).content));
  expect(frame).toEqual(['none', 'none']);
});

test('forms use the whole width of the page', async ({ page }) => {
  for (const path of ['/mysql/new', '/domains/new', '/emails/new']) {
    await page.goto(path);
    const main = (await page.locator('#no_margin_for_iframe').boundingBox())!.width;
    const form = page.locator('main form').filter({ has: page.locator('button[type=submit]') }).filter({ visible: true }).first();
    expect((await form.boundingBox())!.width, path).toBeGreaterThan(main * 0.85);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  }
});

test('the question before something is deleted has its own title', async ({ page }) => {
  await page.evaluate(() => { (window as any).opConfirm('Delete example.com? Its files stay on the server.'); });
  const box = page.getByRole('alertdialog').or(page.locator('[aria-labelledby="op-confirm-title"]')).first();
  await expect(box).toBeVisible();
  await expect(box.getByRole('heading')).toHaveText('Delete example.com?');
  await expect(box).toContainText('Its files stay on the server.');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
});

test('login history puts the logins of one address together', async ({ page }) => {
  await page.goto('/account/login-history');
  await expect(page.getByRole('heading', { name: 'Login history' })).toBeVisible();
  const rows = page.locator('#login-log-table').locator('[data-ip], li, tr').filter({ visible: true });
  await expect(rows.first()).toBeVisible();
  const ips = (await page.locator('#login-log-table').innerText()).match(/\b\d+\.\d+\.\d+\.\d+\b/g) || [];
  expect(new Set(ips).size).toBe(ips.length);
});
