import fs from 'fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { bulkRun, bulkSelect, bulkSelectAllAndClear, ensureDomains } from '../helpers';

// ─── Config ──────────────────────────────────────────────────────────────────

// mail settings don't change what the site serves, so it shares a domain with other specs
const DOMAIN = 'shared.tests.openpanel.org';
const EMAILS = ['test1', 'test2'];
const PASSWORD = 'Password123_';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function getEmailCount(page: Page): Promise<number> {
  const text = await page.locator('#plan_tile_emails dd').textContent();
  if (!text) throw new Error('Cannot read email count');
  const match = text.match(/(\d+)\s*\//);
  if (!match) throw new Error(`Cannot parse email count from: ${text}`);
  return parseInt(match[1], 10);
}

async function createEmail(page: Page, username: string, password = PASSWORD) {
  await page.goto('/emails/new');
  await expect(page).toHaveURL(/emails\/new/);

  // pick the suite's own domain, the account has others and index 1 was whichever sorted second
  const domainSelect = page.locator('select[name="domain"]');
  await expect(domainSelect).toBeVisible();
  await domainSelect.selectOption({ label: DOMAIN });

  await page.getByRole('textbox', { name: /username/i }).fill(username);

  // Password field — page auto-generates one; overwrite it
  const passwordField = page.locator('input[name="password"]');
  await passwordField.fill(password);

  await page.getByRole('button', { name: /create email/i }).click();
  await expect(page.locator('#emailCreated')).toContainText(`${username}@`, { timeout: 15000 });
  console.log(`Created: ${username}@${DOMAIN}`);
}

async function expectEmailInTable(page: Page, username: string) {
  await page.goto('/emails');
  const row = page.locator('#email-accounts').getByText(new RegExp(`${username}@`));
  await expect(row).toBeVisible();
}

async function expectEmailNotInTable(page: Page, username: string) {
  await page.goto('/emails');
  await expect(page.locator('#email-accounts').getByText(new RegExp(`${username}@`))).toHaveCount(0);
}

async function deleteEmail(page: Page, username: string, deleteEmails = false) {
  const address = `${username}@${DOMAIN}`;
  await page.goto(`/emails/delete/${address}`);
  await expect(page).toHaveURL(/emails\/delete/);
  // off by default, the stored emails are kept unless it's ticked
  const keep = page.locator('#delete_emails');
  await expect(keep).not.toBeChecked();
  if (deleteEmails) await keep.check();
  await page.getByRole('button', { name: /confirm delete/i }).click();
  await expect(page).toHaveURL(/\/emails$/, { timeout: 10000 });
  console.log(`Deleted: ${address}`);
}

// ─── Accounts list ───────────────────────────────────────────────────────────

async function openWebmail(page: Page, button: Locator): Promise<Page> {
  const popupPromise = page.waitForEvent('popup');
  await button.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('load');
  expect(popup.url()).toBeTruthy();
  await popup.waitForSelector('#mailboxlist', { timeout: 20_000 });
  return popup;
}

// fills a new message and clicks Send, the caller checks what webmail answers
async function composeAndSend(popup: Page, to: string, subject: string) {
  // roundcube's first compose load can be slow, more so while other workers keep the server busy, so click again until it opens
  await expect(async () => {
    if (!(await popup.locator('#compose-subject').isVisible())) {
      await popup.locator('a.compose, button.compose').first().click();
    }
    await expect(popup.locator('#compose-subject')).toBeVisible({ timeout: 30_000 });
  }).toPass({ timeout: 90_000 });

  // the visible token widget input, else the hidden textarea
  const toInput = popup.locator('.token-input input, #compose-to .token-input, #compose_to .recipient input').first();
  if (await toInput.isVisible().catch(() => false)) {
    await toInput.fill(to);
    await popup.keyboard.press('Enter');
  } else {
    await popup.locator('#_to').scrollIntoViewIfNeeded();
    await popup.locator('#_to').pressSequentially(to, { delay: 50 });
    await popup.keyboard.press('Enter');
  }

  await popup.locator('#compose-subject').fill(subject);

  const bodyText = 'Automated Playwright send/receive test.';
  const tinyFrame = popup.frameLocator('#composebody_ifr');
  if (await tinyFrame.locator('body').isVisible().catch(() => false)) {
    await tinyFrame.locator('body').fill(bodyText);
  } else {
    await popup.locator('#composebody').fill(bodyText);
  }

  await popup.locator('button.btn-primary.send').click();
}

async function setOutgoing(page: Page, address: string, value: 'suspend' | 'allow') {
  await page.goto(`/emails/edit/${address}`);
  // a form without changes isn't sent
  if (await page.locator(`#${value}_outgoing`).isChecked()) return;
  await page.locator(`#${value}_outgoing`).check();
  await page.getByRole('button', { name: /update email settings/i }).click();
  await expect(page.locator('#alert-1')).toContainText(/settings saved for email/i, { timeout: 15_000 });
  await page.goto(`/emails/edit/${address}`);
  await expect(page.locator(`#${value}_outgoing`)).toBeChecked();
}

test('emails accounts page loads and shows table', async ({ page }) => {
  await page.goto('/emails');
  await expect(page).toHaveURL(/\/emails$/);
  await expect(page.getByRole('heading', { name: /emails/i })).toBeVisible();

  // Either has the table or the empty-state CTA
  const table    = page.locator('#email-accounts');
  const emptyMsg = page.getByText(/no emails yet/i);
  const hasTable = await table.isVisible().catch(() => false);
  const isEmpty  = await emptyMsg.isVisible().catch(() => false);
  expect(hasTable || isEmpty).toBe(true);
});

test('emails accounts new-email button links to /emails/new', async ({ page }) => {
  await page.goto('/emails');
  const newBtn = page.locator('a[href="/emails/new"]').first();
  await expect(newBtn).toBeVisible();
});

test('export in the bulk actions downloads only the selected account', async ({ page }) => {
  await page.goto('/emails');
  const box = page.locator('#email-accounts tbody input.bulk-select-box').first();
  test.skip(!(await box.isVisible()), 'no email accounts');
  await box.check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-bulk-action="export"]').click(),
  ]);
  const csv = fs.readFileSync((await download.path())!, 'utf8').trim().split('\n');
  expect(csv).toHaveLength(2);
  expect(csv[1].split(',')[0]).toBe(await box.inputValue());
});

// ─── Create ──────────────────────────────────────────────────────────────────

test('create email new page loads', async ({ page }) => {
  await page.goto('/emails/new');
  await expect(page).toHaveURL(/emails\/new/);
  await expect(page.getByRole('heading', { name: /create an email/i })).toBeVisible();

  // Required fields present
  await expect(page.locator('select[name="domain"]')).toBeVisible();
  await expect(page.locator('input[name="username"]')).toBeVisible();
  await expect(page.locator('input[name="password"]')).toBeVisible();
  await expect(page.locator('input[name="gb"]')).toBeVisible();
  await expect(page.locator('select[name="format"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /create email/i })).toBeVisible();
});

test('create email password generate button fills field', async ({ page }) => {
  await page.goto('/emails/new');
  const passwordField = page.locator('input[name="password"]');
  const before = await passwordField.inputValue();
  await page.locator('#generatePassword').click();
  const after = await passwordField.inputValue();
  expect(after).not.toBe('');
  expect(after.length).toBeGreaterThanOrEqual(8);
});

test('create email toggle password visibility', async ({ page }) => {
  await page.goto('/emails/new');
  const passwordField = page.locator('input[name="password"]');
  // Page JS sets it to text on load; toggle to password
  await page.locator('#togglePassword').click();
  await expect(passwordField).toHaveAttribute('type', 'password');
  await page.locator('#togglePassword').click();
  await expect(passwordField).toHaveAttribute('type', 'text');
});

test('create emails and verify dashboard count', async ({ page }) => {
  await page.goto('/dashboard');
  const initialCount = await getEmailCount(page);
  let expected = initialCount;

  for (const username of EMAILS) {
    await createEmail(page, username);
    await expectEmailInTable(page, username);
    expected++;
    await expect.poll(async () => {
      await page.goto('/dashboard');
      return getEmailCount(page);
    }, { timeout: 15000 }).toBe(expected);
  }
});


test('emails accounts search filters rows', async ({ page }) => {
  await page.goto('/emails');

  const rows = page.locator('#email-accounts tbody tr[x-show]');
  if (await rows.count() === 0) { test.skip(); return; }

  const search = page
    .getByRole('region', { name: 'Emails Header' })
    .getByRole('searchbox', { name: 'Search' });

  await search.fill('zzz_nomatch_xyz');
  await expect(rows).toHaveCount(await rows.count()); // rows stay in DOM, x-show hides them
  for (const row of await rows.all()) {
    await expect(row).toBeHidden();
  }

  await search.fill('');
  await expect(rows.first()).toBeVisible();
});


// ─── Edit / single account ───────────────────────────────────────────────────

test('edit email page loads for existing account', async ({ page }) => {
  // Ensure at least one email exists
  await page.goto('/emails');
  const firstRow = page.locator('#email-accounts tbody tr').first();
  const hasRows = await firstRow.isVisible().catch(() => false);
  if (!hasRows) { test.skip(); return; }

  const manageLink = firstRow.locator('a[href*="/emails/edit/"]');
  const href = await manageLink.getAttribute('href');
  await page.goto(href!);
  await expect(page).toHaveURL(/emails\/edit\/.+@/);

  await expect(page.getByRole('heading', { name: /edit email account/i })).toBeVisible();
  await expect(page.locator('input[name="gb"]')).toBeVisible();
  await expect(page.locator('select[name="format"]')).toBeVisible();
  await expect(page.locator('#suspend_incoming')).toBeVisible();
  await expect(page.locator('#suspend_outgoing')).toBeVisible();
  await expect(page.locator('#email_password')).toBeVisible();
  await expect(page.getByRole('button', { name: /update email settings/i })).toBeVisible();
});

test('edit email — suspend incoming', async ({ page }) => {
  for (const username of EMAILS) {
    const address = `${username}@${DOMAIN}`;
    await page.goto(`/emails/edit/${address}`);
    await expect(page).toHaveURL(/emails\/edit/);

    await page.locator('#suspend_incoming').check();
    await page.getByRole('button', { name: /update email settings/i }).click();

    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);
  }
});

test('edit email — suspend outgoing', async ({ page }) => {
  for (const username of EMAILS) {
    const address = `${username}@${DOMAIN}`;
    await page.goto(`/emails/edit/${address}`);
    await expect(page).toHaveURL(/emails\/edit/);

    await page.locator('#suspend_outgoing').check();
    await page.getByRole('button', { name: /update email settings/i }).click();

    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);
  }
});

// the page said Suspend while mail still went out over 587, so this sends one for real
test('edit email — suspended outgoing mail is refused by the mail server', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const address = `${EMAILS[0]}@${DOMAIN}`;
  await setOutgoing(page, address, 'suspend');
  try {
    await page.goto('/emails');
    const popup = await openWebmail(page, page.locator(`table a[href$="/webmail/${address}"]`).first());
    await composeAndSend(popup, address, `Playwright suspended ${Date.now()}`);

    // the message goes away after a few seconds, the handle keeps its text
    const answer = await popup.waitForSelector(
      '#messagestack .confirmation, div.notice.confirmation, #messagestack .error, #messagestack .alert-danger', { timeout: 30_000 });
    expect(await answer.textContent(), 'webmail\'s answer for a suspended account').toMatch(/smtp|access denied/i);
    await popup.close();
  } finally {
    await setOutgoing(page, address, 'allow');
  }
});

test('edit email — restore allow incoming and outgoing', async ({ page }) => {
  for (const username of EMAILS) {
    const address = `${username}@${DOMAIN}`;
    await page.goto(`/emails/edit/${address}`);

    await page.locator('#allow_incoming').check();
    await page.locator('#allow_outgoing').check();
    await page.getByRole('button', { name: /update email settings/i }).click();

    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);
  }
});

test('edit email — change password via generate button', async ({ page }) => {
  for (const username of EMAILS) {
    const address = `${username}@${DOMAIN}`;
    await page.goto(`/emails/edit/${address}`);

    await page.locator('#generatePassword').click();
    const newPass = await page.locator('#email_password').inputValue();
    expect(newPass.length).toBeGreaterThanOrEqual(8);

    await page.getByRole('button', { name: /update email settings/i }).click();
    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);
  }
});

test('edit email — manual password change', async ({ page }) => {
  for (const username of EMAILS) {
    const address = `${username}@${DOMAIN}`;
    await page.goto(`/emails/edit/${address}`);

    await page.locator('#email_password').fill('NewPass_9876');
    await page.getByRole('button', { name: /update email settings/i }).click();
    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);
  }
});

test('edit email — delete button links to delete page', async ({ page }) => {
  await page.goto('/emails');
  const firstManage = page.locator('a[href*="/emails/edit/"]').first();
  const hasLink = await firstManage.isVisible().catch(() => false);
  if (!hasLink) { test.skip(); return; }

  const href = await firstManage.getAttribute('href');
  await page.goto(href!);

  const deleteLink = page.locator(`a[href*="/emails/delete/"]`);
  await expect(deleteLink).toBeVisible();
  const deleteHref = await deleteLink.getAttribute('href');
  expect(deleteHref).toMatch(/\/emails\/delete\/.+@/);
});


// ─── Email quota ──────────────────────────────────────────────────────────────


test.describe.serial('email quota', () => {
  const username = 'quota-test';
  const address = `${username}@${DOMAIN}`;

  async function getQuotaCell(page: Page) {
    await page.goto('/emails');

    const row = page
      .locator('#email-accounts tbody tr')
      .filter({ hasText: address });

    await expect(row).toBeVisible({ timeout: 15000 });

    return row.locator('td[data-sort-col="quota"]');
  }

  test('create email with 512 MiB quota and verify it in the table', async ({ page }) => {
    await page.goto('/emails');

    // Remove leftover account from previous runs
    const existingRow = page
      .locator('#email-accounts tbody tr')
      .filter({ hasText: address });

    if (await existingRow.count()) {
      await deleteEmail(page, username);
    }

    await page.goto('/emails/new');

    const domainSelect = page.locator('select[name="domain"]');
    await expect(domainSelect).toBeVisible();
    await domainSelect.selectOption(DOMAIN);

    await page.locator('input[name="username"]').fill(username);
    await page.locator('input[name="password"]').fill(PASSWORD);

    // Select MiB from the new dropdown
    const quotaInput = page.locator('input[name="gb"]');
    const quotaFormat = page.locator('select[name="format"]');

    await quotaFormat.selectOption({ label: 'MiB' });
    await expect(quotaFormat).toHaveValue('M');

    await quotaInput.fill('512');
    await expect(quotaInput).toHaveValue('512');

    await page.getByRole('button', {
      name: /create email/i,
    }).click();

    await expect(page.locator('#emailCreated')).toContainText(`${username}@`, { timeout: 15000 });

    // Mailserver may take time to update the quota
    await expect(async () => {
      const quotaCell = await getQuotaCell(page);

      await expect(quotaCell).toContainText(
        /\/\s*512(?:\.0)?M\s*\)/i,
        { timeout: 2000 }
      );
    }).toPass({
      timeout: 60000,
      intervals: [5000],
    });
  });

  test('change email quota to unlimited and verify it in the table', async ({ page }) => {
    await page.goto(`/emails/edit/${address}`);
    await expect(page).toHaveURL(/emails\/edit/);

    // a plan with an email quota limit gives its max instead of unlimited
    const limit = (await page.locator('body').innerText()).match(/Maximum allowed:\s*([\d.]+)\s*([BKMGT])/i);
    const expected = limit
      ? new RegExp(`\\/\\s*${Number(limit[1])}(?:\\.0)?${limit[2].toUpperCase()}\\s*\\)`, 'i')
      : /\/\s*~\s*\)/;

    const quotaInput = page.locator('input[name="gb"]');
    const quotaFormat = page.locator('select[name="format"]');

    // Select GiB from dropdown
    await quotaFormat.selectOption({ label: 'GiB' });
    await expect(quotaFormat).toHaveValue('G');

    // 0 means unlimited
    await quotaInput.fill('0');
    await expect(quotaInput).toHaveValue('0');

    await page.getByRole('button', {
      name: /update email settings/i,
    }).click();

    const alert = page.locator('#alert-1');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/settings saved for email/i);

    // Unlimited is displayed as: ( 5.0K / ~ ) [0%]
    await expect(async () => {
      const quotaCell = await getQuotaCell(page);

      await expect(quotaCell).toContainText(expected, { timeout: 2000 });
    }).toPass({
      timeout: 60000,
      intervals: [5000],
    });
  });


test('clamp email quota above plan limit', async ({ page }) => {
  await page.goto(`/emails/edit/${address}`);
  await expect(page).toHaveURL(/emails\/edit/);

  // the plan's limit is printed under the field, nothing to clamp on an unlimited plan
  const limitText = await page.locator('body').innerText();
  const m = limitText.match(/Maximum allowed:\s*([\d.]+)\s*([BKMGT])/i);
  test.skip(!m, 'plan has no email quota limit');
  const max = Number(m![1]);
  const unit = m![2].toUpperCase();

  const quotaInput = page.locator('input[name="gb"]');
  const quotaFormat = page.locator('select[name="format"]');
  await quotaFormat.selectOption(unit === 'K' ? 'k' : unit);

  // bypass the frontend check and ask for more than the plan allows
  const over = String(max + 1);
  await quotaInput.evaluate((input: HTMLInputElement, v: string) => { input.value = v; }, over);
  await expect(quotaInput).toHaveValue(over);

  await page.getByRole('button', {
    name: /update email settings/i,
  }).click();

  const shown = (n: number) => new RegExp(`\\/\\s*${n}(?:\\.0)?${unit}\\s*\\)`, 'i');
  await expect(async () => {
    const quotaCell = await getQuotaCell(page);
    await expect(quotaCell).toContainText(shown(max), { timeout: 2000 });
    await expect(quotaCell).not.toContainText(shown(max + 1));
  }).toPass({
    timeout: 60000,
    intervals: [5000],
  });
});

});

// ─── Connect Devices / Info ───────────────────────────────────────────────────

test('connect devices page loads for an email', async ({ page }) => {
  await page.goto('/emails');
  const infoLink = page.locator('a[href*="/emails/info/"]').first();
  const hasLink = await infoLink.isVisible().catch(() => false);
  if (!hasLink) { test.skip(); return; }

  const href = await infoLink.getAttribute('href');
  await page.goto(href!);
  await expect(page).toHaveURL(/emails\/info\/.+@/);
  await expect(page.getByRole('heading', { name: /connect devices/i })).toBeVisible();

  // same connection block as after creating an account: sign in, IMAP and SMTP cards, setting downloads
  const block = page.locator('#emailCreated');
  await expect(block).toBeVisible();
  await expect(block.getByText(/incoming \(imap\)/i)).toBeVisible();
  await expect(block.getByText(/outgoing \(smtp\)/i)).toBeVisible();
  await expect(block.getByText(/^server$/i)).toHaveCount(2);
  await expect(block.getByText(/^port$/i)).toHaveCount(2);
  await expect(block.getByRole('link', { name: /thunderbird/i })).toBeVisible();
});

test('connect devices back button goes to /emails', async ({ page }) => {
  await page.goto('/emails');
  const infoLink = page.locator('a[href*="/emails/info/"]').first();
  const hasLink = await infoLink.isVisible().catch(() => false);
  if (!hasLink) { test.skip(); return; }

  await page.goto((await infoLink.getAttribute('href'))!);
  await page.getByRole('link', { name: /back to emails/i }).click();
  await expect(page).toHaveURL(/\/emails$/);
});

// ─── Webmail autologin ────────────────────────────────────────────────────────

test('webmail autologin and send/receive', async ({ page }) => {
  test.setTimeout(4 * 60_000);

  await page.goto('/emails');
  const webmailBtn = page.locator('table a[href*="/webmail/"]').first();
  const hasBtn = await webmailBtn.isVisible().catch(() => false);
  if (!hasBtn) { test.skip(); return; }

  const emailAddress = await webmailBtn.getAttribute('href').then(h => h!.split('/webmail/')[1]);
  expect(emailAddress).toBeTruthy();

  const popup = await openWebmail(page, webmailBtn);
  const subject = `Playwright self-send ${Date.now()}`;
  await composeAndSend(popup, emailAddress!, subject);
  await popup.waitForSelector('#messagestack .confirmation, div.notice.confirmation', {
    timeout: 15_000,
  });

  // --- Sent folder ---
  await popup.locator('#mailboxlist a[rel="sent"], #mailboxlist .sent a').first().click();
  await popup.waitForLoadState('networkidle');
  // a new mailbox already holds a welcome message, so look for this one's row
  await expect(popup.locator('#messagelist tbody tr').filter({ hasText: subject })).toBeVisible({ timeout: 10_000 });
  
  // --- Inbox ---
  await popup.locator('#mailboxlist a[rel="inbox"], #mailboxlist .inbox a').first().click();
  await popup.waitForLoadState('networkidle');
  
  await expect.poll(
    async () => {
      await popup.reload();
      await popup.waitForLoadState('networkidle');
      return popup.locator('#messagelist tbody tr').filter({ hasText: subject }).count();
    },
    { timeout: 60_000, intervals: [5_000] },
  ).toBeGreaterThan(0);

  await popup.close();
});

// ─── Filters ─────────────────────────────────────────────────────────────────

test('email filters selector page loads', async ({ page }) => {
  await page.goto('/emails/filter');
  await expect(page).toHaveURL(/emails\/filter/);
  await expect(page.getByRole('heading', { name: /email filters/i })).toBeVisible();
  await expect(page.locator('select')).toBeVisible();
});

test('email filters selector navigates to email filter page', async ({ page }) => {
  await page.goto('/emails/filter');

  const select = page.locator('select');
  const options = await select.locator('option').all();
  const emailOptions = options.filter(async o => (await o.getAttribute('value') || '').includes('@'));

  // Find first option with an email value
  let emailValue: string | null = null;
  for (const opt of options) {
    const val = await opt.getAttribute('value');
    if (val && val.includes('@')) { emailValue = val; break; }
  }

  if (!emailValue) { test.skip(); return; }

  await select.selectOption(emailValue);
  await expect(page).toHaveURL(new RegExp(`emails/filter/${emailValue.replace('+', '\\+')}`));
});

test('email filter GUI page loads for email', async ({ page }) => {
  await page.goto('/emails');
  const firstRow = page.locator('#email-accounts tbody tr').first();
  if (!await firstRow.isVisible().catch(() => false)) { test.skip(); return; }

  const address = await firstRow.locator('td').first().textContent();
  if (!address?.includes('@')) { test.skip(); return; }

  const email = address.trim();
  await page.goto(`/emails/filter/${email}/gui`);
  await expect(page.getByRole('heading', { name: /email filters/i })).toBeVisible();
  await expect(page.getByText(/sieve filters for/i)).toBeVisible();

  // Add filter button present
  await expect(page.getByRole('button', { name: /add filter/i })).toBeVisible();
});

test('email filter — add a filter rule in GUI mode', async ({ page }) => {
  await page.goto('/emails');

  const firstRow = page.locator('#email-accounts tbody tr').first();

  if (!(await firstRow.isVisible().catch(() => false))) {
    test.skip();
    return;
  }

  const email = (await firstRow.locator('td').first().textContent())?.trim();

  if (!email?.includes('@')) {
    test.skip();
    return;
  }

  await page.goto(`/emails/filter/${encodeURIComponent(email)}/gui`);

  const filterNameInputs = page.getByPlaceholder('Filter name…');
  const existingFilterCount = await filterNameInputs.count();

  await page.getByRole('button', { name: /^add filter$/i }).click();

  // Wait until Alpine adds one new rendered filter.
  await expect(filterNameInputs).toHaveCount(existingFilterCount + 1);

  const nameInput = filterNameInputs.nth(existingFilterCount);
  await expect(nameInput).toBeVisible();

  await nameInput.fill('Test Filter');
  await expect(nameInput).toHaveValue('Test Filter');
});

test('email filter raw mode shows textarea', async ({ page }) => {
  await page.goto('/emails');
  const firstRow = page.locator('#email-accounts tbody tr').first();
  if (!await firstRow.isVisible().catch(() => false)) { test.skip(); return; }
  const email = (await firstRow.locator('td').first().textContent())?.trim();
  if (!email?.includes('@')) { test.skip(); return; }
  await page.goto(`/emails/filter/${email}/raw`);
  const textarea = page.locator('#raw_content');
  await expect(textarea).toBeVisible();
  await expect(page.getByRole('button', { name: /save file/i })).toBeVisible();
});

// ─── Import ───────────────────────────────────────────────────────────────────

test('import emails page loads', async ({ page }) => {
  await page.goto('/emails/import');
  await expect(page).toHaveURL(/emails\/import/);
  await expect(page.getByRole('heading', { name: /import emails/i })).toBeVisible();
  await expect(page.locator('input[type="file"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /upload/i })).toBeVisible();
});

test('import emails file input accepts csv and xlsx only', async ({ page }) => {
  await page.goto('/emails/import');
  const input = page.locator('input[type="file"]');
  const accept = await input.getAttribute('accept');
  expect(accept).toContain('.csv');
  expect(accept).toContain('.xls');
});

test('import emails back button links to /emails', async ({ page }) => {
  await page.goto('/emails/import');
  const backLink = page.getByRole('link', { name: /back to emails/i });
  await expect(backLink).toBeVisible();
  await backLink.click();
  await expect(page).toHaveURL(/\/emails$/);
});

// ─── Export ───────────────────────────────────────────────────────────────────

test('export emails returns a CSV download', async ({ page }) => {
  await page.goto('/emails');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => { window.location.href = '/emails/export'; }),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
});

// ─── Aliases ─────────────────────────────────────────────────────────────────

test('aliases list page loads', async ({ page }) => {
  await page.goto('/emails/aliases');
  await expect(page).toHaveURL(/emails\/aliases/);
  await expect(page.getByRole('heading', { name: /aliases/i })).toBeVisible();

  const table    = page.locator('table');
  const emptyMsg = page.getByText(/no aliases yet/i);

  const hasTable = await table.isVisible().catch(() => false);
  const isEmpty  = await emptyMsg.isVisible().catch(() => false);
  expect(hasTable || isEmpty).toBe(true);
});

test('new alias page loads', async ({ page }) => {
  await page.goto('/emails/aliases/new');
  await expect(page).toHaveURL(/emails\/aliases\/new/);
  await expect(page.getByRole('heading', { name: /create an alias/i })).toBeVisible();

  await expect(page.locator('select[name="domain"]')).toBeVisible();
  await expect(page.locator('input[name="username"]')).toBeVisible();
  await expect(page.locator('input[name="target"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /create alias/i })).toBeVisible();
});

test('new alias — domain selector updates @domain preview', async ({ page }) => {
  await page.goto('/emails/aliases/new');

  const domainSelect = page.getByLabel('Domain');
  await expect(domainSelect).toBeVisible();

  const validOptions = domainSelect.locator('option[value]:not([value=""])');
  const optionCount = await validOptions.count();

  if (optionCount === 0) {
    test.skip();
    return;
  }

  const firstValue = await validOptions.first().getAttribute('value');

  if (!firstValue) {
    test.skip();
    return;
  }

  await domainSelect.selectOption(firstValue);

  const atPreview = page.locator('#at_address');
  await expect(atPreview).toHaveValue(`@${firstValue}`);
});

const TEST_ALIAS = 'pw-test-alias';
const TEST_TARGET = 'target@external-test.example.com';

test('create alias and verify in list', async ({ page }) => {
  await page.goto('/emails/aliases/new');

  const domainSelect = page.getByLabel('Domain');
  await expect(domainSelect).toBeVisible();

  const validOptions = domainSelect.locator(
    'option[value]:not([value=""]):not([disabled])'
  );

  if ((await validOptions.count()) === 0) {
    test.skip();
    return;
  }

  const domain = await validOptions.first().getAttribute('value');

  if (!domain) {
    test.skip();
    return;
  }

  const source = `${TEST_ALIAS}@${domain}`;

  // Clean up if it already exists.
  await page.goto('/emails/aliases');
  if (await page.getByText(source, { exact: true }).count()) {
    await page.goto(`/emails/aliases/delete/${encodeURIComponent(source)}`);
    await page.getByRole('button', { name: /confirm delete/i }).click();
    await expect(page).toHaveURL(/\/emails\/aliases\/?$/);
  }

  await page.goto('/emails/aliases/new');

  await domainSelect.selectOption(domain);
  await page.getByLabel(/alias address/i).fill(TEST_ALIAS);
  await page.getByLabel(/destination address/i).fill(TEST_TARGET);

  await page.getByRole('button', { name: /create alias/i }).click();

  await expect(page).toHaveURL(/\/emails\/aliases\/?$/, {
    timeout: 10_000,
  });

  await expect(page.getByText(source, { exact: true })).toBeVisible();
});

test('aliases search filters rows', async ({ page }) => {
  await page.goto('/emails/aliases');

  const aliasesSection = page.getByRole('region', {
    name: 'Aliases Header',
  });

  const rows = aliasesSection.locator('#aliases-table tbody tr[x-show]');
  const rowCount = await rows.count();

  if (rowCount === 0) {
    test.skip();
    return;
  }

  const search = aliasesSection.getByPlaceholder('Search');
  await expect(search).toBeVisible();

  await search.fill('zzz_nomatch_xyz');

  for (let i = 0; i < rowCount; i++) {
    await expect(rows.nth(i)).toBeHidden();
  }

  await search.fill('');

  for (let i = 0; i < rowCount; i++) {
    await expect(rows.nth(i)).toBeVisible();
  }
});

test('alias detail page loads for existing alias', async ({ page }) => {
  await page.goto('/emails/aliases');
  const manageLink = page.locator('a[href*="/emails/aliases/"]').filter({ hasText: /manage/i }).first();
  const hasLink = await manageLink.isVisible().catch(() => false);
  if (!hasLink) { test.skip(); return; }

  await manageLink.click();
  await expect(page).toHaveURL(/emails\/aliases\/.+@/);
  await expect(page.getByRole('heading', { name: /manage alias/i })).toBeVisible();
  await expect(page.locator('input#new-target')).toBeVisible();
  await expect(page.locator('#add-destination-btn')).toBeVisible();
});

test('alias detail — add then remove a destination', async ({ page }) => {
  await page.goto('/emails/aliases');
  const manageLink = page.locator('a[href*="/emails/aliases/"]').filter({ hasText: /manage/i }).first();
  if (!await manageLink.isVisible().catch(() => false)) { test.skip(); return; }

  await manageLink.click();
  await expect(page).toHaveURL(/emails\/aliases\/.+@/);

  const newTarget = 'pw-extra-dest@external-test.example.com';
  await page.locator('#new-target').fill(newTarget);
  await page.locator('#add-destination-btn').click();

  // Row with the new target should appear
  const newRow = page.locator(`tr[data-target="${newTarget}"]`);
  await expect(newRow).toBeVisible({ timeout: 8000 });

  // Remove it
  await newRow.locator('[data-action="remove-target"]').click();
  await expect(newRow).toBeHidden({ timeout: 8000 });
});

test('delete alias and verify removal', async ({ page }) => {
  await page.goto('/emails/aliases');

  const aliasLink = page.getByText(new RegExp(`^${TEST_ALIAS}@`));

  if (!(await aliasLink.count())) {
    test.skip();
    return;
  }

  const source = (await aliasLink.first().textContent())!.trim();

  await page.goto(`/emails/aliases/delete/${encodeURIComponent(source)}`);

  await page.getByRole('button', { name: /confirm delete/i }).click();

  await expect(page).toHaveURL(/\/emails\/aliases\/?$/, {
    timeout: 10_000,
  });

  await expect(page.getByText(source, { exact: true })).toHaveCount(0);
});

// ─── Default address ─────────────────────────────────────────────────────────

async function getFirstDefaultAddressDomain(page: Page): Promise<string | null> {
  await page.goto('/emails/default/');

  const domainSelect = page.locator('#domains');
  await expect(domainSelect).toBeVisible();

  const domainOptions = domainSelect.locator(
    'option[value]:not([value=""]):not([disabled])'
  );

  if ((await domainOptions.count()) === 0) {
    return null;
  }

  return domainOptions.first().getAttribute('value');
}

test('default address selector page loads', async ({ page }) => {
  await page.goto('/emails/default/');

  await expect(page).toHaveURL(/\/emails\/default\/?$/);

  await expect(
    page.getByRole('heading', { name: /default email address/i })
  ).toBeVisible();

  const domainSelect = page.locator('#domains');

  await expect(domainSelect).toBeVisible();
  await expect(domainSelect).toHaveValue('');
});

test('default address domain selector navigates to domain page', async ({
  page,
}) => {
  const domain = await getFirstDefaultAddressDomain(page);

  if (!domain) {
    test.skip();
    return;
  }

  const domainSelect = page.locator('#domains');

  await Promise.all([
    page.waitForURL(
      url =>
        url.pathname === `/emails/default/${domain}`,
      { timeout: 10_000 }
    ),
    domainSelect.selectOption(domain),
  ]);

  await expect(page).toHaveURL(
    new RegExp(`/emails/default/${domain.replace(/\./g, '\\.')}/?$`)
  );
});

test('default address detail page shows current config or empty state', async ({
  page,
}) => {
  const domain = await getFirstDefaultAddressDomain(page);

  if (!domain) {
    test.skip();
    return;
  }

  await page.goto(`/emails/default/${encodeURIComponent(domain)}`);

  await expect(
    page.getByRole('heading', { name: /default email address/i })
  ).toBeVisible();

  await expect(
    page.getByRole('heading', { name: /current configuration/i })
  ).toBeVisible();

  await expect(page.locator('#destination')).toBeVisible();

  await expect(
    page.getByRole('button', { name: /^save$/i })
  ).toBeVisible();

  const configuredDestination = page.locator('#current-destination');
  const emptyState = page.getByText(/no catch-all configured/i);

  await expect(
    configuredDestination.or(emptyState)
  ).toBeVisible();
});

test('default address — set and clear catch-all', async ({ page }) => {
  const domain = await getFirstDefaultAddressDomain(page);

  if (!domain) {
    test.skip();
    return;
  }

  await page.goto(`/emails/default/${encodeURIComponent(domain)}`);

  const destinationInput = page.locator('#destination');
  const saveButton = page.getByRole('button', { name: /^save$/i });

  await expect(destinationInput).toBeVisible();
  await expect(saveButton).toBeVisible();

  const destination = `catchall-pw-test@${domain}`;

  // Set catch-all, the save can take a few seconds and reloading before it answers would drop it
  await destinationInput.fill(destination);
  const saved = page.waitForResponse(
    r => r.url().includes(`/emails/default/${encodeURIComponent(domain)}`) && r.request().method() === 'POST',
    { timeout: 60_000 },
  );
  await saveButton.click();
  // success answers with a 302 back to the page, ok() is only true for 2xx
  expect((await saved).status(), 'catch-all save request failed').toBeLessThan(400);

  /*
   * The save operation may update the page through JavaScript rather than
   * perform a full navigation, so assert the resulting UI instead of waiting
   * for the "load" event.
   */
  const currentDestination = page.locator('#current-destination');

  if (await currentDestination.count()) {
    await expect(currentDestination).toContainText(destination);
  } else {
    await expect(destinationInput).toHaveValue(destination);
  }

  // Clear catch-all, the Remove button is there once a rule exists, the save above may still be reloading the page
  // and that reload aborts a goto started at the same moment, so retry it
  await expect(async () => {
    await page.goto(`/emails/default/${encodeURIComponent(domain)}`);
  }).toPass({ timeout: 15_000 });
  const deleteButton = page.locator('#delete-btn');
  await expect(deleteButton).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await deleteButton.click();

  await expect(
    page.getByText(/no catch-all configured/i)
  ).toBeVisible({ timeout: 60_000 });

  await expect(destinationInput).toHaveValue('');
});

// ─── Delete emails ────────────────────────────────────────────────────────────

test('delete emails and verify dashboard count', async ({ page }) => {
  await page.goto('/dashboard');
  const initialCount = await getEmailCount(page);
  let expected = initialCount;

  for (const username of EMAILS) {
    // Ensure it exists before trying to delete
    await page.goto('/emails');
    const row = page.locator('#email-accounts').getByText(new RegExp(`${username}@`));
    if (!await row.isVisible().catch(() => false)) continue;

    await deleteEmail(page, username);
    await expectEmailNotInTable(page, username);
    expected--;

    await expect.poll(async () => {
      await page.goto('/dashboard');
      return getEmailCount(page);
    }, { timeout: 15000 }).toBe(expected);
  }
});

test('delete email page shows selector when no address given', async ({ page }) => {
  await page.goto('/emails/delete');
  await expect(page.getByRole('heading', { name: /select email/i })).toBeVisible();
  await expect(page.locator('select#domains')).toBeVisible();
});


test('bulk actions on email accounts', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const users = ['bulkmaila', 'bulkmailb'];
  for (const user of users) {
    await page.goto('/emails');
    if (await page.locator('#email-accounts').getByText(new RegExp(`${user}@`)).count()) continue;
    await createEmail(page, user);
  }
  const names = users.map(u => `${u}@`);

  await page.goto('/emails');
  await bulkSelectAllAndClear(page);

  for (const value of ['suspend_in', 'suspend_out', 'unsuspend_in', 'unsuspend_out']) {
    await bulkSelect(page, names, '#email-accounts tbody tr');
    await bulkRun(page, 'suspension', value);
  }

  await bulkSelect(page, names, '#email-accounts tbody tr');
  await bulkRun(page, 'quota', '1');

  await bulkSelect(page, names, '#email-accounts tbody tr');
  await bulkRun(page, 'password', 'BulkPassw0rd_94');

  await bulkSelect(page, names, '#email-accounts tbody tr');
  await bulkRun(page, 'delete');
  for (const user of users) await expect(page.locator('#email-accounts').getByText(new RegExp(`${user}@`))).toHaveCount(0);
});

test('bulk actions on aliases', async ({ page }) => {
  const sources = ['pw-bulk-alias-a', 'pw-bulk-alias-b'].map(a => `${a}@${DOMAIN}`);
  for (const source of sources) {
    await page.goto('/emails/aliases');
    if (await page.getByText(source, { exact: true }).count()) continue;
    await page.goto('/emails/aliases/new');
    await page.getByLabel('Domain').selectOption(DOMAIN);
    await page.getByLabel(/alias address/i).fill(source.split('@')[0]);
    await page.getByLabel(/destination address/i).fill(TEST_TARGET);
    await page.getByRole('button', { name: /create alias/i }).click();
    await expect(page).toHaveURL(/\/emails\/aliases\/?$/, { timeout: 10_000 });
  }

  await page.goto('/emails/aliases');
  await bulkSelectAllAndClear(page);

  await bulkSelect(page, sources, '#aliases-table tbody tr');
  await bulkRun(page, 'add_target', 'second-target@external-test.example.com');
  for (const source of sources) {
    await expect(page.locator('#aliases-table tbody tr', { hasText: source })).toContainText('second-target@external-test.example.com');
  }

  await bulkSelect(page, sources, '#aliases-table tbody tr');
  await bulkRun(page, 'delete');
  for (const source of sources) await expect(page.getByText(source, { exact: true })).toHaveCount(0);
});

// ─── New mailbox section ─────────────────────────────────────────────────────

test('new mailbox section shows the server mode and downloads match it', async ({ page }) => {
  const username = 'connectsection';
  await page.goto('/emails');
  if (await page.locator('#email-accounts').getByText(new RegExp(`${username}@`)).count()) {
    await deleteEmail(page, username);
  }

  await createEmail(page, username);
  try {
    await expect(page).toHaveURL(/\/emails\?created=connectsection%40.+&welcome=1/);
    const section = page.locator('#emailCreated');
    await expect(section).toContainText(/welcome email/i);
    // one mode per server, there's nothing for the user to pick
    await expect(section).not.toContainText('STARTTLS');

    const ssl = ((await section.textContent()) ?? '').includes('SSL/TLS');
    const [imap, smtp, security] = ssl ? ['993', '465', 'SSL/TLS'] : ['143', '587', 'No encryption'];
    await expect(section).toContainText(imap);
    await expect(section).toContainText(smtp);
    await expect(section).toContainText(security);
    if (!ssl) await expect(section).toContainText(/sent unencrypted/i);

    const res = await page.request.get(`/emails/configuration/outlook/${username}@${DOMAIN}`);
    expect(res.status()).toBe(200);
    const file = await res.text();
    expect(file).toContain(`Port: ${imap}`);
    expect(file).toContain(`Port: ${smtp}`);
    expect(file).toContain(`Encryption: ${security}`);

    await section.getByRole('button', { name: 'Close' }).click();
    await expect(section).toBeHidden();
    await expect(page).toHaveURL(/\/emails$/);
  } finally {
    await deleteEmail(page, username);
  }
});

test('new mailbox section ignores addresses on other domains', async ({ page }) => {
  await page.goto('/emails?created=someone%40not-my-domain.example');
  await expect(page.locator('#email-accounts')).toBeVisible();
  await expect(page.locator('#emailCreated')).toHaveCount(0);
});

// ─── Migrate ─────────────────────────────────────────────────────────────────

test('migrate page walks through the steps and quick fill sets the server', async ({ page }) => {
  const username = 'migratesteps';
  await page.goto('/emails');
  if (await page.locator('#email-accounts').getByText(new RegExp(`${username}@`)).count()) {
    await deleteEmail(page, username);
  }
  await createEmail(page, username);
  try {
    await page.goto('/emails/migrate');
    test.skip(await page.locator('#migrateRunning').isVisible(), 'a migration is running');

    const host = page.locator('#source_host');
    const destPassword = page.locator('#destination_password');
    const next = page.locator('#migrateNext');

    // can't move on or skip ahead with an empty step
    await next.click();
    await expect(host).toBeVisible();
    await expect(destPassword).toBeHidden();
    await page.locator('[data-step-nav="3"]').click();
    await expect(host).toBeVisible();

    await page.locator('#source_security').selectOption('starttls');
    for (const [name, server] of [
      ['Gmail', 'imap.gmail.com'],
      ['Outlook / Microsoft 365', 'outlook.office365.com'],
      ['Yahoo', 'imap.mail.yahoo.com'],
      ['iCloud', 'imap.mail.me.com'],
    ]) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(host).toHaveValue(server);
      await expect(page.locator('#source_security')).toHaveValue('ssl');
      await expect(page.locator('#source_port')).toHaveValue('993');
    }

    await page.getByRole('button', { name: 'Gmail', exact: true }).click();
    await page.locator('#source_user').fill('someone@gmail.com');
    await page.locator('#source_password').fill('not-a-real-password');
    await next.click();
    await expect(destPassword).toBeVisible();
    await expect(host).toBeHidden();

    await next.click();
    await expect(destPassword).toBeVisible();
    await page.locator('#destination').selectOption(`${username}@${DOMAIN}`);
    await destPassword.fill(PASSWORD);
    await next.click();

    await expect(page.locator('#migrateReviewFrom')).toHaveText('someone@gmail.com');
    await expect(page.locator('#migrateReviewServer')).toHaveText('imap.gmail.com:993 (SSL/TLS)');
    await expect(page.locator('#migrateReviewTo')).toHaveText(`${username}@${DOMAIN}`);
    await expect(page.locator('#migrateTest')).toBeVisible();
    await expect(page.locator('#migrateStart')).toBeVisible();
    await expect(next).toBeHidden();

    await page.locator('#migrateBack').click();
    await expect(destPassword).toHaveValue(PASSWORD);
  } finally {
    await deleteEmail(page, username);
  }
});


// ─── Mailboxes without an account ────────────────────────────────────────────

async function openOrphans(page: Page) {
  await page.goto('/emails');
  await page.getByRole('button', { name: /without an account/i }).click();
  const dialog = page.getByRole('dialog', { name: /mailboxes without an account/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('deleting an email keeps its emails and the mailbox can be emptied from the emails page', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const kept = 'orphankeep';
  const purged = 'orphanpurge';
  for (const user of [kept, purged]) {
    await page.goto('/emails');
    if (!await page.locator('#email-accounts').getByText(new RegExp(`^${user}@`)).count()) await createEmail(page, user);
  }

  await deleteEmail(page, kept);
  await deleteEmail(page, purged, true);
  await expectEmailNotInTable(page, kept);
  await expectEmailNotInTable(page, purged);

  // only the one deleted without its emails is listed
  let dialog = await openOrphans(page);
  await expect(dialog.getByText(`${kept}@${DOMAIN}`, { exact: true })).toBeVisible();
  await expect(dialog.getByText(`${purged}@${DOMAIN}`, { exact: true })).toHaveCount(0);

  await dialog.getByRole('checkbox', { name: `${kept}@${DOMAIN}` }).check();
  const del = dialog.getByRole('button', { name: /delete emails/i });
  await del.click();
  // the first click only asks to confirm
  await expect(dialog.getByRole('button', { name: /click again to delete permanently/i })).toBeVisible();
  const reply = page.waitForResponse(r => r.url().endsWith('/emails/orphans/delete'));
  await dialog.getByRole('button', { name: /click again to delete permanently/i }).click();
  const body = await (await reply).json();
  expect(body.deleted).toEqual([`${kept}@${DOMAIN}`]);

  // gone after a reload too
  await page.goto('/emails');
  const link = page.getByRole('button', { name: /without an account/i });
  if (await link.count()) {
    dialog = await openOrphans(page);
    await expect(dialog.getByText(`${kept}@${DOMAIN}`, { exact: true })).toHaveCount(0);
  }
});

test('emails of an existing account can not be deleted as a mailbox without an account', async ({ page }) => {
  await page.goto('/emails');
  const first = (await page.locator('#email-accounts tbody tr').first().textContent() ?? '').match(/[\w.+-]+@[\w.-]+/)?.[0];
  test.skip(!first, 'no email account to try with');
  const token = await page.evaluate(() => (window as any).csrf_token as string);
  const r = await page.request.post('/emails/orphans/delete', { data: { emails: [first] }, headers: { 'X-CSRF-Token': token, Referer: page.url() } });
  expect(r.status()).toBe(409);
  expect((await r.json()).deleted ?? []).toEqual([]);
  await expectEmailInTable(page, first!.split('@')[0]);
});
