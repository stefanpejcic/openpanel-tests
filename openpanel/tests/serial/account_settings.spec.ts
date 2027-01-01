import { test, expect, type Page } from '@playwright/test';
import { AUTH_FILE, AUTH_FILE_MODERN, AUTH_FILE_SERIAL, SERIAL_ACCOUNT, saveLogin, serialAccount } from '../../helpers';

const { username: USERNAME, password: PASSWORD } = serialAccount();

async function login(page: Page, password: string) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/.*dashboard/);
}

async function setPassword(page: Page, password: string, current: string) {
  await page.goto('/account');
  await page.locator('#current_password').fill(current);
  await page.locator('#password').fill(password);
  await page.locator('#confirm_password').fill(password);
  await page.locator('#save-button').click();
  await expect(page.locator('body')).toContainText(/has been changed successfully/i);
}

test('a new email or password needs the current password', async ({ page }) => {
  await page.goto('/account');
  const email = page.locator('#email');
  const before = await email.inputValue();
  const current = page.locator('#current_password');

  // the browser stops an empty one, a save without changes doesn't need it
  await email.fill('someone.else@example.com');
  await page.locator('#save-button').click();
  expect(await current.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);

  // the server refuses a missing and a wrong one
  const csrf = await page.locator('#toAddActive input[name="csrf_token"]').inputValue();
  for (const [password, text] of [['', 'Enter your current password'], ['not-the-password', 'The current password is wrong']]) {
    const r = await page.request.post('/account', { form: { csrf_token: csrf, email: 'someone.else@example.com', password: '', confirm_password: '', current_password: password }, headers: { Referer: page.url() } });
    expect(await r.text()).toContain(text);
  }
  await page.goto('/account');
  await expect(email).toHaveValue(before);
});

test('email address', async ({ page }) => {
  await page.goto('/account');

  const newEmail = `user_${Date.now()}@openpanel.org`;

  const emailInput = page.locator('#email');
  await emailInput.fill(newEmail);
  await page.locator('#current_password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Update' }).click();

  await expect(page.locator('body')).toContainText(/has been changed successfully/i);
  await expect(emailInput).toHaveValue(newEmail);

  console.log(`email changed to: ${newEmail}`);
});




// TODO: username change



test.describe('password', () => {
  // a password change ends every session of the account, so this logs in on its own
  test.use({ storageState: { cookies: [], origins: [] } });

  test('password', async ({ page, browser }) => {
    const newPassword = 'novipassword';

    await login(page, PASSWORD);

    // CHANGE
    await setPassword(page, newPassword, PASSWORD);

    try {
      await page.goto('/files');
      await expect(page).toHaveURL(/.*login/);

      // TEST LOGIN
      await login(page, newPassword);

      console.log(`password changed and login successful`);
    } finally {
      // REVERT, also when the login check failed, or nothing after this can log in
      await page.goto('/account');
      if (/\/login/.test(page.url())) await login(page, newPassword);
      await setPassword(page, PASSWORD, newPassword);

      // the saved logins the other specs start from were ended too, on its own account only the serial one
      if (SERIAL_ACCOUNT) {
        await saveLogin(browser, 'modern', AUTH_FILE_SERIAL, serialAccount());
      } else {
        await saveLogin(browser, 'classic', AUTH_FILE);
        await saveLogin(browser, 'modern', AUTH_FILE_MODERN);
      }
    }
  });
});
