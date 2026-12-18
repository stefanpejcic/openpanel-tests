import { test, expect } from '@playwright/test';
import { panelFetch } from './lib/panel';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// Flarum through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'flarum.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'flarum',
  name: 'Flarum',
  domain: DOMAIN,
  features: ['cache', 'logs', 'backups', 'clone'],
  responds: /Flarum|forum/i,
  extra: () => {
    // the scheduler switch on the site page is a cron job running php flarum schedule:run
    test('flarum: scheduler on and off', async ({ page }) => {
      const site = `domain=${DOMAIN}&docroot=${encodeURIComponent(`/var/www/html/${DOMAIN}`)}`;
      await page.goto(`/website?domain=${DOMAIN}`);
      const start = await panelFetch(page, 'GET', `/flarum/scheduler?${site}`);
      expect(start.status, start.text).toBe(200);
      try {
        const on = await panelFetch(page, 'POST', `/flarum/scheduler?${site}&state=on`);
        expect(on.json?.enabled, on.text).toBe(true);
        expect((await panelFetch(page, 'GET', `/flarum/scheduler?${site}`)).json.enabled).toBe(true);
        await page.goto('/cronjobs');
        await expect(page.locator('body')).toContainText(/schedule:run/);
      } finally {
        const off = await panelFetch(page, 'POST', `/flarum/scheduler?${site}&state=off`);
        expect(off.json?.enabled, off.text).toBe(false);
      }
      const other = await panelFetch(page, 'GET', '/flarum/scheduler?domain=definitely-not-owned-domain.example&docroot=%2Fvar%2Fwww%2Fhtml%2Fx');
      expect(other.status).toBe(400);
    });
  },
});
