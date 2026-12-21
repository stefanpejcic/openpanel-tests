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

    await pick('split');
    await expect(html).not.toHaveClass(/(^|\s)dark(\s|$)/);
    await expect(html).toHaveClass(/theme-split/);
    await expect(sidebar).toHaveClass(/(^|\s)dark(\s|$)/);

    // split survives a reload
    await page.reload();
    await expect(html).toHaveClass(/theme-split/);
    await expect(sidebar).toHaveClass(/(^|\s)dark(\s|$)/);

    await pick('light');
    await expect(html).not.toHaveClass(/(^|\s)dark(\s|$)/);
    await expect(html).not.toHaveClass(/theme-split/);
    await expect(sidebar).not.toHaveClass(/(^|\s)dark(\s|$)/);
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

// SORTABLE
test('icon sections drag&sort', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');

  const sortable = page.locator('#dashboard-sortable-area');

  const firstSection = sortable.locator('> [data-id]').nth(0);
  const secondSection = sortable.locator('> [data-id]').nth(1);

  const firstKey = await firstSection.getAttribute('data-id');
  const secondKey = await secondSection.getAttribute('data-id');

  expect(firstKey).toBeTruthy();
  expect(secondKey).toBeTruthy();

  const handle = page.locator(`#section-title-${firstKey}`);
  const targetSection = page.locator(`#wrapper-${secondKey}`);

  await expect(handle).toBeVisible();
  await expect(targetSection).toBeVisible();

  const handleBox = await handle.boundingBox();
  const targetBox = await targetSection.boundingBox();

  expect(handleBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  const startX = handleBox!.x + handleBox!.width / 2;
  const startY = handleBox!.y + handleBox!.height / 2;

  // sections sit two to a row, so drop on the far side of the second one
  const endX = targetBox!.x + targetBox!.width * 0.8;
  const endY = targetBox!.y + targetBox!.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.waitForTimeout(300);

  await page.mouse.move(endX, endY, { steps: 35 });
  await page.waitForTimeout(300);

  await page.mouse.up();
  await page.waitForTimeout(700);

  const newFirstKey = await sortable.locator('> [data-id]').nth(0).getAttribute('data-id');
  const newSecondKey = await sortable.locator('> [data-id]').nth(1).getAttribute('data-id');

  expect(newFirstKey).toBe(secondKey);
  expect(newSecondKey).toBe(firstKey);

  const savedOrder = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('dashboard_section_order') || 'null')
  );

  expect(savedOrder).not.toBeNull();
  expect(savedOrder[0]).toBe(secondKey);
  expect(savedOrder[1]).toBe(firstKey);

  console.log(`sections drag to sort working: moved '${firstKey}' below '${secondKey}'`);
});


// SECTION CLOSE/OPEN
test('icon sections open/close', async ({ page }) => {
  await navigateToDashboardPage(page, 'tools');

  const firstSectionWrapper = page.locator('#dashboard-sortable-area > [data-id]').nth(0);
  const sectionKey = await firstSectionWrapper.getAttribute('data-id');

  const toggleBtn = firstSectionWrapper.locator('button[aria-expanded]');
  const iconsGrid = firstSectionWrapper.locator(`#section-icons-${sectionKey}`);

  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(iconsGrid).toBeVisible();

  await toggleBtn.click();
  await page.waitForTimeout(350); // alpinejs x-collapse

  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(iconsGrid).toBeHidden();

  const closedValue = await page.evaluate((key) =>
    localStorage.getItem(`section_state_${key}`)
  , sectionKey);
  expect(closedValue).toBe('false');

  await toggleBtn.click();
  await page.waitForTimeout(350);

  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(iconsGrid).toBeVisible();

  const openedValue = await page.evaluate((key) =>
    localStorage.getItem(`section_state_${key}`)
  , sectionKey);
  expect(openedValue).toBe('true');

  console.log(`section toggle open/close working for section: '${sectionKey}'`);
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

