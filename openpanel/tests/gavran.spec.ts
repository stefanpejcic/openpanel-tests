import { test, expect } from '@playwright/test';

// Gavran, the database client the panel embeds under /gavran/mysql and /gavran/postgresql, logged in with the account's own root login

for (const [engine, link, base] of [['MySQL', '/mysql/gavran', '/gavran/mysql'], ['PostgreSQL', '/postgresql/gavran', '/gavran/postgresql']] as const) {
  test.describe(engine, () => {
    test('sidebar link redirects into gavran', async ({ page }) => {
      const res = await page.request.get(link, { maxRedirects: 0, failOnStatusCode: false });
      test.skip(res.status() !== 302 || !(res.headers()['location'] ?? '').startsWith(base), 'gavran is not on this plan');
      expect(res.headers()['location']).toBe(`${base}/`);
    });

    test('gavran opens with the account login, or says it is not available', async ({ page }) => {
      const res = await page.goto(`${base}/`);
      test.skip(!page.url().includes(base), 'gavran is not on this plan');
      const status = res?.status() ?? 0;
      if (status === 503) {
        await expect(page.locator('body')).toContainText(`${engine} is not available in Gavran right now`);
        return;
      }
      expect(status, await page.content()).toBe(200);
      // the embedded login is the panel's, gavran never asks for a password
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(/access denied|authentication failed/i);
    });

    test('headers from the browser can not pick another login', async ({ page }) => {
      const res = await page.request.get(`${base}/`, {
        failOnStatusCode: false,
        headers: {
          'X-Gavran-Embed-User': 'someoneelse',
          'X-Gavran-Embed-Server': 'MySQL:someoneelse',
          'X-Gavran-Embed-Password': 'x',
          'X-Gavran-Embed-Secret': 'guess',
        },
      });
      test.skip(res.url().includes('/login') || res.url().includes('/dashboard'), 'gavran is not on this plan');
      const body = await res.text();
      expect(body).not.toContain('someoneelse');
    });

    test('needs a panel login', async ({ browser }) => {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
      const res = await ctx.request.get(`${process.env.BASE_URL}${base}/`, { maxRedirects: 0, failOnStatusCode: false });
      expect(res.status()).not.toBe(200);
      if (res.status() === 302) expect(res.headers()['location']).toMatch(/\/login/);
      await ctx.close();
    });
  });
}
