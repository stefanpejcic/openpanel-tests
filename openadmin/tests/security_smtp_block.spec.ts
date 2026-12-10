import { test, expect, type Page } from '@playwright/test';

// Security > Firewall: the "Block outgoing mail on port 25" switch flips through csf and ends the way it started

const ON = 'Outgoing port 25 is now blocked for every account. Websites can still send through the mail server, and on ports 465 and 587.';
const OFF = 'Outgoing port 25 is no longer blocked.';

const sw = (page: Page) => page.locator('form[action="/security/firewall/smtp-block"] button[role="switch"]');

async function flip(page: Page): Promise<boolean> {
  const was = (await sw(page).getAttribute('aria-checked')) === 'true';
  await sw(page).click();
  await expect(page).toHaveURL(/\/security\/firewall/, { timeout: 150_000 });
  await expect(page.getByText(was ? OFF : ON).first()).toBeVisible({ timeout: 150_000 });
  await expect(sw(page)).toHaveAttribute('aria-checked', String(!was));
  return !was;
}

test('the port 25 switch blocks and unblocks outgoing mail', async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto('/security/firewall');
  test.skip(await sw(page).count() === 0, 'the port 25 block state is unknown here, csf may be missing');
  await expect(page.locator('#smtp-block-label')).toHaveText('Block outgoing mail on port 25');
  const start = (await sw(page).getAttribute('aria-checked')) === 'true';
  try {
    expect(await flip(page)).toBe(!start);
  } finally {
    await page.goto('/security/firewall');
    if ((await sw(page).getAttribute('aria-checked')) !== String(start)) await flip(page);
  }
  await page.goto('/security/firewall');
  await expect(sw(page)).toHaveAttribute('aria-checked', String(start));
});
