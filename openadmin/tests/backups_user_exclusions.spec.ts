import { test, expect, type Page } from '@playwright/test';

// Backups > User backups > Exclusions: accounts left out of the central backup are saved as a set,
// an account flipped here is flipped back after, the others keep their state

const PANEL_USER = 'testinguser';
const form = (page: Page) => page.locator('form[action="/backups/user/exclusions"]');

// without the #exclusions a save leaves in the URL, going to the same URL with it doesn't load the page again
async function excluded(page: Page): Promise<string[]> {
  await page.goto('/backups/user');
  return form(page).locator('input[name="exclude"]:checked').evaluateAll(els => els.map(e => (e as HTMLInputElement).value).sort());
}

async function save(page: Page, users: string[]) {
  await page.goto('/backups/user');
  const csrf = await form(page).locator('input[name="csrf_token"]').inputValue();
  const body = new URLSearchParams({ csrf_token: csrf });
  for (const u of users) body.append('exclude', u);
  const r = await page.request.post('/backups/user/exclusions', { data: body.toString(), headers: { Referer: page.url(), 'Content-Type': 'application/x-www-form-urlencoded' }, maxRedirects: 0 });
  expect(r.status()).toBeLessThan(400);
}

test('an excluded account is saved and put back', async ({ page }) => {
  await page.goto('/backups/user#exclusions');
  const box = form(page).locator(`#exclude_${PANEL_USER}`);
  test.skip(await box.count() === 0, `${PANEL_USER} isn't listed`);
  const before = await excluded(page);
  const flipped = before.includes(PANEL_USER) ? before.filter(u => u !== PANEL_USER) : [...before, PANEL_USER].sort();
  try {
    // through the form the way the admin does it
    await page.goto('/backups/user#exclusions');
    await box.setChecked(!before.includes(PANEL_USER));
    await form(page).locator('button[type="submit"]').first().click();
    await expect(page.getByText(/^Saved\. \d+ account\(s\) updated\.$/).first()).toBeVisible();
    expect(await excluded(page)).toEqual(flipped);
  } finally {
    await save(page, before);
  }
  expect(await excluded(page)).toEqual(before);
});

test('an unknown account in the list changes nothing', async ({ page }) => {
  const before = await excluded(page);
  await save(page, [...before, 'pw-nobody-has-this']);
  await page.goto('/backups/user');
  await expect(page.getByText(/^(Saved\. 0 account\(s\) updated\.|Failed to update excluded accounts)/).first()).toBeVisible();
  expect(await excluded(page)).toEqual(before);
});
