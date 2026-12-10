import { test, expect } from '@playwright/test';

// forms marked data-warn-unsaved get the "You have unsaved changes." bar: Discard reloads the saved values,
// its Save changes submits the form, a search box doesn't count as a change. Checked on Settings > Updates.

const bar = (page) => page.getByRole('status').filter({ hasText: 'You have unsaved changes.' });

test('the bar shows on a change, Discard puts the saved value back', async ({ page }) => {
  await page.goto('/settings/updates');
  const select = page.locator('select[name="preference"]');
  const original = await select.inputValue();
  await expect(bar(page)).toHaveCount(0);

  const other = (await select.locator('option').evaluateAll(o => o.map(x => (x as HTMLOptionElement).value))).find(v => v !== original)!;
  await select.selectOption(other);
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'Discard' })).toBeVisible();

  await bar(page).getByRole('button', { name: 'Discard' }).click();
  await page.waitForLoadState('load');
  await expect(select).toHaveValue(original);
  await expect(bar(page)).toHaveCount(0);
});

test('Save changes on the bar submits the form', async ({ page }) => {
  await page.goto('/settings/updates');
  const select = page.locator('select[name="preference"]');
  const original = await select.inputValue();
  const other = (await select.locator('option').evaluateAll(o => o.map(x => (x as HTMLOptionElement).value))).find(v => v !== original)!;
  try {
    await select.selectOption(other);
    await bar(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/saved successfully/i)).toBeVisible();
    await page.reload();
    await expect(select).toHaveValue(other);
    await expect(bar(page)).toHaveCount(0);
  } finally {
    await page.goto('/settings/updates');
    if (await select.inputValue() !== original) {
      await select.selectOption(original);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText(/saved successfully/i)).toBeVisible();
    }
  }
});

test('leaving with unsaved changes asks first', async ({ page }) => {
  await page.goto('/settings/updates');
  const select = page.locator('select[name="preference"]');
  const original = await select.inputValue();
  const other = (await select.locator('option').evaluateAll(o => o.map(x => (x as HTMLOptionElement).value))).find(v => v !== original)!;
  // chromium only asks on leave after a real user gesture, selectOption alone isn't one
  await page.locator('h1').first().click();
  await select.selectOption(other);
  await expect(bar(page)).toBeVisible();
  const asked = new Promise<string>(resolve => page.once('dialog', d => { resolve(d.type()); d.accept(); }));
  await page.goto('/dashboard');
  expect(await asked).toBe('beforeunload');
  await expect(page).toHaveURL(/\/dashboard/);
});

test('typing in a search box doesn\'t count as a change', async ({ page }) => {
  await page.goto('/features/default');
  await page.locator('#tour-features-search').fill('mail');
  await expect(bar(page)).toHaveCount(0);
});
