import { test, expect } from '@playwright/test';

async function navigateToDashboardPage(page: any, view: 'overview' | 'tools' | '' = '') {
  await page.goto(view ? `/dashboard?view=${view}` : `/dashboard`);
  await expect(page).toHaveURL(/dashboard/);
}

// OPEN
test('access dashboard', async ({ page }) => {
  await navigateToDashboardPage(page);
  // Overview is the default view, its Usage widget always lists disk and inodes
  const usage = page.locator('#dashboard_usage');
  await expect(usage).toBeVisible();
  await expect(usage.getByText(/^Storage$/)).toBeVisible();
  // CPU and memory only show with the usage module (its "View details" link), a fresh install has it off
  if (await usage.locator('a[href="/server/usage"]').count()) {
    await expect(usage.getByText(/^CPU$/)).toBeVisible();
  }
  console.log('Dashboard page is accessible');
});


// SIDEBAR OPEN/CLOSE
test('sidebar open/close', async ({ page }) => {
  await navigateToDashboardPage(page);

  const html = page.locator('html');
  const sidebar = page.locator('#sidebar');

  await expect(html).toHaveClass(/sidebar-open/);
  await expect(sidebar).toBeVisible();

  const width = async () => (await sidebar.boundingBox())?.width ?? 0;
  const open = await width();

  // closed on desktop the sidebar shrinks to a 4rem icon rail, the labels go away
  await page.locator('#sidebar_toggle_button').click();
  await expect(html).not.toHaveClass(/sidebar-open/);
  await expect.poll(width).toBeLessThan(80);
  await expect(sidebar.locator('[data-nav-text]').first()).toBeHidden();

  await page.locator('#sidebar_toggle_button').click();
  await expect(html).toHaveClass(/sidebar-open/);
  await expect(sidebar).toBeVisible();
  await expect.poll(width).toBeGreaterThanOrEqual(open - 1);

  console.log('sidebar toggle working');
});


// THEME SWITCH
test('toggle dark mode', async ({ page }) => {
  await navigateToDashboardPage(page);

  await page.locator('#user-btn-info').click();

  // Light, Dark and Split radios (same ids in the built-in and Modern themes), whichever was picked last is restored at the end
  const modes = page.locator('#theme-modes');
  await expect(modes).toBeVisible();
  const html = page.locator('html');
  const sidebar = page.locator('#sidebar');
  const start = await modes.locator('[aria-checked="true"]').getAttribute('data-theme');

  const pick = async (mode: string) => {
    if (await modes.isHidden()) await page.locator('#user-btn-info').click();
    await modes.locator(`[data-theme="${mode}"]`).click();
    await expect(modes.locator(`[data-theme="${mode}"]`)).toHaveAttribute('aria-checked', 'true');
    await expect(modes.locator('[aria-checked="true"]')).toHaveCount(1);
  };

  try {
    await pick('dark');
    await expect(html).toHaveClass(/(^|\s)dark(\s|$)/);
    await expect(html).not.toHaveClass(/theme-split/);

    // Graphite has a dark menu in both modes and no split
    const split = await modes.locator('[data-theme="split"]').isVisible();
    if (split) {
      await pick('split');
      await expect(html).not.toHaveClass(/(^|\s)dark(\s|$)/);
      await expect(html).toHaveClass(/theme-split/);
      await expect(sidebar).toHaveClass(/(^|\s)dark(\s|$)/);

      // split survives a reload
      await page.reload();
      await expect(html).toHaveClass(/theme-split/);
      await expect(sidebar).toHaveClass(/(^|\s)dark(\s|$)/);
    }

    await pick('light');
    await expect(html).not.toHaveClass(/(^|\s)dark(\s|$)/);
    await expect(html).not.toHaveClass(/theme-split/);
    if (split) await expect(sidebar).not.toHaveClass(/(^|\s)dark(\s|$)/);
  } finally {
    if (start) await pick(start);
  }

  console.log('theme picker is working');
});

// SEARCH
test('search results', async ({ page }) => {
  test.setTimeout(300_000);
  await navigateToDashboardPage(page);
  await page.waitForFunction(() => typeof (window as any).Alpine !== 'undefined');
  await page.waitForTimeout(500);

  const items = ['Domain', 'DNS', 'Emails'];
  const failures: Array<{ name: string; error: string }> = [];
  let passed = 0;

  for (const name of items) {
    try {
      const openBtn = page.locator('button[aria-label="Open search"]');
      await expect(openBtn).toBeVisible({ timeout: 3000 });
      await openBtn.click();
      const searchInput = page.locator('#searchInput');
      await expect(searchInput).toBeVisible({ timeout: 2000 });
      await expect(searchInput).toBeFocused({ timeout: 2000 });
      await searchInput.pressSequentially(name, { delay: 50 });
      const dropdown = page.locator('#filteredDropdown');
      await expect(dropdown).toBeVisible({ timeout: 5000 });
      const match = dropdown.locator('a').filter({ hasText: name }).first();
      await expect(match).toBeVisible({ timeout: 3000 });
      console.log(`✓ found: "${name}"`);
      passed++;
    } catch (err: any) {
      const msg = err?.message?.split('\n')[0] ?? String(err);
      console.log(`✗ failed: "${name}" — ${msg}`);
      failures.push({ name, error: msg });
    } finally {
      try {
        const closeBtn = page.locator('button[aria-label="Close search"]');
        if (await closeBtn.isVisible({ timeout: 1000 })) {
          await closeBtn.click();
          await page.locator('#searchInput').waitFor({ state: 'hidden', timeout: 3000 });
        }
      } catch {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
      }
    }
  }

  console.log('\n─── Search Test Summary ───────────────────────────');
  console.log(`  Passed : ${passed} / ${items.length}`);
  console.log(`  Failed : ${failures.length} / ${items.length}`);
  if (failures.length > 0) {
    console.log('\n  Failures:');
    for (const f of failures) console.log(`    ✗ "${f.name}": ${f.error}`);
  }
  console.log('───────────────────────────────────────────────────\n');

  if (failures.length > 0) {
    throw new Error(
      `${failures.length} item(s) not found in search:\n` +
      failures.map(f => `  • "${f.name}": ${f.error}`).join('\n')
    );
  }
});


// OVERVIEW/TOOLS SWITCH
test('overview/tools switch', async ({ page }) => {
  await page.context().clearCookies({ name: 'dashboard_view' });
  await navigateToDashboardPage(page);

  const sw = page.locator('#tour-dashboard-view');
  const overviewBtn = sw.locator('button').nth(0);
  const toolsBtn = sw.locator('button').nth(1);

  await expect(overviewBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#dashboard_usage')).toBeVisible();

  await toolsBtn.click();
  await expect(toolsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#dashboard-sortable-area')).toBeVisible();
  await expect(page.locator('#dashboard_usage')).toBeHidden();

  await expect
    .poll(async () => (await page.context().cookies()).find(c => c.name === 'dashboard_view')?.value)
    .toBe('tools');

  // the choice survives a reload
  await page.reload();
  await expect(page.locator('#tour-dashboard-view button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#dashboard-sortable-area')).toBeVisible();

  await page.locator('#tour-dashboard-view button').nth(0).click();
  await expect(page.locator('#dashboard_usage')).toBeVisible();
  await expect
    .poll(async () => (await page.context().cookies()).find(c => c.name === 'dashboard_view')?.value)
    .toBe('overview');

  console.log('overview/tools switch working');
});

// TOOLS
test('tools sections drag&sort', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');
  const ids = () => page.locator('#dashboard-sortable-area > [data-id]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.id));
  const before = await ids();

  // the second section goes above the first, they are one under another
  const from = await page.locator(`#section-title-${before[1]}`).boundingBox();
  const to = await page.locator(`#section-title-${before[0]}`).boundingBox();
  await page.mouse.move(from!.x + 20, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.move(to!.x + 20, to!.y - 2, { steps: 35 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await expect.poll(async () => (await ids()).slice(0, 2)).toEqual([before[1], before[0]]);

  await page.reload();
  expect((await ids()).slice(0, 2)).toEqual([before[1], before[0]]);
  await page.getByTitle('Reset layout').click();
  await expect.poll(ids).toEqual(before);
});

test('tools details and columns', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');
  const desc = page.locator('#dash-tools [data-desc-text]').first();
  await expect(desc).toBeVisible();

  await page.locator('#tools-look [data-look="columns"]').click();
  await expect(desc).toBeHidden();
  await expect(page.locator('#dash-tools [data-tool]').first()).toBeVisible();
  // the choice survives a reload
  await page.reload();
  await expect(page.locator('#tools-look [data-look="columns"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(desc).toBeHidden();

  await page.locator('#tools-look [data-look="details"]').click();
  await expect(desc).toBeVisible();
});

test('find a tool', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');
  const find = page.locator('#tour-tool-finder input');
  const shown = page.locator('#dash-tools [data-tool]:visible');
  const all = await shown.count();

  await find.fill('ssl');
  await expect(shown).toHaveCount(1);
  await expect(shown.first()).toHaveAttribute('data-href', '/domains/ssl');
  await find.fill('no such tool');
  await expect(shown).toHaveCount(0);
  await expect(page.locator('#dash-tools [data-empty]')).toBeVisible();
  await find.press('Escape');
  await expect(shown).toHaveCount(all);

  // Enter opens the first match
  await find.fill('ssl');
  await find.press('Enter');
  await expect(page).toHaveURL(/domains\/ssl/);
});

test('star a tool twice in a row', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');
  const tool = page.locator('#dash-tools [data-tool][data-href="/domains/ssl"]');
  const favorite = page.locator('#dash-tools [data-favrows] [data-href="/domains/ssl"]');
  const star = tool.locator('[data-star]');
  if (await star.getAttribute('aria-pressed') === 'true') {
    await star.click();
    await expect(favorite).toHaveCount(0);
  }
  await tool.hover();
  await star.click();
  await expect(favorite).toBeVisible();
  // the copy in Favorites had its star locked
  await favorite.locator('[data-star]').click();
  await expect(favorite).toHaveCount(0);
  await expect(star).toHaveAttribute('aria-pressed', 'false');
});


// MENU ITEMS CLOSE/OPEN
test('menu items collapse/expand individually', async ({ page }) => {
  await navigateToDashboardPage(page);

  const groupItems = page.locator(
    '[data-sidebar="menu"] > li[x-data]:has(> button):has(> ul[x-show])'
  );

  const count = await groupItems.count();

  console.log(`Found ${count} collapsible sidebar groups`);
  expect(count).toBeGreaterThan(0);

  for (let i = 0; i < count; i++) {
    const li = groupItems.nth(i);
    const button = li.locator(':scope > button');
    const submenu = li.locator(':scope > ul[x-show]');

    const label = (await button.innerText())
      .trim()
      .split('\n')[0]
      .trim();

    const isExpanded = async () =>
      await submenu.evaluate(el => getComputedStyle(el).display !== 'none');

    const initialState = await isExpanded();

    console.log(
      `[${label}] initial state: ${initialState ? 'expanded' : 'collapsed'}`
    );

    // First click
    await button.click();

    await expect
      .poll(isExpanded, { timeout: 3000 })
      .toBe(!initialState);

    console.log(
      `[${label}] ${initialState ? 'collapsed' : 'expanded'} ✓`
    );

    // Second click
    await button.click();

    await expect
      .poll(isExpanded, { timeout: 3000 })
      .toBe(initialState);

    console.log(
      `[${label}] returned to original state ✓`
    );
  }

  console.log('All collapsible sidebar groups toggle correctly');
});

