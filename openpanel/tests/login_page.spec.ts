import { test, expect } from '@playwright/test';

// the login page without logging in, the shared session isn't touched
test.use({ storageState: { cookies: [], origins: [] }, colorScheme: 'light' });

test('the theme button changes the page and is remembered', async ({ page }) => {
  await page.goto('/login');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await page.locator('#theme-btn').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
});

test('the form is whole when coming from OpenAdmin', async ({ page }) => {
  await page.goto('/login#from-admin');
  await expect(page).not.toHaveURL(/#from-admin/);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.login-box h1, .login-box form > *, #theme-btn')].every(e => getComputedStyle(e).opacity === '1'))).toBe(true);
  await expect(page.getByRole('textbox', { name: 'Username' })).toBeEditable();
});

// a visitor without a passkey must not be bothered with a prompt
test('the login page asks for a passkey only after the button', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', r => { if (r.url().includes('/login/passkey/')) asked.push(r.url()); });
  await page.addInitScript(() => {
    (window as any).prompts = 0;
    if (navigator.credentials) navigator.credentials.get = () => { (window as any).prompts++; return Promise.reject(new Error('no passkey')); };
  });
  await page.goto('/login');
  await page.locator('#username').click();
  await page.locator('#password').click();
  await page.waitForTimeout(1000);
  expect(asked).toEqual([]);
  expect(await page.evaluate(() => (window as any).prompts)).toBe(0);
  await page.locator('#passkey-login-btn').click();
  await expect.poll(() => page.evaluate(() => (window as any).prompts)).toBe(1);
});
