import { test, expect, Page } from '@playwright/test';

type Step = { path: string; title: string; element: string };

// ending the tour is saved on the server for every admin, so no POST gets there
async function openTour(page: Page): Promise<Step[]> {
  await page.route('**/*', r => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 204 })));
  await page.goto('/dashboard');
  await page.evaluate(() => (window as any).OPTour.start(true));
  await expect(page.locator('.driver-popover')).toBeVisible();
  return page.evaluate(() => (window as any).TOUR_STEPS.map((s: any) => ({ path: s.path, title: s.title, element: s.element })));
}

async function resumeAt(page: Page, steps: Step[], index: number) {
  await page.evaluate(i => { localStorage.setItem('op_tour_active', '1'); localStorage.setItem('op_tour_index', String(i)); }, index);
  await page.goto(steps[index].path);
}

// the popover and what it points at both have to be on the screen
async function expectOnScreen(page: Page, name: string) {
  await expect(page.locator('.driver-popover-next-btn'), `${name}: Next`).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.driver-active-element'), `${name}: element`).toBeInViewport();
}

test('every page of the tour has something to show', async ({ page }) => {
  test.setTimeout(240_000);
  const steps = await openTour(page);
  const starts = steps.map((_, i) => i).filter(i => i === 0 || steps[i].path !== steps[i - 1].path);
  expect(starts.length).toBeGreaterThan(20);
  for (const i of starts) {
    await resumeAt(page, steps, i);
    const titles = steps.filter(s => s.path === steps[i].path).map(s => s.title);
    await expect.soft(page.locator('.driver-popover-title'), steps[i].path).toHaveText(new RegExp(`^(${titles.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`), { timeout: 10_000 });
  }
});

for (const path of ['/services/limits', '/domains', '/plans', '/settings/locales']) {
  test(`tour steps on ${path} fit on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const steps = await openTour(page);
    const first = steps.findIndex(s => s.path === path);
    test.skip(first === -1, 'this admin has no such page');
    await resumeAt(page, steps, first);

    const title = page.locator('.driver-popover-title');
    const all = steps.filter(s => s.path === path).map(s => s.title);
    for (let n = 0; n < all.length; n++) {
      await expect(title).toBeVisible();
      const now = (await title.textContent())!;
      await expectOnScreen(page, now);
      // the last one that shows here goes on to the next page
      await page.locator('.driver-popover-next-btn').click();
      await expect(title).not.toHaveText(now);
      if (new URL(page.url()).pathname !== path) break;
    }
  });
}

test('the steps for the menu follow the menu style', async ({ page }) => {
  await openTour(page);
  await expect(page.locator('#server-menu')).toHaveCount(1);
  const modern = (await page.locator('#page-tabs').count()) > 0;
  const seen: string[] = [];
  for (let n = 0; n < 20; n++) {
    const title = page.locator('.driver-popover-title');
    seen.push((await title.textContent())!);
    if (seen.at(-1) === 'Server') break;
    await page.locator('.driver-popover-next-btn').click();
    await expect(title).not.toHaveText(seen.at(-1)!);
  }
  expect(seen).toContain('Main menu');
  expect(seen).toContain('Server');
  expect(seen.includes('Dashboard tabs')).toBe(modern);
});
