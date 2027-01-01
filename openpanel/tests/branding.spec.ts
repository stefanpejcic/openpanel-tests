import { test, expect, type Page } from '@playwright/test';

// name, logo and favicon from OpenAdmin > Settings > Branding, in the panel and on its login page; without them the built-in ones are used

const favicon = (page: Page) => page.locator('link[rel~="icon"]').first().getAttribute('href');

async function image(page: Page, src: string) {
  const res = await page.request.get(src);
  expect(res.status(), src).toBe(200);
  expect(res.headers()['content-type'], src).toMatch(/^image\//);
  if (new URL(src, page.url()).pathname.startsWith('/brand/')) {
    // an svg opened on its own must not run scripts as the panel
    expect(res.headers()['content-security-policy'], src).toContain('sandbox');
    expect(res.headers()['x-content-type-options'], src).toBe('nosniff');
  }
}

test('the favicon of the panel and of the login page is the same and loads', async ({ page, browser }) => {
  await page.goto('/dashboard');
  const inside = (await favicon(page))!;
  await image(page, inside);
  const context = await browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const login = await context.newPage();
  await login.goto('/login');
  const outside = (await favicon(login))!;
  // the built-in login page may use another file of the panel, an own one has to be the same
  if (inside.includes('/brand/') || outside.includes('/brand/')) expect(outside).toBe(inside);
  await image(login, outside);
  await context.close();
});

test('the logo in the menu and on the login page is drawn', async ({ page, browser }) => {
  const check = async (p: Page, where: string) => {
    const logos = p.locator('img#logo_image, img.op-logo-light, img.op-logo-dark, .gr-mark img, img[src*="/brand/"]');
    for (const img of await logos.all()) {
      const src = await img.getAttribute('src');
      if (!src) continue;
      await image(p, src);
      if (!await img.isVisible()) continue;
      await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth > 0), { message: `${where}: ${src}` }).toBe(true);
      const box = (await img.boundingBox())!;
      expect(box.width, `${where}: an svg without a size still has one`).toBeGreaterThan(5);
      expect(box.height, where).toBeGreaterThan(5);
    }
  };
  await page.goto('/dashboard');
  await check(page, 'panel');
  const context = await browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const login = await context.newPage();
  await login.goto('/login');
  await check(login, 'login');
  await context.close();
});

test('only images come from /brand/', async ({ page }) => {
  for (const name of ['..%2fconf%2fopenpanel.config', '..%2f..%2f..%2fpasswd', 'openpanel.config', '.env', 'logo.php', '%2e%2e']) {
    const res = await page.request.get(`/brand/${name}`, { maxRedirects: 0 });
    expect(res.status(), name).toBeGreaterThanOrEqual(300);
  }
});
