import { test, expect } from '@playwright/test';

test('timezone page loads with current timezone and select options', async ({ page }) => {
  await page.goto('/server/timezone');
  await expect(page).toHaveURL(/server\/timezone/);

  await expect(page.getByText('Current timezone:')).toBeVisible();

  // the list is behind the map and the search
  await expect(page.getByRole('img', { name: /World map/ }).locator('path').first()).toBeAttached();
  const select = page.locator('#timezone');
  const optionCount = await select.locator('option').count();
  expect(optionCount).toBeGreaterThan(100); // pytz.all_timezones has 400+ entries

  console.log(`timezone page loaded with ${optionCount} timezone options`);
});

test('a city that is typed or clicked on the map is picked', async ({ page }) => {
  await page.goto('/server/timezone');
  const select = page.locator('#timezone');
  const find = page.getByLabel('Find a timezone');
  await find.fill('tbilisi');
  await page.locator('.tz-find ul li', { hasText: 'Tbilisi' }).first().click();
  await expect(select).toHaveValue('Asia/Tbilisi');
  await find.fill('zzznomatch');
  await expect(page.getByText('No timezone matches')).toBeVisible();
  await find.fill('');

  // the far right of the map is never the same zone
  const map = page.getByRole('img', { name: /World map/ });
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.75);
  await expect(select).not.toHaveValue('Asia/Tbilisi');
});

test('change timezone updates host setting and can be reverted', async ({ page }) => {
  await page.goto('/server/timezone');

  const select = page.locator('#timezone');
  const original = await select.inputValue();
  const target = original === 'Europe/Belgrade' ? 'Etc/Greenwich' : 'Europe/Belgrade';

  await select.selectOption(target);
  await page.getByRole('button', { name: 'Change Timezone' }).click();

  // route redirects back to GET with no flash message (known issue), so verify via the select value
  await expect(page).toHaveURL(/server\/timezone/);
  await expect(page.locator('#timezone')).toHaveValue(target);
  await expect(page.getByText(`Current timezone:`)).toContainText(target);

  // revert to original timezone
  await page.locator('#timezone').selectOption(original);
  await page.getByRole('button', { name: 'Change Timezone' }).click();
  await expect(page.locator('#timezone')).toHaveValue(original);

  console.log(`timezone changed ${original} -> ${target} -> ${original}`);
});
