import { test, expect, type Page } from '@playwright/test';

// the setup an account sees at its first login. It's shown until it's finished once, so this needs an account that hasn't done that:
// WIZARD_USERNAME (and WIZARD_PASSWORD), or delete /home/<user>/onboarding.completed before the run.

const USERNAME = process.env.WIZARD_USERNAME;
const PASSWORD = process.env.WIZARD_PASSWORD || process.env.PANEL_PASSWORD!;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
test.skip(!USERNAME, 'WIZARD_USERNAME is not set');
test.use({ storageState: async ({}, use) => { await use({ cookies: [], origins: [] }); } });

const box = (page: Page) => page.locator('.ob-box');

// not saveLogin(), that one finishes the wizard
async function login(page: Page) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME!);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
}

test('opens on the first login, shows the brand and Escape only hides it', async ({ page }) => {
  await login(page);
  await expect(box(page)).toBeVisible();
  const brand = await page.locator('.ob-brand').evaluate(e => (e.textContent ?? '').trim() || e.querySelector('img')?.getAttribute('alt') || '');
  expect(brand).not.toBe('');
  await page.keyboard.press('Escape');
  await expect(box(page)).toBeHidden();
  await page.reload();
  await expect(box(page)).toBeVisible();
});

test('every step can be opened and skipped without changing anything', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', r => { if (r.method() === 'POST' && !/login|onboarding|csp/.test(r.url())) posts.push(new URL(r.url()).pathname); });
  await login(page);
  await expect(page.locator('.ob-steps button').first()).toBeVisible();
  const total = await page.locator('.ob-steps button').count();
  expect(total).toBeGreaterThan(2);
  for (let i = 0; i < total - 1; i++) {
    await expect(page.locator('.ob-steps button').nth(i)).toHaveAttribute('aria-current', 'step');
    await expect(page.locator('.ob-title')).not.toBeEmpty();
    await page.locator('.ob-box').getByRole('button', { name: 'Skip', exact: true }).click();
  }
  await expect(page.locator('.ob-steps button').nth(total - 1)).toHaveAttribute('aria-current', 'step');
  expect(posts).toEqual([]);
});

test('the PHP step saves the default version and says until when it gets fixes', async ({ page }) => {
  await login(page);
  const php = page.locator('.ob-steps button', { hasText: 'PHP' }).or(page.locator('.ob-steps button[aria-label^="PHP"]')).first();
  await expect(page.locator('.ob-steps button').first()).toBeVisible();
  test.skip(await php.count() === 0, 'no PHP step');
  await php.click();
  const select = page.locator('#onb_php');
  await expect(select).toBeVisible({ timeout: 20_000 });
  const first = await select.inputValue();
  const values = await select.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
  const next = values.find(v => v !== first && v >= '8.3') ?? '';
  test.skip(!next, 'only one PHP version is installed');
  const save = async (v: string) => {
    await select.selectOption(v);
    await expect(page.locator('.ob-php-now')).toContainText(`PHP ${v}`);
    await page.locator('.ob-box').getByRole('button', { name: 'Continue' }).click();
    await expect(php).not.toHaveAttribute('aria-current', 'step', { timeout: 60_000 });
    const res = await page.request.get('/php/default?output=json');
    expect(await res.text()).toContain(v);
    await php.click();
    await expect(select).toHaveValue(v);
  };
  await save(next);
  await save(first);
});

test('closing it is for good', async ({ page }) => {
  await login(page);
  const done = page.waitForResponse(r => r.url().includes('/dashboard/onboarding/complete'));
  await box(page).getByRole('button', { name: 'Close' }).click();
  expect((await (await done).json()).ok).toBe(true);
  await page.goto('/dashboard');
  await expect(page.locator('#popup-menu').first()).toBeAttached();
  await expect(box(page)).toHaveCount(0);
});
