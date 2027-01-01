import { test, expect, type Page } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { makeFolder, panelFetch, runId, trashItems, writeFile } from './lib/panel';

// Scan on the Websites page: lists what's on the disk, never touches the files

const DOMAIN = 'files.tests.openpanel.org';
const NAME = `scan-${runId()}`;
const SITE = `${DOMAIN}/${NAME}`;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async ({ browser }, testInfo) => ensureDomains(browser, testInfo, DOMAIN));

test.afterAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext(testInfo.project.use as any);
  const page = await context.newPage();
  await trashItems(page, DOMAIN, [{ name: NAME, type: 'directory' }]).catch(() => {});
  // a site whose files are gone leaves the list with the next scan
  await scan(page);
  await context.close();
});

async function scan(page: Page): Promise<{ imported: number; removed: number; candidates: { site: string; type: string }[] }> {
  if (page.url() === 'about:blank') await page.goto('/sites');
  return page.evaluate(async () => (await fetch('/sites/scan', { method: 'POST', headers: { 'X-CSRF-Token': (window as any).csrf_token, Accept: 'application/json' } })).json());
}
const listed = async (page: Page) => (await page.request.get('/sites')).text().then(t => t.includes(SITE));

test('the scan offers a site that is only on the disk and lists it', async ({ page }) => {
  await makeFolder(page, DOMAIN, NAME);
  await writeFile(page, `${DOMAIN}/${NAME}/index.php`, '<?php echo "found by the scan";');
  await writeFile(page, `${DOMAIN}/${NAME}/composer.json`, '{"require":{}}');
  await page.goto('/sites?scan');
  await page.locator('#scanForSitesConfirm').click();
  const box = page.locator(`#scanForSitesList input[value="${SITE}"]`);
  await expect(box).toBeVisible({ timeout: 60_000 });
  // only this one, the other folders belong to other specs
  for (const other of await page.locator('#scanForSitesList input[type="checkbox"]').all()) await other.uncheck();
  await box.check();
  await page.locator('#scanForSitesAdd').click();
  await expect(page).toHaveURL(/\/sites$/, { timeout: 15_000 });
  await expect.poll(() => listed(page)).toBe(true);
});

test('a listed site is not offered again, and made up names are not added', async ({ page }) => {
  await page.goto('/sites');
  const again = await scan(page);
  expect(again.candidates.map((c: any) => c.site)).not.toContain(SITE);
  const r = await panelFetch(page, 'POST', '/sites/scan/add', { site: ['../../etc', `${DOMAIN}/does-not-exist`, 'example.com'] }, { form: true });
  expect(r.json).toEqual({ added: [], failed: [] });
  expect((await panelFetch(page, 'POST', '/sites/scan/add', {}, { form: true })).status).toBe(400);
});

test('detaching keeps the files, and a scan offers the site again', async ({ page }) => {
  await page.goto('/sites');
  const id = (await page.locator(`input[value="${SITE}"][data-id]`).first().getAttribute('data-id')) ?? '';
  expect(id, 'the id of the site on the page').not.toBe('');
  const r = await panelFetch(page, 'POST', '/sites/detach', { id }, { form: true });
  expect(r.status, r.text).toBe(200);
  expect(await listed(page)).toBe(false);
  expect(await (await page.request.get(`/files/${SITE}`)).text()).toContain('composer.json');
  expect(JSON.stringify((await scan(page)).candidates)).toContain(SITE);
  expect((await panelFetch(page, 'POST', '/sites/detach', { id }, { form: true })).status, 'the second time').toBe(404);
});

test('a site without files is taken off the list by the next scan', async ({ page }) => {
  await page.goto('/sites');
  expect((await panelFetch(page, 'POST', '/sites/scan/add', { site: [SITE] }, { form: true })).json.added).toEqual([SITE]);
  await trashItems(page, DOMAIN, [{ name: NAME, type: 'directory' }]);
  expect((await scan(page)).removed).toBeGreaterThan(0);
  expect(await listed(page)).toBe(false);
});
