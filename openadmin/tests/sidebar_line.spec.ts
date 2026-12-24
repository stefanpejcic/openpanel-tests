import { test, expect } from '@playwright/test';

const PAGES = ['/dashboard', '/users', '/domains', '/databases', '/databases/postgresql', '/emails/settings', '/backups/user', '/services', '/services/podman', '/services/ftp',
  '/security/center', '/security/waf', '/security/waf/logs', '/security/bot-control', '/security/crowdsec', '/server/cluster', '/server/ssh', '/server/resource-usage/history', '/settings/open-panel', '/settings/modules'];

// the line under Notifications continues into the line under the page title or its tabs
for (const open of ['true', 'false']) {
  test(`sidebar line meets the header line, sidebar ${open === 'true' ? 'open' : 'collapsed'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(o => sessionStorage.setItem('sidebarOpen', o), open);
    for (const url of PAGES) {
      await page.goto(url);
      const [side, header] = await page.evaluate(() => {
        const line = document.querySelector('#tour-main-menu')!.previousElementSibling!.querySelector('.bg-gray-200')!;
        const title = document.querySelector('main .op-page-header')!;
        // pages with their own tabs have the line under them
        const end = getComputedStyle(title).borderBottomWidth !== '0px' ? title : document.querySelector('main nav[data-orientation=horizontal] ul, main nav[data-orientation=horizontal]')!;
        return [line.getBoundingClientRect().top, end.getBoundingClientRect().bottom - 1];
      });
      expect.soft(Math.abs(side - header), `${url}: sidebar ${side}, header ${header}`).toBeLessThan(1);
    }
  });
}
