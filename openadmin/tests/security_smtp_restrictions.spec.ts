import { test, expect, type Page } from '@playwright/test';

// Security > SMTP restrictions: the switch blocks and unblocks port 25 through csf, an account can be allowed and removed again, everything ends the way it started

test.describe.configure({ mode: 'serial' });

const ON = 'SMTP restrictions enabled. User accounts can no longer connect to remote mail servers on port 25.';
const OFF = 'SMTP restrictions disabled.';
const PAGE = '/security/smtp-restrictions';

const sw = (page: Page) => page.locator(`form[action="${PAGE}"] button[role="switch"]`);
const allowed = (page: Page) => page.locator('section[aria-labelledby="smtp-allowed"] tbody td:first-child');

async function open(page: Page) {
  await page.goto(PAGE);
  test.skip(await sw(page).count() === 0, 'CSF is not installed here, the page only links to the firewall');
}

async function flip(page: Page): Promise<boolean> {
  const was = (await sw(page).getAttribute('aria-checked')) === 'true';
  await sw(page).click();
  await expect(page).toHaveURL(new RegExp(PAGE), { timeout: 150_000 });
  await expect(page.getByText(was ? OFF : ON).first()).toBeVisible({ timeout: 150_000 });
  await expect(sw(page)).toHaveAttribute('aria-checked', String(!was));
  return !was;
}

test('page shows the switch, how it works and the allowed accounts', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: 'SMTP restrictions', level: 1 })).toBeVisible();
  await expect(page.locator('#smtp-label')).toHaveText('Restrict outgoing SMTP');
  await expect(page.getByRole('heading', { name: 'How it works' })).toBeVisible();
  for (const t of ['Blocked', 'Allowed', 'Not affected']) await expect(page.locator('dt', { hasText: new RegExp(`^${t}$`) })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Allowed accounts' })).toBeVisible();
  await expect(page.locator('#smtp-user')).toBeVisible();
});

test('the switch is no longer on the firewall page', async ({ page }) => {
  await page.goto('/security/firewall');
  await expect(page.locator('form[action="/security/firewall/smtp-block"]')).toHaveCount(0);
});

test('the switch blocks and unblocks outgoing mail', async ({ page }) => {
  test.setTimeout(420_000);
  await open(page);
  const start = (await sw(page).getAttribute('aria-checked')) === 'true';
  try {
    expect(await flip(page)).toBe(!start);
  } finally {
    await page.goto(PAGE);
    if ((await sw(page).getAttribute('aria-checked')) !== String(start)) await flip(page);
  }
  await page.goto(PAGE);
  await expect(sw(page)).toHaveAttribute('aria-checked', String(start));
});

test('an account can be allowed and removed again', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page);
  const before = await allowed(page).allTextContents();
  const user = await page.locator('#smtp-user option').evaluateAll((os, skip) =>
    os.map(o => (o as HTMLOptionElement).value).find(v => v && !skip.includes(v)), before.map(s => s.trim()));
  test.skip(!user, 'no account that is not allowed yet');
  try {
    await page.locator('#smtp-user').selectOption(user!);
    await page.getByRole('button', { name: 'Allow account' }).click();
    await expect(page.getByText(`Account ${user} can now connect to port 25.`).first()).toBeVisible({ timeout: 150_000 });
    await page.goto(PAGE);
    await expect(allowed(page).filter({ hasText: new RegExp(`^${user}$`) })).toHaveCount(1);
  } finally {
    await page.goto(PAGE);
    const row = page.locator('section[aria-labelledby="smtp-allowed"] tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${user}$`) }) });
    if (await row.count()) {
      await row.getByRole('button', { name: 'Remove' }).click();
      await expect(page.getByText(`Account ${user} was removed from the allowed accounts.`).first()).toBeVisible({ timeout: 150_000 });
    }
  }
  await page.goto(PAGE);
  expect((await allowed(page).allTextContents()).map(s => s.trim())).toEqual(before.map(s => s.trim()));
});

test('an invalid account is refused', async ({ page }) => {
  await open(page);
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post(PAGE, { form: { csrf_token: csrf, action: 'allow', user: 'root;id' }, headers: { Referer: page.url() } });
  await page.goto(PAGE);
  await expect(page.getByText('Select a valid account.').first()).toBeVisible();
  await expect(allowed(page).filter({ hasText: 'root;id' })).toHaveCount(0);
});
