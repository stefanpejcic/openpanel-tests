import { test, expect, type Page } from '@playwright/test';
import { makeFolder, panelFetch, runId, trashItems, writeFile } from '../lib/panel';

// Restore all and Delete all work on the whole Trash of the account, so this runs serial and not next to filemanager.spec.ts

const id = runId();
const DIR = `trashtest_${id}`;
const KEEP = `keep_${id}.txt`;
const GONE = `gone_${id}.txt`;
const SUB = `sub_${id}`;
const LAST = `last_${id}.txt`;

test.describe.configure({ mode: 'serial' });

function trashRow(page: Page, name: string) {
  return page.locator(`#filemanager_table tbody tr[data-file="${name}"]`);
}

async function confirmBar(page: Page) {
  const ok = page.locator('#filemanager_table button[data-act="ok"]').first();
  await expect(ok).toBeVisible();
  await ok.click();
}

test('put files and a folder in the trash', async ({ page }) => {
  await makeFolder(page, '', DIR);
  await writeFile(page, `${DIR}/${KEEP}`, 'keep me');
  await writeFile(page, `${DIR}/${GONE}`, 'delete me');
  await makeFolder(page, DIR, SUB);
  await writeFile(page, `${DIR}/${SUB}/inside.txt`, 'x'.repeat(4096));

  await trashItems(page, DIR, [{ name: KEEP }, { name: GONE }, { name: SUB, type: 'directory' }]);

  await page.goto('/files.trash');
  for (const n of [KEEP, GONE, SUB]) await expect(trashRow(page, n)).toBeVisible();
  // the original path column says where each one goes back to
  await expect(trashRow(page, KEEP)).toContainText(DIR);
});

test('calculate the size of a folder in the trash', async ({ page }) => {
  await page.goto('/files.trash');
  const link = trashRow(page, SUB).locator('.trash-size-button');
  await expect(link).toBeVisible();
  const cell = trashRow(page, SUB).locator('td').filter({ has: link });
  await link.click();
  // the link is replaced with du's size, like 8.0K
  await expect(trashRow(page, SUB)).toContainText(/\d+(\.\d+)?\s*[KMG]/);
  await expect(cell.locator('.trash-size-button')).toHaveCount(0);

  const ok = await panelFetch(page, 'GET', `/json/trash-size?name=${encodeURIComponent(SUB)}`);
  expect(ok.status, ok.text).toBe(200);
  expect(ok.json.size).toMatch(/\d/);

  // a file isn't a folder, an empty or dotdot name is refused, and nothing outside the trash is looked at
  expect((await panelFetch(page, 'GET', `/json/trash-size?name=${encodeURIComponent(KEEP)}`)).status).toBe(404);
  expect((await panelFetch(page, 'GET', '/json/trash-size?name=')).status).toBe(400);
  expect((await panelFetch(page, 'GET', '/json/trash-size?name=..')).status).toBe(400);
  expect((await panelFetch(page, 'GET', '/json/trash-size?name=../../../etc')).status).toBe(404);
});

test('delete one item from the trash for good', async ({ page }) => {
  await page.goto('/files.trash');
  await trashRow(page, GONE).click();
  await page.locator('#deleteTrashButton').click();
  await confirmBar(page);
  await expect(page.getByText(/deleted/i).first()).toBeVisible();
  await page.waitForLoadState('load');
  await expect(trashRow(page, GONE)).toHaveCount(0);
  await expect(trashRow(page, KEEP)).toBeVisible();

  // and it doesn't come back with restore all later
  await page.goto(`/files/${DIR}`);
  await expect(page.locator(`#filemanager_table tbody tr[data-file="${GONE}"]`)).toHaveCount(0);
});

test('trash endpoints refuse names that are not in the trash', async ({ page }) => {
  const missing = await panelFetch(page, 'POST', `/file-manager/restoreTrash?filename=${encodeURIComponent(`nope_${id}.txt`)}`);
  expect(missing.status).toBe(200);
  expect(missing.json?.success, missing.text).toBe(false);

  const empty = await panelFetch(page, 'POST', '/file-manager/restoreTrash');
  expect(empty.json?.success).toBe(false);

  for (const evil of ['../../etc/passwd', '.trash_restore', `../nope_${id}`]) {
    const del = await panelFetch(page, 'DELETE', `/file-manager/deleteTrash?filename=${encodeURIComponent(evil)}`);
    expect(del.json?.success, `deleteTrash ${evil}: ${del.text}`).toBe(false);
  }
  const back = await panelFetch(page, 'POST', '/file-manager/restoreTrash?filename=..');
  expect(back.json?.success, back.text).toBe(false);
  // still there after the bad requests
  await page.goto('/files.trash');
  await expect(trashRow(page, KEEP)).toBeVisible();
});

// cleanTrashName lets ".." through (filepath.Base("..") is ".."), so deleteTrash?filename=.. RemoveAll's the whole ~/.local/share,
// fixme until that's fixed in internal/modules/trash/crud.go since running it wipes the account's trash every time
test.fixme('deleteTrash refuses ".." instead of removing ~/.local/share', async ({ page }) => {
  const del = await panelFetch(page, 'DELETE', '/file-manager/deleteTrash?filename=..');
  expect(del.json?.success, del.text).toBe(false);
  await page.goto('/files.trash');
  await expect(trashRow(page, KEEP)).toBeVisible();
});

test('restore all puts every item back where it was', async ({ page }) => {
  await page.goto('/files.trash');
  await page.locator('#restoreAllButton').click();
  await confirmBar(page);
  await page.waitForURL(/\/files\.trash/);
  // other leftovers in the trash can make it a warning, ours have to be back either way
  await expect(page.getByText(/All items restored successfully|Some items could not be restored|Nothing to restore/i).first()).toBeVisible();
  await expect(trashRow(page, KEEP)).toHaveCount(0);
  await expect(trashRow(page, SUB)).toHaveCount(0);

  await page.goto(`/files/${DIR}`);
  await expect(page.locator(`#filemanager_table tbody tr[data-file="${KEEP}"]`)).toBeVisible();
  await expect(page.locator(`#filemanager_table tbody tr[data-file="${SUB}"]`)).toBeVisible();
  await page.goto(`/files/${DIR}/${SUB}`);
  await expect(page.locator('#filemanager_table tbody tr[data-file="inside.txt"]')).toBeVisible();
});

test('delete all empties the trash', async ({ page }) => {
  await writeFile(page, `${DIR}/${LAST}`, 'last');
  await trashItems(page, DIR, [{ name: LAST }]);

  await page.goto('/files.trash');
  await expect(trashRow(page, LAST)).toBeVisible();
  await page.locator('#deleteAllButton').click();
  await confirmBar(page);
  await page.waitForURL(/\/files\.trash/);
  await expect(page.getByText(/Trash emptied successfully/i).first()).toBeVisible();
  await expect(page.locator('#filemanager_table tbody tr.clickable-row')).toHaveCount(0);

  // the api says the same
  const list = await panelFetch(page, 'GET', '/files.trash?output=json');
  expect(list.status).toBe(200);
  expect(list.text).not.toContain(LAST);
});

test('cleanup', async ({ page }) => {
  const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' });
  const r = await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  expect(r.json?.success, r.text).toBe(true);
});
