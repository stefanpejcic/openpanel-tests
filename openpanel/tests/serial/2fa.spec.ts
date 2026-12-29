import { test, expect, type Page } from '@playwright/test';
import { generate } from 'otplib';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { confirmDialog, panelOlderThan, serialAccount, withProjectPage } from '../../helpers';

const { username: USERNAME, password: PASSWORD } = serialAccount();

// left enabled, every login after this spec would stop at the 2FA prompt
test.afterAll(async ({ browser }, testInfo) => {
  await withProjectPage(browser, testInfo, async page => {
    await page.goto('/account/2fa');
    const disable = page.locator('button:has-text("Click to disable 2FA")');
    if (await disable.isVisible()) {
      await disable.click();
      await expect(page.getByText('2FA is currently disabled')).toBeVisible();
    }
    const cancelSetup = page.getByRole('button', { name: 'Cancel setup' });
    if (await cancelSetup.isVisible()) {
      await cancelSetup.click();
      await expect(page.locator('button:has-text("Click to enable 2FA")')).toBeVisible();
    }
  });
});

// what a phone sees: the code with the page around it, a bit out of focus and tilted; null when it can't be read
async function scanLikePhone(page: Page): Promise<string | null> {
  const qr = page.locator('#qrcode');
  await qr.scrollIntoViewIfNeeded();
  const box = (await qr.boundingBox())!;
  const m = 60;
  const x = Math.max(0, box.x - m), y = Math.max(0, box.y - m);
  const shot = await page.screenshot({ clip: { x, y, width: box.x + box.width + m - x, height: box.y + box.height + m - y } });
  const camera = await page.context().newPage();
  try {
    await camera.setContent(`<body style="margin:60px"><img style="filter:blur(1.3px);transform:rotate(7deg)" src="data:image/png;base64,${shot.toString('base64')}">`);
    const png = PNG.sync.read(await camera.screenshot({ scale: 'css' }));
    return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
  } finally {
    await camera.close();
  }
}

// OpenPanel#1519: the code was right but too dense, phones couldn't read it
test('QR code can be scanned in light and dark mode', async ({ page }) => {
  test.skip(await panelOlderThan(page, '2.1.0'), 'the QR code is readable since 2.1.0');
  await page.goto('/account/2fa');
  const cancelSetup = page.getByRole('button', { name: 'Cancel setup' });
  if (!(await cancelSetup.isVisible())) await page.click('button:has-text("Click to enable 2FA")');
  await expect(cancelSetup).toBeVisible();
  const secret = (await page.locator('#initiallyhiddencode').textContent())!.trim();
  // qrcodejs draws on a canvas and then shows it as an image
  await expect(page.locator('#qrcode img')).toBeVisible();
  for (const dark of [false, true]) {
    await page.evaluate(on => document.documentElement.classList.toggle('dark', on), dark);
    const text = await scanLikePhone(page);
    expect(text, `QR code read in ${dark ? 'dark' : 'light'} mode`).not.toBeNull();
    const uri = new URL(text!);
    expect(uri.protocol + '//' + uri.host).toBe('otpauth://totp');
    expect(uri.searchParams.get('secret')).toBe(secret);
    expect(uri.searchParams.get('issuer')).toBeTruthy();
  }
});

// OpenPanel#1533: the dashboard kept offering Enable 2FA with 2FA on. The bug needs an account without the ftp feature,
// the test account has every feature, so this checks the card but passes on 2.1.2 too
async function expectDashboardTwofa(page: Page, enabled: boolean) {
  await page.goto('/dashboard?view=overview');
  const card = page.locator('#dashboard_twofa');
  await expect(card.locator('#dashboard_twofa_content b')).toHaveText(enabled ? 'enabled' : 'disabled');
  await expect(card.getByRole('button', { name: 'Click to disable 2FA' })).toHaveCount(enabled ? 1 : 0);
  await expect(card.getByRole('button', { name: 'Enable 2FA', exact: true })).toHaveCount(enabled ? 0 : 1);
}

// ENABLE
test('enable 2FA', async ({ page }) => {
  await page.goto(`/account/2fa`);
  // a setup an earlier run started and never finished replaces the enable button with Cancel setup
  const cancelSetup = page.getByRole('button', { name: 'Cancel setup' });
  if (await cancelSetup.isVisible()) {
    await cancelSetup.click();
    await page.goto(`/account/2fa`);
  }
  await expect(page.locator('#twofa_code')).not.toBeVisible();
  await expect(page.getByText('2FA is currently disabled')).toBeVisible();
  // the panel caches the status, so the dashboard is opened before the change too
  await expectDashboardTwofa(page, false);
  await page.goto(`/account/2fa`);
  await page.click('button:has-text("Click to enable 2FA")');
  await page.click('#showLink');
  const secretEl = page.locator('#initiallyhiddencode');
  await expect(secretEl).toBeVisible();
  const totpSecret = (await secretEl.textContent())!.trim();
  expect(totpSecret.length).toBeGreaterThan(10);
  console.log('Captured TOTP secret:', totpSecret);
  await page.goto(`/account/2fa`);
  const step2Tab = page.locator('#dashboard-styled-tab');
  if (await step2Tab.isVisible()) {
    await step2Tab.click();
  }
  // fill the 6-digit code BEFORE confirming
  const otpInput = page.getByRole('textbox', {
    name: 'Enter the 6-digit code from your app to confirm',
  });
  await expect(otpInput).toBeVisible();
  await otpInput.fill(await generate({ secret: totpSecret }));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('2FA is currently enabled')).toBeVisible();
  // VERIFY dashboard shows 2FA enabled
  await expectDashboardTwofa(page, true);
  // TEST with incorrect
  await page.goto(`/login`);
  await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME!);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD!);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.locator('#twofa_code')).toBeVisible();
  await page.fill('#twofa_code', '000000');
  await page.click('button[type="submit"]');
  await expect(page.locator('.bg-red-50, .bg-red-500\\/10')).toBeVisible();
  await expect(page.locator('#twofa_code')).toBeVisible();
  // test with correct
  await page.goto(`/login`);
  await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME!);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD!);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.locator('#twofa_code')).toBeVisible();
  const totpToken = await generate({ secret: totpSecret });
  await page.fill('#twofa_code', totpToken);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/.*dashboard/);
});

test('disable 2FA', async ({ page }) => {
  await page.goto(`/account/2fa`);
  await page.click('button:has-text("Click to disable 2FA")');
  await confirmDialog(page);
  await expect(page.getByText('2FA is currently disabled')).toBeVisible();
  // VERIFY dashboard shows 2FA disabled
  await expectDashboardTwofa(page, false);
  await page.goto(`/login`);
  await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME!);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD!);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/.*dashboard/);
});
