import { test, expect, type Page } from '@playwright/test';
import net from 'net';

// Emails > Settings: switching POP3 off restarts the mail server without it, so port 110 stops answering,
// switching it back on opens it again, it ends the way it started

const host = new URL(process.env.BASE_URL!).hostname;

// podman's port forward accepts the connection either way, only a running POP3 sends its +OK greeting
function portOpen(port: number, greeting = '+OK'): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.connect(port, host);
    s.setTimeout(5_000, () => { s.destroy(); resolve(false); });
    s.on('data', d => { s.destroy(); resolve(d.toString().startsWith(greeting)); });
    s.on('close', () => resolve(false));
    s.on('error', () => resolve(false));
  });
}

async function setToggle(page: Page, name: string, on: boolean) {
  const box = page.locator(`input[type="checkbox"][name="${name}"]`);
  // the page has no switches while the mail server is still restarting
  await expect(async () => {
    await page.goto('/emails/settings');
    await expect(box, `${name} on /emails/settings`).toBeAttached({ timeout: 3_000 });
  }).toPass({ timeout: 120_000 });
  await box.setChecked(on, { force: true });
  await box.evaluate(el => (el as HTMLInputElement).form!.requestSubmit());
  await expect(page.getByText(/Configuration updated/)).toBeVisible({ timeout: 60_000 });
}

// the setting goes back even when a check above failed, with a bounded wait: the page can be slow while the
// mail server restarts, and an unbounded isChecked() used to burn the whole test timeout and hide the real failure
async function putBack(page: Page, name: string, on: boolean) {
  const box = page.locator(`input[type="checkbox"][name="${name}"]`);
  await expect(async () => {
    await page.goto('/emails/settings');
    await expect(box, `${name} on /emails/settings to put it back`).toBeAttached({ timeout: 3_000 });
  }).toPass({ timeout: 120_000 });
  if (await box.isChecked() !== on) await setToggle(page, name, on);
}

test('POP3 on and off opens and closes port 110', async ({ page }) => {
  // two mail server restarts plus the polls, a slow restart ran past 10 minutes
  test.setTimeout(900_000);
  await page.goto('/emails/settings');
  const box = page.locator('input[type="checkbox"][name="ENABLE_POP3"]');
  test.skip(await box.count() === 0, 'the mail server is not installed');
  const wasOn = await box.isChecked();
  try {
    await setToggle(page, 'ENABLE_POP3', !wasOn);
    await expect.poll(() => portOpen(110), { timeout: 300_000, intervals: [5_000] }).toBe(!wasOn);
    await setToggle(page, 'ENABLE_POP3', wasOn);
    await expect.poll(() => portOpen(110), { timeout: 300_000, intervals: [5_000] }).toBe(wasOn);
  } finally {
    await putBack(page, 'ENABLE_POP3', wasOn);
  }
});

test('IMAP on and off opens and closes port 143', async ({ page }) => {
  // two mail server restarts plus the polls, a slow restart ran past 10 minutes
  test.setTimeout(900_000);
  await page.goto('/emails/settings');
  const box = page.locator('input[type="checkbox"][name="ENABLE_IMAP"]');
  test.skip(await box.count() === 0, 'the mail server is not installed');
  const wasOn = await box.isChecked();
  try {
    await setToggle(page, 'ENABLE_IMAP', !wasOn);
    await expect.poll(() => portOpen(143, '* OK'), { timeout: 240_000, intervals: [5_000] }).toBe(!wasOn);
    await setToggle(page, 'ENABLE_IMAP', wasOn);
    await expect.poll(() => portOpen(143, '* OK'), { timeout: 240_000, intervals: [5_000] }).toBe(wasOn);
  } finally {
    await putBack(page, 'ENABLE_IMAP', wasOn);
  }
});
