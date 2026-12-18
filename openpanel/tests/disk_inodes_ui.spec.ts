import { test, expect } from '@playwright/test';
import { makeFolder, panelFetch, runId, writeFile } from './lib/panel';

// the /disk-usage and /inodes-explorer pages, api.spec.ts only covers /api/disk-usage and /api/inodes

const DIR = `diskui_${runId()}`;
const VOLUME = 'docker-data/volumes';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await makeFolder(page, '', DIR);
  await makeFolder(page, DIR, 'inner');
  for (let i = 0; i < 5; i++) await writeFile(page, `${DIR}/inner/f${i}.txt`, `file ${i}`);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' });
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  await page.close();
});

for (const [name, base] of [['disk usage', '/disk-usage'], ['inodes explorer', '/inodes-explorer']] as const) {
  test.describe(name, () => {
    test('home lists folders with a chart', async ({ page }) => {
      test.setTimeout(3 * 60_000);
      // the first visit runs du/find over the whole home and can take a while, after that it's cached
      let res: any;
      await expect(async () => {
        res = await page.goto(`${base}/`, { timeout: 90_000 });
      }).toPass({ timeout: 150_000, intervals: [5000] });
      test.skip(res?.status() === 403 || /\/dashboard/.test(page.url()), `${name} is not on this plan`);
      await expect(page.locator('#folders_to_navigate')).toBeVisible();
      await expect(page.locator('#folderChart')).toBeAttached();
      await expect(page.locator('#folders_to_navigate tbody tr a', { hasText: 'docker-data' })).toBeVisible();
    });

    test('click through to the website files and up again', async ({ page }) => {
      await page.goto(`${base}/`);
      await page.locator('#folders_to_navigate tbody tr a', { hasText: 'docker-data' }).click();
      await expect(page).toHaveURL(new RegExp(`${base}/docker-data/?$`));
      await page.locator('#folders_to_navigate tbody tr a', { hasText: 'volumes' }).click();
      await expect(page).toHaveURL(new RegExp(`${base}/${VOLUME}/?$`));

      // breadcrumbs show where we are, the up link goes one level back
      const crumbs = page.locator('nav[aria-label="Breadcrumb"]');
      await expect(crumbs.locator('a[aria-current]')).toContainText('volumes');
      await expect(crumbs.locator(`a[href^="${base}/docker-data"]:not([aria-current])`)).toBeAttached();
      await page.locator('#goUp').click();
      await expect(page).toHaveURL(new RegExp(`${base}/docker-data/?$`));
    });

    test('a test folder shows its subfolder and a file manager link', async ({ page }) => {
      // the html volume is <context>_html_data/_data, find it from the volumes list
      await page.goto(`${base}/${VOLUME}/`);
      const html = page.locator('#folders_to_navigate tbody tr a', { hasText: '_html_data' }).first();
      await expect(html).toBeVisible();
      const vol = (await html.textContent())!.trim();
      await page.goto(`${base}/${VOLUME}/${vol}/_data/${DIR}/`);
      const row = page.locator('#folders_to_navigate tbody tr', { hasText: 'inner' });
      await expect(row).toBeVisible();
      if (base === '/inodes-explorer') await expect(row.locator('td').nth(1)).toHaveText(/^[5-9]|\d{2,}/);
      const fm = row.locator(`a[href*="/files/${DIR}/inner"]`);
      await expect(fm).toBeAttached();
      await page.goto((await fm.getAttribute('href'))!);
      await expect(page.locator('#filemanager_table tbody tr[data-file="f0.txt"]')).toBeVisible();
    });

    test('paths outside the home folder are refused', async ({ page }) => {
      for (const bad of ['..', '../..', '..%2F..%2Fetc', '%2E%2E/%2E%2E/etc', 'docker-data/../../../etc']) {
        const res = await page.request.get(`${base}/${bad}`, { failOnStatusCode: false, maxRedirects: 0 });
        expect(res.status(), `${base}/${bad}`).not.toBe(200);
        expect(await res.text()).not.toMatch(/passwd|shadow/);
      }
      const missing = await page.request.get(`${base}/no-such-folder-${DIR}/`, { failOnStatusCode: false });
      expect(missing.status()).toBe(404);
    });
  });
}

test('largest files card answers with json', async ({ page }) => {
  await page.goto('/disk-usage/');
  test.skip(!(await page.locator('#folders_to_navigate').count()), 'disk usage is not on this plan');
  const res = await page.request.get('/disk-usage/?largest=1');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(Array.isArray(body.files)).toBe(true);
  expect(typeof body.partial).toBe('boolean');
  for (const f of body.files) {
    expect(f.bytes).toBeGreaterThan(1024 * 1024);
    expect(f.path).toBeTruthy();
    expect(f.pct).toBeGreaterThanOrEqual(0);
  }
});
