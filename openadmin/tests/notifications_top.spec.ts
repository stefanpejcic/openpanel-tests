import { test, expect } from '@playwright/test';

test('notifications page loads with table and edit settings link', async ({ page }) => {
  await page.goto('/notifications');
  await expect(page).toHaveURL(/notifications/);

  await expect(page.locator('#tour-notifications-table')).toBeVisible();
  await expect(page.locator('#tour-edit-settings-link')).toHaveAttribute('href', '/settings/notifications');
  await expect(page.locator('#tour-bulk-actions')).toBeVisible();

  console.log('notifications page loaded');
});

test('search filters the notifications table', async ({ page }) => {
  await page.goto('/notifications');
  await expect(page).toHaveURL(/\/notifications/);

  const table = page.locator('#tour-notifications-table');
  const rows = table.locator('tbody tr');
  const search = page.locator('#tour-notifications-search');

  await expect(table).toBeVisible();
  await expect(search).toBeVisible();

  const initialCount = await rows.count();

  test.skip(
    initialCount === 0,
    'No notifications recorded on this environment'
  );

  const firstTitle = (await rows.first().locator('.nt-title').innerText()).trim();

  expect(firstTitle).not.toBe('');

  console.log(`Searching notifications for: "${firstTitle}"`);

  // search runs on the server, the form reloads the page with ?q=
  await search.fill(firstTitle);
  await search.press('Enter');
  await expect(page).toHaveURL(/[?&]q=/);
  await page.waitForLoadState('load');
  await expect(rows.first()).toBeVisible();

  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    await expect(rows.nth(i)).toContainText(firstTitle, { ignoreCase: true });
  }

  console.log(
    `search correctly filtered notifications using "${firstTitle}"`
  );
});

test('acknowledge a single unread notification', async ({ page }) => {
  await page.goto('/notifications');

  // the list marks the unread ones, opening one shows its button
  const unread = page.locator('tr[data-n][data-ack]').first();
  test.skip((await unread.count()) === 0, 'No unread notifications to acknowledge');
  const n = await unread.getAttribute('data-n');
  await unread.locator('.nt-title').click();

  const item = page.locator(`article[data-n="${n}"]`);
  await item.locator('button[aria-label^="Acknowledge "]').click();
  await expect(item.locator('button[aria-label^="Acknowledge "]')).toBeHidden();
  await expect(item.getByRole('button', { name: 'Undo' })).toBeVisible();

  console.log('acknowledged a single unread notification');
});

test('the menu has settings and delete, and closes on outside click', async ({ page }) => {
  await page.goto('/notifications');

  const menu = page.locator('details.nt-menu').first();
  test.skip((await menu.count()) === 0, 'No notifications to open a menu on');

  // the delete confirm used to flash on every row while the page loaded
  await expect(page.getByText('Click again to delete')).toHaveCount(0);

  await menu.locator('summary').click();
  const list = menu.locator('[role=menu]');
  await expect(list).toBeVisible();
  await expect(list.getByRole('menuitem', { name: /Turn off these alerts|Notification settings/ })).toHaveAttribute('href', /^\/settings\/notifications/);
  await expect(list.getByRole('menuitem', { name: 'Delete' })).toBeVisible();

  await page.mouse.click(5, 5);
  await expect(list).toBeHidden();

  console.log('menu opens with its actions and closes on outside click');
});

test('delete single notification requires a second confirm click', async ({ page }) => {
  await page.goto('/notifications');

  const menu = page.locator('details.nt-menu').first();
  test.skip((await menu.count()) === 0, 'No notifications to test delete-confirm flow on');

  const rowsBefore = await page.locator('details.nt-menu').count();
  await menu.locator('summary').click();
  const del = menu.locator('.nt-del');
  await del.click();
  await expect(del).toHaveText('Click again to delete');
  await expect(page.locator('details.nt-menu')).toHaveCount(rowsBefore);

  // do not click again, just check the confirm gate and that it reverts
  await expect(del).toHaveText('Delete', { timeout: 5000 });
  console.log('delete notification requires a second confirming click (not confirmed)');
});

test('manage link and turn off link point at the right pages', async ({ page }) => {
  await page.goto('/notifications');

  // the manage link is the first item in the three dot menu
  const manage = page.locator('.nt-menu-list a.nt-manage').first();
  if ((await manage.count()) > 0) {
    const href = await manage.getAttribute('href');
    expect(href).toMatch(/^\//);
    const resp = await page.request.get(href!);
    expect(resp.status()).toBe(200);
  }

  const off = page.getByRole('menuitem', { name: 'Turn off these alerts', includeHidden: true }).first();
  test.skip((await off.count()) === 0, 'No notification with a settings toggle on this environment');

  const href = (await off.getAttribute('href'))!;
  expect(href).toMatch(/^\/settings\/notifications#\w+$/);
  await page.goto(href);
  // the anchor is the field that turns the alert off
  const id = href.split('#')[1];
  await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);

  console.log(`manage link opens and turn off link lands on #${id}`);
});

test('acknowledge all button is present and submits without confirmation', async ({ page }) => {
  await page.goto('/notifications');

  const ackAllButton = page.getByRole('button', { name: 'Acknowledge all', exact: true });
  await expect(ackAllButton).toBeVisible();

  await ackAllButton.click();
  await page.waitForLoadState('load');
  await expect(page.locator('article button[aria-label^="Acknowledge "]')).toHaveCount(0);

  console.log('acknowledge all marked all notifications as read');
});

test('delete all button requires a second confirm click (not confirmed)', async ({ page }) => {
  // NOTE: verify-only -- "Delete All" permanently wipes notification history with no undo;
  // we only verify the two-click confirm gate, never actually confirm the deletion.
  await page.goto('/notifications');

  const deleteAllButton = page.getByRole('button', { name: 'Delete all', exact: true });
  await expect(deleteAllButton).toBeVisible();

  await deleteAllButton.click();
  await expect(page.getByText('Click to confirm')).toBeVisible();

  console.log('delete all shows confirm-to-proceed state (not confirmed)');
});

test('clicking and selecting text in a row does not stop the acknowledge on hover', async ({ page }) => {
  await page.goto('/notifications');
  const row = page.locator('tr[data-ack]').first();
  test.skip((await row.count()) === 0, 'No unread notifications to acknowledge');
  await row.scrollIntoViewIfNeeded();
  // nothing is really acknowledged, only the request counts
  const posts: string[] = [];
  await page.route('**/notifications/mark_as_read/*', route => { posts.push(route.request().url()); return route.fulfill({ json: { ok: true } }); });
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 20);
  await page.mouse.move(box.x + 302, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + 22, { steps: 5 });
  await page.mouse.up();
  await page.mouse.click(box.x + 320, box.y + 20);
  await expect.poll(() => posts.length, { timeout: 6000 }).toBe(1);
});

test('the picked notification is open next to the list, all of them on phones', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/notifications/mark_as_read/*', route => route.fulfill({ json: { ok: true } }));
  await page.goto('/notifications');
  const rows = page.locator('tr[data-n]');
  const open = page.locator('article[data-n]').filter({ visible: true });
  const count = await rows.count();
  test.skip(count < 7, 'needs at least 7 notifications');
  const picked = page.locator('tr[aria-selected="true"]');
  const isOpen = async (i: number) => {
    const n = (await rows.nth(i).getAttribute('data-n'))!;
    await expect(picked).toHaveAttribute('data-n', n);
    await expect(open).toHaveCount(1);
    await expect(open).toHaveAttribute('data-n', n);
  };
  await isOpen(0);
  await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await rows.nth(4).locator('.nt-title').click();
  await isOpen(4);
  await page.keyboard.press('ArrowDown');
  await isOpen(5);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await isOpen(6);
  await expect(page.locator('.nt-nav')).toContainText(`7 of ${count}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(open).toHaveCount(count);
  await expect(page.locator('.nt-nav')).toBeHidden();
});

test('the bar for selected notifications fits over the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/notifications');
  const boxes = page.locator('#notifications_table tbody input.bulk-select-box');
  test.skip((await boxes.count()) === 0, 'no notifications to select');
  await boxes.first().check();
  const bar = page.locator('#bulk-actions-bar');
  await expect(bar).toBeVisible();
  const list = (await page.locator('[data-bulk-box]').boundingBox())!;
  await expect.poll(async () => { const b = (await bar.boundingBox())!; return b.x >= list.x - 1 && b.x + b.width <= list.x + list.width + 1; }).toBe(true);
  expect(await bar.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
});

test('arrows go through the notifications and opening one acknowledges it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // nothing is really acknowledged, only the request counts
  const posts: string[] = [];
  await page.route('**/notifications/mark_as_read/*', route => { posts.push(route.request().url()); return route.fulfill({ json: { ok: true } }); });
  await page.goto('/notifications');
  const rows = page.locator('tr[data-n]');
  test.skip(await rows.count() < 3, 'needs at least 3 notifications');
  await expect(rows.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');

  // in the search field the arrows belong to the field
  await page.locator('input#tour-notifications-search, #tour-notifications-search input').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');

  await page.waitForTimeout(700);
  const unread = page.locator('tr[data-ack]').last();
  if (await unread.count() === 0) return;
  const before = posts.length;
  await unread.locator('.nt-title').click();
  await expect.poll(() => posts.length, { timeout: 1500 }).toBe(before + 1);
});

test('the Delete key asks once, then deletes the open notification', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // nothing is really deleted, only the request counts
  const posts: string[] = [];
  await page.route('**/notifications/mark_as_read/*', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/notifications/delete/*', route => { posts.push(route.request().postData() ?? ''); return route.fulfill({ status: 204 }); });
  await page.goto('/notifications');
  const rows = page.locator('tr[data-n]');
  test.skip(await rows.count() < 3, 'needs at least 3 notifications');
  const bar = page.locator('.nt-nav span');

  // while typing in the search field it only deletes text
  await page.locator('input#tour-notifications-search, #tour-notifications-search input').first().focus();
  await page.keyboard.press('Delete');
  await expect(bar).toHaveText(/^1 of/);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());

  await page.keyboard.press('Delete');
  await expect(bar).toHaveText('Press Delete again to delete');
  // going to another one cancels it
  await page.keyboard.press('ArrowDown');
  await expect(bar).toHaveText(/^2 of/);
  await page.keyboard.press('Delete');
  await expect(bar).toHaveText('Press Delete again to delete');
  expect(posts).toHaveLength(0);
  await page.keyboard.press('Delete');
  await expect.poll(() => posts.length).toBe(1);
  // after the reload the one in the same place is open
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(bar).toHaveText(/^2 of/);
});
