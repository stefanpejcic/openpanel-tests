import { test, expect, type Page } from '@playwright/test';

// Account > Privacy: a user can leave their account out of the usage stats

test.describe.configure({ mode: 'serial' });

const counted = (page: Page) => page.getByRole('switch', { name: 'Include my account' });

async function save(page: Page, on: boolean) {
  await counted(page).setChecked(on);
  await page.locator('form[action="/account/privacy"] button[type="submit"]').click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/account/privacy');
  test.skip(!/\/account\/privacy/.test(page.url()), 'usage stats are off on this server');
});

test('an account can be left out and added again', async ({ page }) => {
  const was = await counted(page).isChecked();
  try {
    if (!was) await save(page, true);
    await save(page, false);
    await expect(page.getByText('Your account is no longer included in usage stats.')).toBeVisible();
    await page.reload();
    await expect(counted(page)).not.toBeChecked();

    await save(page, true);
    await expect(page.getByText('Your account is included in usage stats.')).toBeVisible();
    await page.reload();
    await expect(counted(page)).toBeChecked();
  } finally {
    await page.goto('/account/privacy');
    if ((await counted(page).isChecked()) !== was) await save(page, was);
  }
});

test('the choice is in the activity log', async ({ page }) => {
  await page.goto('/account/activity?search=usage+stats');
  await expect(page.getByText(/opted (out of|in to) usage stats/).first()).toBeVisible();
});
