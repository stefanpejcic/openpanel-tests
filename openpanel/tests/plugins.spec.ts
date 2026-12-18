import { test, expect, type Page } from '@playwright/test';
import { panelFetch } from './lib/panel';

// user panel plugins (/plugins/<name>), whatever the server has installed shows up as links in the menu and dashboard

async function installedPlugins(page: Page): Promise<string[]> {
  await page.goto('/dashboard');
  const hrefs = await page.locator('a[href^="/plugins/"]').evaluateAll(as => as.map(a => a.getAttribute('href') || ''));
  return [...new Set(hrefs.map(h => h.split('/')[2]).filter(Boolean))];
}

test('a plugin that is not installed is a 404', async ({ page }) => {
  for (const p of ['/plugins/no-such-plugin-xyz', '/plugins/no-such-plugin-xyz/static/icon.svg', '/plugins/']) {
    const res = await page.request.get(p, { failOnStatusCode: false, maxRedirects: 0 });
    expect([404, 405], p).toContain(res.status());
  }
  const action = await panelFetch(page, 'POST', '/plugins/no-such-plugin-xyz/action/run', {}, { form: true });
  expect([404, 405]).toContain(action.status);
});

test('every installed plugin page opens', async ({ page }) => {
  const plugins = await installedPlugins(page);
  test.skip(!plugins.length, 'no plugins installed on this server');
  for (const name of plugins) {
    const res = await page.goto(`/plugins/${name}`);
    expect(res?.status(), name).toBe(200);
    await expect(page.locator('body')).not.toContainText(/internal error|template error/i);

    // the icon is served to any logged in user with the sandbox csp
    const icon = await page.request.get(`/plugins/${name}/icon.svg`, { failOnStatusCode: false });
    if (icon.status() === 200) {
      expect(icon.headers()['content-security-policy']).toContain('sandbox');
      expect(icon.headers()['x-content-type-options']).toBe('nosniff');
    }
  }
});

test('plugin static files can not leave the plugin folder', async ({ page }) => {
  const plugins = await installedPlugins(page);
  test.skip(!plugins.length, 'no plugins installed on this server');
  const name = plugins[0];
  for (const bad of ['../plugin.json', '..%2Fplugin.json', '..%2F..%2F..%2F..%2Fetc%2Fpasswd', '%2Fetc%2Fpasswd', '.', 'nope.css']) {
    const res = await page.request.get(`/plugins/${name}/static/${bad}`, { failOnStatusCode: false, maxRedirects: 0 });
    expect(res.status(), bad).not.toBe(200);
    expect(await res.text()).not.toContain('root:x:0:0');
  }
});

test('unknown plugin sub pages and actions are refused', async ({ page }) => {
  const plugins = await installedPlugins(page);
  test.skip(!plugins.length, 'no plugins installed on this server');
  const name = plugins[0];
  expect((await page.request.get(`/plugins/${name}/no-such-page-xyz`, { failOnStatusCode: false })).status()).toBe(404);
  const action = await panelFetch(page, 'POST', `/plugins/${name}/action/no-such-action-xyz`, {}, { form: true });
  expect(action.status).toBe(404);
  expect(action.json?.error).toBe('Unknown action.');
});
