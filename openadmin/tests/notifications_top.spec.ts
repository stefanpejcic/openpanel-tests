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

  const ack = page.locator('article button[aria-label^="Acknowledge "]').first();
  test.skip((await ack.count()) === 0, 'No unread notifications to acknowledge');

  // the button stays there but hidden, Undo is shown in its place
  const buttons = page.locator('article button[aria-label^="Acknowledge "]').filter({ visible: true });
  const unreadBefore = await buttons.count();
  await ack.click();
  await expect(buttons).toHaveCount(unreadBefore - 1);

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

test('every notification is open and the list follows the click, the scroll, the keyboard and the mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/notifications/mark_as_read/*', route => route.fulfill({ json: { ok: true } }));
  await page.goto('/notifications');
  const rows = page.locator('tr[data-n]');
  const items = page.locator('article[data-n]');
  test.skip((await rows.count()) < 12, 'needs at least 12 notifications');
  // short rows of a fresh server leave nothing to scroll
  await page.addStyleTag({ content: '.nt-panes article { min-height: 260px }' });
  await expect(items).toHaveCount(await rows.count());
  const id = (i: number) => rows.nth(i).getAttribute('data-n');
  const picked = page.locator('tr[aria-selected="true"]');
  await expect(picked).toHaveAttribute('data-n', (await id(0))!);

  await rows.nth(4).locator('.nt-title').click();
  await expect(picked).toHaveAttribute('data-n', (await id(4))!);
  await expect.poll(() => items.nth(4).evaluate(e => Math.abs(e.getBoundingClientRect().top - 64))).toBeLessThan(3);
  await page.keyboard.press('ArrowDown');
  await expect(picked).toHaveAttribute('data-n', (await id(5))!);

  // the one under the mouse, also while the page scrolls under it
  const under = () => page.evaluate(() => document.elementFromPoint(1000, 600)?.closest('article')?.getAttribute('data-n'));
  await page.mouse.move(1000, 600);
  await expect(picked).toHaveAttribute('data-n', (await under())!);
  await page.mouse.wheel(0, 700);
  await expect(async () => {
    expect(await picked.getAttribute('data-n')).toBe(await under());
    await expect(picked).toBeInViewport();
  }).toPass({ timeout: 5_000 });

  await page.reload();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(picked).toHaveAttribute('data-n', (await id(0))!);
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
