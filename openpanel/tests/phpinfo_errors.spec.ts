import { test, expect } from '@playwright/test';

test('phpinfo is a page of the panel with search', async ({ page }) => {
  test.setTimeout(90_000);
  // the search of the panel knows it, without a version it asks for one
  const found = await (await page.request.get('/json/search/features')).json();
  expect(found.map((f: { link: string }) => f.link)).toContain('/php/info');
  await page.goto('/php/info');
  const version = await page.locator('#php_version option[value^="8."]').first().getAttribute('value');
  await page.locator('#php_version').selectOption(version!);
  await page.locator('#submit_version').click();
  await expect(page).toHaveURL(new RegExp(`/php/php${version}/info`));
  await expect(page.locator('h1')).toContainText(version);
  await expect(page.locator('#sidebar')).toBeAttached();
  await page.locator('#info-search').fill('memory_limit');
  await expect(page.locator('#phpinfo th', { hasText: /^memory_limit$/ })).toBeVisible();
  await expect(page.locator('#phpinfo [data-info="session"]')).toBeHidden();
  await page.locator('#info-search').fill('nothing-has-this-name');
  await expect(page.locator('#info-none')).toBeVisible();
});

test('an unknown address shows the not found page inside the panel', async ({ page }) => {
  const res = await page.goto('/this-page-does-not-exist');
  expect(res!.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  await expect(page.locator('#sidebar')).toBeAttached();
  await expect(page.locator('main a[href="/dashboard"]')).toBeVisible();
  // scripts still get plain text
  const plain = await page.request.get('/this-page-does-not-exist');
  expect(plain.status()).toBe(404);
  expect(await plain.text()).not.toContain('<html');
});

test('visitors without a login see no error page, only the login', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  for (const path of ['/this-page-does-not-exist', '/files/nothing', '/static-page', '/.env', '/plugins/nothing', '/login/nothing', '/php/php8.5/info']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
    await expect(page.locator('#sidebar'), path).toHaveCount(0);
    const res = await context.request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(302);
  }
  await context.close();
});
