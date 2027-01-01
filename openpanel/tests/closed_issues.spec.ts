import { test, expect, type Page } from '@playwright/test';
import { makeFolder, panelFetch, runId, writeFile } from './lib/panel';

// bugs reported on GitHub that no other spec covers, one test per issue

const id = runId();
const DIR = `issues_${id}`;

async function removeDir(page: Page) {
  const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' });
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
}

test.describe('file manager', () => {
  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    await makeFolder(page, '', DIR);
    await page.close();
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await removeDir(page);
    await page.close();
  });

  // https://github.com/stefanpejcic/OpenPanel/issues/885
  test('a file with spaces and brackets in its name can be renamed', async ({ page }) => {
    const name = 'installer (2).php';
    const renamed = 'installer (3) copy.php';
    await writeFile(page, `${DIR}/${name}`, '<?php // renamed by a test');
    await page.goto(`/files/${DIR}`);
    const row = page.locator(`#filemanager_table tbody tr[data-file="${name}"]`);
    await row.locator('td').first().click();
    await page.locator('#renameButton').click();
    const input = row.locator('.fm-inline-editor .fm-inline-input');
    await expect(input).toHaveValue(name);
    await input.fill(renamed);
    await row.locator('.fm-inline-editor button[data-act="save"]').click();
    await expect(page.getByText(/File renamed successfully/i).first()).toBeVisible();
    await expect(page.locator(`#filemanager_table tbody tr[data-file="${renamed}"]`)).toBeVisible();
    await expect(row).toHaveCount(0);
  });

  // https://github.com/stefanpejcic/OpenPanel/issues/945
  test('clicking Calculate again while the size loads asks once and shows no error', async ({ page }) => {
    await makeFolder(page, DIR, 'sized');
    let calls = 0;
    await page.route('**/json/directory-size**', async route => {
      calls++;
      await new Promise(done => setTimeout(done, 1500));
      await route.continue();
    });
    await page.goto(`/files/${DIR}`);
    const row = page.locator('#filemanager_table tbody tr[data-file="sized"]');
    const link = row.locator('.get-folder-size-button');
    await link.click();
    await link.dispatchEvent('click');
    await link.dispatchEvent('click');
    await expect(link).toHaveCount(0, { timeout: 15_000 });
    await expect(row).toContainText(/\d+(\.\d+)?\s?[BKMG]/);
    expect(calls).toBe(1);
    await expect(page.getByText(/error/i).filter({ visible: true })).toHaveCount(0);
  });
});

// https://github.com/stefanpejcic/OpenPanel/issues/1531
test('favorites open next to the collapsed menu and stay in place', async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'menu_style', value: 'classic', url: baseURL! }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/json/favorites', route => route.fulfill({ json: [{ link: 'domains', title: 'Domains' }, { link: 'files', title: 'Files' }] }));
  await page.addInitScript(() => sessionStorage.setItem('sidebarOpen', 'false'));
  await page.goto('/dashboard', { waitUntil: 'networkidle' });

  // the server draws the account's own favorites, this draws the two from above in their place
  await page.evaluate(() => (window as any).loadFavorites());
  const group = page.locator('#sidebar [data-rail-group]').filter({ has: page.locator('#favorites-list') });
  const links = group.locator('#favorites-list li a');
  await expect(links).toHaveCount(2);
  await expect(links.first()).toBeHidden();
  await group.locator('button').first().hover();
  await expect(links.first()).toBeVisible();
  await expect(links.last()).toBeVisible();

  const box = () => links.last().evaluate(e => { const r = e.getBoundingClientRect(); return [r.left, r.top].map(Math.round); });
  await page.waitForTimeout(400);
  const before = await box();
  expect(before[0], 'right of the 64px menu').toBeGreaterThanOrEqual(64);
  await links.last().hover();
  await page.waitForTimeout(400);
  expect(await box()).toEqual(before);
});

// https://github.com/stefanpejcic/OpenPanel/issues/1341
test('search on a phone stays open while you type', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard', { waitUntil: 'networkidle' });
  const box = page.locator('#searchGroup');
  const input = box.locator('#searchInput');
  // Graphite has the search button in the bar at the bottom
  await page.locator('#searchGroup button, [data-dock="search"]').filter({ visible: true }).first().click();
  await expect(input).toBeVisible();
  await input.pressSequentially('domains', { delay: 60 });
  // a phone's keyboard makes the window shorter
  await page.setViewportSize({ width: 390, height: 480 });
  await page.waitForTimeout(500);
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('domains');
  const size = (await input.boundingBox())!;
  expect(size.width, 'wide enough to read').toBeGreaterThan(100);
  expect(size.x + size.width).toBeLessThanOrEqual(390);
  await expect(box.locator('a[href*="domains"]').filter({ visible: true }).first()).toBeVisible();
});

// https://github.com/stefanpejcic/OpenPanel/issues/1033
test('copying works on plain http, where browsers have no clipboard api', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', { get: () => false });
    Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined });
    document.addEventListener('copy', () => { (window as any).__copied = String((document.activeElement as HTMLTextAreaElement)?.value ?? ''); });
  });
  await page.goto('/dashboard');
  await page.waitForFunction(() => typeof (window as any).copyToClipboard === 'function');
  await page.evaluate(() => (window as any).copyToClipboard('pw copied text'));
  expect(await page.evaluate(() => (window as any).__copied)).toBe('pw copied text');
});
