import { test, expect, type Page } from '@playwright/test';

// The setup saves real settings, so everything that would change the server is answered here and never reaches it.
// What each step does on the server is covered by the Go tests in openadmin (setup_test.go). The page, its status,
// the DNS check and the moves between steps are the real ones.

const STEPS = ['license', 'server', 'services', 'security', 'notifications', 'defaults', 'look', 'languages', 'backups', 'accounts', 'finish'];

type Save = { step: string; action: string; next?: string; values?: Record<string, string> };

async function open(page: Page, answer?: (s: Save) => { status: number; body: object } | undefined) {
  const saves: Save[] = [];
  const done: Record<string, string> = {};
  await page.route('**/onboarding/{save,close,finish,hide,license,import,billing,join,2fa,ptr,domain/retry}', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.endsWith('/save')) return route.fulfill({ json: { ok: true } });
    const s = route.request().postDataJSON() as Save;
    saves.push(s);
    const custom = answer?.(s);
    if (custom) return route.fulfill({ status: custom.status, json: custom.body });
    if (s.action === 'done' && s.step !== 'finish') done[s.step] = 'done';
    return route.fulfill({ json: { enterprise: false, jobs: {}, state: { step: s.next || s.step, done, values: {}, domain: {} } } });
  });
  // the welcome is only for the first visit, it has its own test
  await page.addInitScript(() => localStorage.setItem('opSetupHi', '1'));
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: "Let's get your server ready" })).toBeVisible();
  return saves;
}

const step = (page: Page) => page.locator('form[data-step]:visible');
const go = async (page: Page, name: string) => {
  await page.locator('.ob-steps button').nth(STEPS.indexOf(name)).click();
  await expect(step(page)).toHaveAttribute('data-step', name);
};

test('all eleven steps open without errors and fit the width', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page);
  await expect(page.locator('.ob-steps button')).toHaveCount(STEPS.length);
  for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 800 }]) {
    await page.setViewportSize(size);
    for (const [i] of STEPS.entries()) {
      await page.evaluate((k) => (document.querySelectorAll('.ob-steps button')[k] as HTMLElement).click(), i);
      await expect(step(page)).toHaveAttribute('data-step', STEPS[i]);
      expect(await page.locator('#body').evaluate((b) => b.scrollWidth <= b.clientWidth), `${STEPS[i]} at ${size.width}`).toBeTruthy();
    }
  }
  expect(errors).toEqual([]);
});

test('the first visit starts with a welcome, a reload goes straight to the step', async ({ page }) => {
  await page.route('**/onboarding', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const r = await route.fetch();
    // a server that was never set up starts on the first step
    return route.fulfill({ response: r, body: (await r.text()).replace(/"step":"[a-z]+"/g, '"step":"license"') });
  });
  await page.goto('/onboarding');
  const welcome = page.getByRole('dialog', { name: 'Welcome to OpenPanel' });
  await expect(welcome).toBeVisible();
  await welcome.getByRole('button', { name: 'Get started' }).click();
  await expect(welcome).toBeHidden();
  await expect(step(page)).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: "Let's get your server ready" })).toBeVisible();
  await expect(welcome).toBeHidden();
});

test('Continue saves the step once and opens the next one, Skip saves nothing of it', async ({ page }) => {
  const saves = await open(page);
  await go(page, 'defaults');
  await page.locator('[data-step=defaults] .op-pick-card', { hasText: 'OpenResty' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(step(page)).toHaveAttribute('data-step', 'look');
  await expect.poll(() => saves.filter((s) => s.action === 'done').length).toBe(1);
  const saved = saves.find((s) => s.action === 'done')!;
  expect(saved.values?.webserver).toBe('openresty');
  expect(saved.next).toBe('look');
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(step(page)).toHaveAttribute('data-step', 'languages');
  await expect.poll(() => saves.at(-1)?.action).toBe('skip');
  expect(saves.at(-1)?.values).toBeUndefined();
});

test('an error stays on its step, next to the field', async ({ page }) => {
  await open(page, (s) => (s.action === 'done' ? { status: 400, body: { error: 'Enter a valid email address.', field: 'email' } } : undefined));
  await go(page, 'notifications');
  await page.locator('[data-step=notifications] [name=email]').fill('nope');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter a valid email address.' })).toBeVisible();
  await expect(page.locator('[data-step=notifications] [name=email]')).toHaveAttribute('aria-invalid', 'true');
  await expect(step(page)).toHaveAttribute('data-step', 'notifications');
});

test('passwords are never in a draft', async ({ page }) => {
  const saves = await open(page);
  await go(page, 'backups');
  await page.locator('[data-step=backups] .op-pick-card', { hasText: 'You, for all accounts' }).click();
  await page.locator('[data-step=backups] .ad-names label', { hasText: 'SSH' }).click();
  await page.locator('[data-to=ssh] [name=host]').fill('backup.example.com');
  await page.locator('[data-to=ssh] [name=password]').fill('secret-1');
  await expect.poll(() => saves.some((s) => s.action === 'draft' && s.values?.host === 'backup.example.com')).toBeTruthy();
  expect(JSON.stringify(saves)).not.toContain('secret-1');
});

test('arrow keys move between steps, not inside a text field', async ({ page }) => {
  await open(page);
  await go(page, 'look');
  await page.locator('.ob-title:visible').focus();
  await page.keyboard.press('ArrowRight');
  await expect(step(page)).toHaveAttribute('data-step', 'languages');
  await page.locator('.ob-title:visible').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(step(page)).toHaveAttribute('data-step', 'look');
  await go(page, 'notifications');
  await page.locator('[data-step=notifications] [name=email]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(step(page)).toHaveAttribute('data-step', 'notifications');
});

test('Esc asks first, the second Esc leaves', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#esc')).toBeVisible();
  await page.getByRole('button', { name: 'Keep going' }).click();
  await expect(page.locator('#esc')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/dashboard/);
});

test('the DNS check says what is wrong with a domain', async ({ page }) => {
  await open(page);
  await go(page, 'server');
  await page.locator('[name=domain]').fill('missing.example.invalid');
  await expect(page.locator('#dns')).toContainText('has no DNS record yet', { timeout: 15_000 });
  await expect(page.locator('#rec')).toContainText('missing.example.invalid');
});

test('Community shows what needs Enterprise, Enterprise has nothing locked', async ({ page }) => {
  await open(page);
  await go(page, 'services');
  const community = await page.evaluate(() => document.body.classList.contains('ce'));
  // the input is aria-disabled on Community, a visitor can still click it to see why
  await page.locator('[data-step=services] .op-pick-card', { hasText: 'FTP' }).click({ force: true });
  if (community) {
    await expect(page.locator('[data-step=services] .ad-up')).toContainText('FTP needs Enterprise');
    await expect(page.locator('[name=ftp]')).not.toBeChecked();
  } else {
    await expect(page.locator('[data-step=services] .ad-up')).toBeHidden();
  }
});

test('Finish fits the screen, keeps What next to three and opens the dashboard', async ({ page }) => {
  const saves = await open(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await go(page, 'finish');
  expect(await page.locator('#body').evaluate((b) => b.scrollHeight <= b.clientHeight)).toBeTruthy();
  expect(await page.locator('.ad-next a:visible').count()).toBeLessThanOrEqual(3);
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the dashboard' }).click();
  await expect(page).toHaveURL(/dashboard/);
  expect(saves.at(-1)?.step).toBe('finish');
});
