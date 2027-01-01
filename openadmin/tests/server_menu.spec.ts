import { test, expect } from '@playwright/test';

const SERVER = ['Resource usage', 'Process manager', 'Swap', 'Terminal', 'SSH Access', 'Root password', 'Scheduled actions', 'Tasks', 'Server time', 'Server reboot', 'Migrate'];

test('the System pages are under Server', async ({ page }) => {
  await page.goto('/server/ssh');
  const nav = page.locator('#tour-main-menu');
  await expect(nav.getByText('System', { exact: true })).toHaveCount(0);

  const modern = (await page.locator('#page-tabs a', { hasText: 'Resource usage' }).count()) > 0;
  const links = modern ? page.locator('#page-tabs a') : nav.locator('a[href^="/server/"], a[href="/terminal"]');
  const names = (await links.allTextContents()).map(t => t.trim()).filter(Boolean);
  const got = names.map(n => (n === 'Change root password' ? 'Root password' : n));
  // only the super admin has Root password, the classic menu has no Tasks
  const want = SERVER.filter(n => (n !== 'Root password' || got.includes(n)) && (n !== 'Tasks' || modern));
  expect(got).toEqual(want);
});

test('Multi-server is listed next to License', async ({ page }) => {
  await page.goto('/license');
  const names = (await page.locator('#page-tabs a').allTextContents()).map(t => t.trim()).filter(Boolean);
  test.skip(!names.includes('License'), 'needs an Enterprise license');
  expect(names.indexOf('Multi-server')).toBe(names.indexOf('License') - 1);

  // the pages of the area open from the name in the top bar
  await page.locator('#page-tabs button[aria-controls="op-crumb-pages"]').click();
  await page.locator('#op-crumb-pages a', { hasText: 'Multi-server' }).click();
  await expect(page).toHaveURL(/\/server\/cluster/);
  await expect(page.locator('#page-tabs a[href="/server/cluster"]')).toHaveAttribute('aria-current', 'page');
});
