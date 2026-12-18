import { test, expect } from '@playwright/test';

// /account/api (swagger page) and /login_autologin, the admin's "log in as user" link, which only has to refuse bad tokens here
// since a valid token is made on the server by opencli

test('api docs page loads swagger with a ready token', async ({ page }) => {
  const res = await page.goto('/account/api');
  test.skip(res?.status() === 403, 'api feature is not on this plan');
  expect(res?.ok()).toBeTruthy();

  await expect(page.locator('#swagger-ui')).toBeAttached();
  await expect(page.locator('#download-spec-btn')).toHaveAttribute('href', '/static/openapi.yaml');
  // swagger renders the endpoint groups from the spec
  await expect(page.locator('#swagger-ui .opblock').first()).toBeVisible({ timeout: 30_000 });
  // the page pre-authorizes, so swagger shows the lock as closed
  await expect(page.locator('#swagger-ui .authorization__btn.locked, #swagger-ui button.authorize.locked').first()).toBeVisible();

  const spec = await page.request.get('/static/openapi.yaml');
  expect(spec.ok()).toBeTruthy();
  expect(await spec.text()).toMatch(/openapi:\s*3/);
});

test('api docs page needs a login', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto(`${process.env.BASE_URL}/account/api`);
  await expect(page).toHaveURL(/\/login/);
  await ctx.close();
});

test.describe('autologin refuses bad requests', () => {
  const user = process.env.PANEL_USERNAME!;
  const cases: [string, string, RegExp][] = [
    ['no username', '', /Invalid username/],
    ['username with a path in it', `username=${encodeURIComponent('../../etc/passwd')}&admin_token=x`, /Invalid username/],
    ['no token', `username=${encodeURIComponent(user)}`, /Invalid or expired token|Error reading token/],
    ['wrong token', `username=${encodeURIComponent(user)}&admin_token=not-the-right-token-123`, /Invalid or expired token|Error reading token/],
    ['user that does not exist', 'username=nosuchuser12345&admin_token=x', /Error reading token|User does not exist|Invalid or expired token/],
  ];

  for (const [name, query, msg] of cases) {
    test(name, async ({ browser }) => {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
      const page = await ctx.newPage();
      const base = process.env.BASE_URL;
      await page.goto(`${base}/login_autologin?${query}&next=/account`);
      await expect(page.locator('body')).toContainText(msg);
      // still logged out
      await page.goto(`${base}/dashboard`);
      await expect(page).toHaveURL(/\/login/);
      await ctx.close();
    });
  }

  test('next can not send the browser to another site', async ({ browser }) => {
    // even on a failed login the page must not redirect off the panel
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const base = process.env.BASE_URL!;
    await page.goto(`${base}/login_autologin?username=${encodeURIComponent(user)}&admin_token=bad&next=${encodeURIComponent('https://example.com/')}`);
    expect(new URL(page.url()).host).toBe(new URL(base).host);
    await ctx.close();
  });
});
