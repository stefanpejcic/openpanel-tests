import { test, expect, type Page } from '@playwright/test';

// Dashboard: collapsed widgets are saved on the admin's account, a reload keeps them, an empty layout resets them,
// bad bodies are refused and whatever is stored can't break out of the page script

async function savedLayout(page: Page): Promise<string> {
  await page.goto('/dashboard');
  const m = (await page.content()).match(/var saved = (.*?);\n/);
  return m ? m[1] : 'null';
}

async function post(page: Page, body: string) {
  return page.evaluate(async b => {
    const token = (document.querySelector('meta[name="csrf-token"]') as HTMLMetaElement | null)?.content ?? '';
    const r = await fetch('/dashboard/layout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token }, body: b });
    return r.status;
  }, body);
}

let original = 'null';

test.beforeAll(async ({ browser }, testInfo) => {
  const ctx = await browser.newContext(testInfo.project.use as any);
  original = await savedLayout(await ctx.newPage());
  await ctx.close();
});

test.afterAll(async ({ browser }, testInfo) => {
  const ctx = await browser.newContext(testInfo.project.use as any);
  const page = await ctx.newPage();
  await page.goto('/dashboard');
  await post(page, original === 'null' ? '{}' : original);
  await ctx.close();
});

test('a collapsed widget stays collapsed after a reload, an empty layout opens it', async ({ page }) => {
  await page.goto('/dashboard');
  const widget = page.locator('#dashboard-widgets > [data-widget]').filter({ has: page.locator('.widget-chevron') }).first();
  test.skip(await widget.count() === 0, 'no widget grid for this account');
  const id = await widget.getAttribute('data-widget');
  expect(await post(page, '{}')).toBe(204);
  await page.reload();
  await expect(widget).not.toHaveClass(/is-collapsed/);

  const saved = page.waitForResponse(r => r.url().endsWith('/dashboard/layout') && r.request().method() === 'POST');
  await widget.getByRole('button', { name: 'Collapse' }).click();
  expect((await saved).status()).toBe(204);
  await page.reload();
  const same = page.locator(`#dashboard-widgets > [data-widget="${id}"]`);
  await expect(same).toHaveClass(/is-collapsed/);
  await expect(same.getByRole('button', { name: 'Expand' })).toBeVisible();

  expect(await post(page, '{}')).toBe(204);
  expect(await savedLayout(page)).toBe('null');
});

test('a body that is not a json object is refused', async ({ page }) => {
  await page.goto('/dashboard');
  for (const body of ['not json', '[1,2]', '"x"']) expect(await post(page, body), body).toBe(400);
});

test('a stored layout can not close the script tag', async ({ page }) => {
  await page.goto('/dashboard');
  let alerted = false;
  page.on('dialog', d => { alerted = true; d.dismiss(); });
  expect(await post(page, JSON.stringify({ order: ['</script><script>alert(1)</script>'], size: {}, rows: {}, collapsed: {} }))).toBe(204);
  const saved = await savedLayout(page);
  expect(saved).not.toContain('</script>');
  expect(saved).toContain('\\u003c/script\\u003e');
  expect(alerted).toBeFalsy();
});
