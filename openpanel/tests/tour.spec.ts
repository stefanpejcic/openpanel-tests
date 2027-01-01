import { test, expect, type Page } from '@playwright/test';

declare const window: any;

const next = '.driver-popover-next-btn';
const title = (page: Page) => page.locator('.driver-popover-title').innerText();

// starts the tour on the page we are on, like the profile menu does
async function startTour(page: Page, path: string) {
  await page.goto(path);
  await page.waitForFunction(() => window.OPTour);
  await page.evaluate(() => window.OPTour.start(true));
  await expect(page.locator('.driver-popover')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(900);
}

// a step that points at something hidden used to end up in the top left corner
async function expectOnElement(page: Page) {
  const name = await title(page);
  await expect.poll(() => page.evaluate(() => {
    const el = document.querySelector('.driver-active-element');
    if (!el || el.id === 'driver-dummy-element') return 'no element';
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return 'hidden element';
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth ? 'ok' : 'off screen';
  }), { message: `step "${name}"`, timeout: 5_000 }).toBe('ok');
  return name;
}

// goes over the steps of the current page, forward or back
async function walk(page: Page, move: () => Promise<void>, stop?: string) {
  const seen = [await expectOnElement(page)];
  for (let i = 0; i < 40; i++) {
    const last = seen[seen.length - 1];
    if (last === stop) break;
    await move();
    const moved = await expect.poll(() => title(page).catch(() => ''), { timeout: 5_000 }).not.toBe(last).then(() => true, () => false);
    if (!moved) break;
    await page.waitForTimeout(500);
    seen.push(await expectOnElement(page));
  }
  return seen;
}

for (const [name, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`dashboard tour forward and back, ${name}`, async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await page.setViewportSize(size);
    await page.goto('/dashboard?view=overview');
    await startTour(page, '/dashboard');

    // the last step of the page depends on the width, the search box is there on both
    const forward = await walk(page, () => page.locator(next).click(), await page.locator('#openSearchBtn').isVisible() ? 'Search' : 'Add to Favorites');
    for (const step of ['Add a Domain or Website', 'Your Websites', 'General Information', 'Find a Tool', 'Details or Columns', 'Star a tool']) {
      expect(forward).toContain(step);
    }
    const back = await walk(page, () => page.keyboard.press('ArrowLeft'), forward[0]);
    expect(back.reverse()).toEqual(forward);

    // closing it leaves the view the user had
    await page.keyboard.press('Escape');
    await expect(page.locator('.driver-popover')).toHaveCount(0);
    await expect(page.locator('#dashboard_sites')).toBeVisible();
  });
}

test('tour goes on to the next page and back', async ({ page }) => {
  test.setTimeout(2 * 60_000);
  await startTour(page, '/domains');
  expect(await expectOnElement(page)).toBe('Domains');
  await page.keyboard.press('ArrowDown');
  await expect(page).not.toHaveURL(/\/domains/, { timeout: 30_000 });
  await expect(page.locator('.driver-popover')).toBeVisible({ timeout: 15_000 });
  await expectOnElement(page);
  await page.waitForTimeout(900);
  await page.keyboard.press('ArrowUp');
  await expect(page).toHaveURL(/\/domains/, { timeout: 30_000 });
  await expect(page.locator('.driver-popover')).toBeVisible({ timeout: 15_000 });
  await expectOnElement(page);
});

test('tour skips pages that are not on the plan', async ({ page }) => {
  await page.route(/\/files$/, r => r.request().method() === 'HEAD' ? r.fulfill({ status: 403 }) : r.continue());
  await startTour(page, '/dashboard');
  await page.keyboard.press('ArrowDown');
  await expect(page).toHaveURL(/\/domains/, { timeout: 30_000 });
  await expect(page.locator('.driver-popover')).toBeVisible({ timeout: 15_000 });
});
