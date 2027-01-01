import { test, expect } from '@playwright/test';

test('log viewer page loads with selects', async ({ page }) => {
  await page.goto('/services/logs');
  await expect(page).toHaveURL(/services\/logs/);

  await expect(page.locator('#log-select')).toBeVisible();
  await expect(page.locator('#lines-select')).toBeVisible();
  // the Settings button is gone, the editor is only reached by its URL
  await expect(page.locator('a[href="/services/logs/edit"]')).toHaveCount(0);
  await expect(page.locator('#log-content')).toHaveText('Select a log file to view its content here.');

  console.log('log viewer page loaded with selects');
});

test('selecting a log file loads its content and reveals download/delete buttons', async ({ page }) => {
  await page.goto('/services/logs');

  const select = page.locator('#log-select');
  const options = select.locator('optgroup option');
  const count = await options.count();
  test.skip(count === 0, 'No log files registered to view');

  // a log of a service that isn't installed has no file, then there is nothing to download or empty
  let firstValue = '';
  for (let i = 0; i < count && !firstValue; i++) {
    const value = (await options.nth(i).getAttribute('value'))!;
    const answer = page.waitForResponse(x => /services\/logs\/|log_name=/.test(x.url()) && x.request().resourceType() !== 'document', { timeout: 15_000 });
    await select.selectOption(value);
    if ((await answer).ok()) firstValue = value;
  }
  expect(firstValue, 'no log on the server can be opened').toBeTruthy();

  await expect(page.locator('#log-content')).not.toHaveText('Select a log file to view its content here.', { timeout: 10_000 });
  await expect(page.locator('#download-btn')).toBeVisible();
  await expect(page.locator('#truncate-btn')).toBeVisible();

  console.log(`loaded log content for "${firstValue}", download/delete buttons revealed`);
});

test('lines-select limits the number of fetched log lines via URL params', async ({ page }) => {
  await page.goto('/services/logs');

  const select = page.locator('#log-select');
  const options = select.locator('optgroup option');
  const count = await options.count();
  test.skip(count === 0, 'No log files registered to view');

  const firstValue = await options.first().getAttribute('value');
  await select.selectOption(firstValue!);
  await page.locator('#lines-select').selectOption('20');

  await expect(page).toHaveURL(/lines=20/);
  console.log('lines select updated URL with lines=20');
});

test('edit log paths page validates JSON before submitting', async ({ page }) => {
  await page.goto('/services/logs/edit');
  await expect(page).toHaveURL(/services\/logs\/edit/);

  const textarea = page.locator('textarea[name="data"]');
  await expect(textarea).toBeVisible();
  const original = await textarea.inputValue();

  // submit invalid JSON, should be rejected client-side and stay on the page
  await textarea.fill('{not valid json');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/services\/logs\/edit/);
  await expect(textarea).toHaveValue('{not valid json');

  // restore original content without saving invalid data
  await textarea.fill(original);

  console.log('edit log paths rejected invalid JSON client-side');
});

// a log added on the settings page is offered in the viewer and loads, the original list goes back after
// truncate isn't exercised, it would empty a real log on the server
test('a log added in the log settings shows up in the viewer', async ({ page }) => {
  await page.goto('/services/logs/edit');
  const field = page.locator('textarea[name="data"]');
  const original = await field.inputValue();
  const list = JSON.parse(original);
  const label = `PW log ${Date.now() % 100000}`;
  const save = async (text: string) => {
    await page.goto('/services/logs/edit');
    await page.locator('textarea[name="data"]').fill(text);
    await page.locator('form button[type="submit"]').last().click();
    await expect(page.getByText('Config file updated successfully.')).toBeVisible();
  };
  try {
    await save(JSON.stringify({ ...list, [label]: '/var/log/openpanel/admin/access.log' }, null, 2));
    await page.goto('/services/logs');
    await page.locator('#log-select').selectOption(label);
    await expect(page.locator('#log-content')).not.toHaveText('Select a log file to view its content here.', { timeout: 15_000 });
  } finally {
    await save(original);
  }
  await page.goto('/services/logs');
  await expect(page.locator(`#log-select option[value="${label}"]`)).toHaveCount(0);
});
