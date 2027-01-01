import { test, expect } from '@playwright/test';

const PAGES = ['/dashboard', '/users', '/domains', '/databases', '/databases/postgresql', '/emails/settings', '/backups/user', '/services', '/services/podman', '/services/ftp',
  '/security/center', '/security/waf', '/security/waf/logs', '/security/bot-control', '/security/crowdsec', '/server/cluster', '/server/ssh', '/server/resource-usage/history', '/settings/open-panel', '/settings/modules'];

// the menu and the title of the page start at the same place on every page
for (const open of ['true', 'false']) {
  test(`the menu and the page title don't move between pages, sidebar ${open === 'true' ? 'open' : 'collapsed'}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(o => sessionStorage.setItem('sidebarOpen', o), open);
    let first = '';
    for (const url of PAGES) {
      await page.goto(url);
      const at = await page.evaluate(() => ['#header', 'main .op-page-header'].map(s => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return [s, Math.round(r.left), Math.round(r.top)].join(' ');
      }).join(', '));
      first ||= at;
      expect.soft(at, url).toBe(first);
    }
  });
}
