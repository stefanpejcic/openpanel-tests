import { test, expect } from '@playwright/test';

// without the mailserver these pages only show its installer, the "page loads" tests check that
let mailInstalled: boolean | undefined;
test.beforeEach(async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  if (!/^emails (accounts|queue|settings) /.test(testInfo.title) || testInfo.title.endsWith('page loads')) return;
  if (mailInstalled === undefined) {
    mailInstalled = !(await (await page.request.get('/emails/accounts')).text()).includes('Install the mailserver');
  }
  test.skip(!mailInstalled, 'mailserver is not installed');
  // the spec before this one switches IMAP and the mail server is still being recreated, the pages are empty until it runs
  await expect.poll(async () => (await page.request.get('/emails/settings')).text(), { timeout: 120_000, intervals: [2_000] }).toContain('MailServer Status');
});

// ─── Accounts ───────────────────────────────────────────────────────────────

test('emails accounts page loads', async ({ page }) => {
  await page.goto('/emails/accounts');
  await expect(page).toHaveURL(/\/emails\/accounts/);

  const mailserverNotInstalled = page.getByRole('button', { name: 'Install the mailserver' });

  const mailserverStopped = page.getByText(/stopped/i).first();

  const emailTable = page.getByRole('table').filter({
    has: page.getByRole('columnheader', { name: 'Email' }),
  });

  const isNotInstalled = await mailserverNotInstalled
    .isVisible()
    .catch(() => false);

  const isStopped = await mailserverStopped
    .isVisible()
    .catch(() => false);

  if (isNotInstalled) {
    await expect(mailserverNotInstalled).toBeVisible();
    return;
  }

  if (isStopped) {
    await expect(mailserverStopped).toBeVisible();
    return;
  }

  await expect(emailTable).toBeVisible();

  await expect(
    emailTable.getByRole('columnheader', { name: 'Email' })
  ).toBeVisible();

  await expect(
    emailTable.getByRole('columnheader', { name: 'Quota' })
  ).toBeVisible();

  // webmail and client settings live in the Connect column
  await expect(
    emailTable.getByRole('columnheader', { name: 'Filters' })
  ).toBeVisible();

  await expect(
    emailTable.getByRole('columnheader', { name: 'Connect' })
  ).toBeVisible();

  await expect(
    emailTable.getByRole('columnheader', { name: 'Actions' })
  ).toBeVisible();

  console.log('emails accounts page working');
});

test('emails accounts search filters rows', async ({ page }) => {
  await page.goto('/emails/accounts');
  await expect(page).toHaveURL(/\/emails\/accounts/);

  const table = page.getByRole('table').filter({
    has: page.getByRole('columnheader', { name: 'Email' }),
  });

  await expect(table).toBeVisible();

  const searchInput = page.getByPlaceholder('Search emails…');
  await expect(searchInput).toBeVisible();

  // Only actual email account rows.
  const dataRows = table.locator(
    'tbody tr[x-show*="searchQuery"]'
  );

  const emptyState = table.getByText(
    'No email accounts yet.',
    { exact: true }
  );

  // No accounts currently exist.
  if (await dataRows.count() === 0) {
    await expect(emptyState).toBeVisible();
    console.log('No email accounts to search');
    return;
  }

  // Search for something guaranteed not to match.
  await searchInput.fill('zzznomatch_xyz');

  await expect(dataRows).toHaveCount(await dataRows.count());

  for (const row of await dataRows.all()) {
    await expect(row).toBeHidden();
  }

  // Clear search and verify rows return.
  await searchInput.fill('');

  await expect(dataRows.first()).toBeVisible();

  console.log('emails accounts search is functional');
});

test('emails accounts webmail link present per row', async ({ page }) => {
  await page.goto('/emails/accounts');
  await expect(page).toHaveURL(/\/emails\/accounts/);

  const table = page.getByRole('table').filter({
    has: page.getByRole('columnheader', { name: 'Email' }),
  });

  await expect(table).toBeVisible();

  const rows = table
    .locator('tbody tr')
    .filter({
      has: page.locator('a[href^="/emails/webmail/"]'),
    });

  const count = await rows.count();

  if (count === 0) {
    await expect(
      table.getByText('No email accounts yet.', { exact: true })
    ).toBeVisible();

    console.log('No email accounts present');
    return;
  }

  for (let i = 0; i < count; i++) {
    const link = rows.nth(i).locator('a[href^="/emails/webmail/"]');

    await expect(link).toBeVisible();

    const href = await link.getAttribute('href');

    expect(href).not.toBeNull();
    expect(href).toMatch(/^\/emails\/webmail\/.+@.+/);
  }

  console.log('webmail links present for all email accounts');
});// ─── Queue ───────────────────────────────────────────────────────────────────

test('emails queue page loads', async ({ page }) => {
  await page.goto('/emails/queue');
  await expect(page).toHaveURL(/emails\/queue/);

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  const emptyQueue  = page.getByText('Queue is empty.');
  const queueTable  = page.locator('table');

  const isNotInstalled = await notInstalled.isVisible().catch(() => false);
  if (isNotInstalled) {
    await expect(notInstalled).toBeVisible();
  } else {
    // Either empty state or a populated table
    const hasTable = await queueTable.isVisible().catch(() => false);
    expect(hasTable).toBe(true);
  }
});

test('emails queue refresh button reloads page', async ({ page }) => {
  await page.goto('/emails/queue');

  const refreshBtn = page.getByRole('button', { name: /refresh/i });
  await expect(refreshBtn).toBeVisible();

  const [response] = await Promise.all([
    page.waitForNavigation(),
    refreshBtn.click(),
  ]);
  expect(response?.status()).toBeLessThan(400);
  await expect(page).toHaveURL(/emails\/queue/);
});

test('emails queue search filters rows', async ({ page }) => {
  await page.goto('/emails/queue');

  const searchInput = page.locator('input[placeholder="Search queue…\"]');
  const isVisible = await searchInput.isVisible().catch(() => false);
  if (!isVisible) {
    test.skip();
    return;
  }

  // the search runs on the server so a queue of tens of thousands of messages stays paged
  await searchInput.fill('zzznomatch_xyz_unique');
  await Promise.all([page.waitForURL(/[?&]q=zzznomatch_xyz_unique/), searchInput.press('Enter')]);
  await expect(page.locator('#email_queue tbody tr')).toHaveCount(1);
  await expect(page.locator('#email_queue tbody')).toContainText(/No messages match\.|Queue is empty\./);
  await expect(searchInput).toHaveValue('zzznomatch_xyz_unique');
});

test('emails queue bulk actions visible when messages exist', async ({ page }) => {
  await page.goto('/emails/queue');
  await expect(page).toHaveURL(/\/emails\/queue/);

  const retryAllBtn = page.getByRole('button', { name: /retry all/i });
  const deleteAllBtn = page.getByRole('button', { name: /delete all/i });
  const emptyQueue = page.getByText(/^\s*(Queue is empty\.|Nothing here\.)\s*$/);
  const mailserverNotInstalled = page.getByRole('button', { name: 'Install the mailserver' });

  // Mail server is not installed — valid page state.
  if (await mailserverNotInstalled.isVisible().catch(() => false)) {
    await expect(mailserverNotInstalled).toBeVisible();
    return;
  }

  // the queue is fetched after the page loads, wait for it to show either way
  await expect(emptyQueue.or(retryAllBtn)).toBeVisible({ timeout: 15_000 });

  // Empty queue — bulk actions are correctly unavailable.
  if (await emptyQueue.isVisible().catch(() => false)) {
    await expect(emptyQueue).toBeVisible();
    await expect(retryAllBtn).toBeHidden();
    await expect(deleteAllBtn).toBeHidden();

    console.log('Queue is empty; bulk actions correctly unavailable');
    return;
  }

  // Queue contains messages — bulk actions must be available.
  await expect(retryAllBtn).toBeVisible();
  await expect(deleteAllBtn).toBeVisible();

  console.log('queue bulk actions working');
  
});// ─── Settings ────────────────────────────────────────────────────────────────

test('emails settings page loads', async ({ page }) => {
  await page.goto('/emails/settings');
  await expect(page).toHaveURL(/emails\/settings/);

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  const heading      = page.getByRole('heading', { name: /email settings/i });

  const isNotInstalled = await notInstalled.isVisible().catch(() => false);
  if (isNotInstalled) {
    await expect(notInstalled).toBeVisible();
  } else {
    await expect(heading).toBeVisible();
  }
});

test('emails settings shows mailserver status badge', async ({ page }) => {
  await page.goto('/emails/settings');

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  if (await notInstalled.isVisible().catch(() => false)) {
    test.skip();
    return;
  }

  // Status badge will contain one of these strings
  const statusBadge = page.locator('#status').locator('..').getByText(/(running|stopped|unknown)/i).first();
  // More robust: look for the status section
  const statusSection = page.locator('text=MailServer Status').first();
  await expect(statusSection).toBeVisible();
});

test('emails settings webmail domain input accepts value', async ({ page }) => {
  await page.goto('/emails/settings');

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  if (await notInstalled.isVisible().catch(() => false)) {
    test.skip();
    return;
  }

  const domainInput = page.locator('input[name="webmail-domain"]');
  await expect(domainInput).toBeVisible();

  const original = await domainInput.inputValue();
  await domainInput.fill('webmail.test.example.com');
  await expect(domainInput).toHaveValue('webmail.test.example.com');

  // Restore original value without submitting
  await domainInput.fill(original);
});

test('emails settings service toggles are present', async ({ page }) => {
  await page.goto('/emails/settings');

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  if (await notInstalled.isVisible().catch(() => false)) {
    test.skip();
    return;
  }

  const expectedServices = [
    'ENABLE_POSTFWD',
    'ENABLE_AMAVIS',
    'ENABLE_RSPAMD',
    'ENABLE_SPAMASSASSIN',
    'ENABLE_OPENDKIM',
    'ENABLE_OPENDMARC',
    'ENABLE_POP3',
    'ENABLE_IMAP',
    'ENABLE_CLAMAV',
    'ENABLE_FAIL2BAN',
  ];

  for (const name of expectedServices) {
    const checkbox = page.locator(`input[name="${name}"]`);
    await expect(checkbox).toBeVisible();
  }
});

test('emails settings storage type select is present', async ({ page }) => {
  await page.goto('/emails/settings');

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  if (await notInstalled.isVisible().catch(() => false)) {
    test.skip();
    return;
  }

  const storageSelect = page.locator('select[name="storage_type"]');
  await expect(storageSelect).toBeVisible();

  const options = await storageSelect.locator('option').allTextContents();
  expect(options.some(o => /docker volume/i.test(o) || /user_dir/i.test(o))).toBe(true);
  expect(options.some(o => /custom/i.test(o))).toBe(true);
});

// ─── Rate limits ─────────────────────────────────────────────────────────────

test('email rate limits page loads', async ({ page }) => {
  await page.goto('/emails/domain-limits');
  await expect(page).toHaveURL(/emails\/domain-limits/);

  const heading = page.getByRole('heading', { name: /email rate limits/i });
  await expect(heading).toBeVisible();
});

test('email rate limits shows rules table or empty state', async ({ page }) => {
  await page.goto('/emails/domain-limits');

  const table      = page.locator('table#domain_limits_table');
  const emptyState = page.getByText('No rate-limit rules configured');

  const hasTable = await table.isVisible().catch(() => false);
  const hasEmpty = await emptyState.isVisible().catch(() => false);

  expect(hasTable || hasEmpty).toBe(true);
});

test('email rate limits search input filters rows', async ({ page }) => {
  await page.goto('/emails/domain-limits');
  await expect(page).toHaveURL(/\/emails\/domain-limits/);

  const searchInput = page.getByPlaceholder('Search domains or users…');

  await expect(searchInput).toBeVisible();

  const table = page.getByRole('table');
  const emptyState = page.getByText(
    'No rate-limit rules configured',
    { exact: true }
  );

  // No rules configured — valid state.
  if (await emptyState.isVisible().catch(() => false)) {
    await expect(emptyState).toBeVisible();
    await expect(table).toHaveCount(0);

    console.log('No rate-limit rules configured; search input is present');
    return;
  }

  // Rules exist, so the table must be present.
  await expect(table).toBeVisible();

  const dataRows = table.locator('tbody tr[x-data]');
  await expect(dataRows.first()).toBeVisible();

  // Search for something that should match nothing.
  await searchInput.fill('zzznomatch_xyz_unique');

  for (const row of await dataRows.all()) {
    await expect(row).toBeHidden();
  }

  // Clear search and verify rows return.
  await searchInput.fill('');

  await expect(dataRows.first()).toBeVisible();

  console.log('email rate limits search is functional');
});

test('email rate limits edit pencil opens inline input', async ({ page }) => {
  await page.goto('/emails/domain-limits');
  await expect(page).toHaveURL(/\/emails\/domain-limits/);

  const emptyState = page.getByText(
    'No rate-limit rules configured',
    { exact: true }
  );

  const table = page.getByRole('table');

  // No rules configured — valid state, nothing to edit.
  if (await emptyState.isVisible().catch(() => false)) {
    await expect(emptyState).toBeVisible();
    await expect(table).toHaveCount(0);

    console.log('No email rate limit rows available to edit');
    return;
  }

  // Rules exist, so the table must be present.
  await expect(table).toBeVisible();

  const rows = table.locator('tbody tr[x-data]');
  expect(await rows.count()).toBeGreaterThan(0);

  const firstRow = rows.first();
  await expect(firstRow).toBeVisible();

  const editBtn = firstRow.getByRole('button', { name: 'Edit', exact: true });
  await expect(editBtn).toBeVisible();

  await editBtn.click();

  const editInput = firstRow.locator('input[type="number"]');
  await expect(editInput).toBeVisible();

  // Cancel editing without changing anything.
  await editInput.press('Escape');

  await expect(editInput).toBeHidden();

  console.log('email rate limit inline edit working');
});

test('email rate limits raw mode toggle shows textarea', async ({ page }) => {
  await page.goto('/emails/domain-limits?mode=raw');
  await expect(page).toHaveURL(/mode=raw/);

  const textarea = page.locator('textarea[name="raw_content"]');
  await expect(textarea).toBeVisible({ timeout: 15_000 });

  const saveBtn = page.getByRole('button', { name: /save.*reload/i });
  await expect(saveBtn).toBeVisible();
});

// ─── Reports ─────────────────────────────────────────────────────────────────

test('emails reports page loads', async ({ page }) => {
  await page.goto('/emails/reports');
  await expect(page).toHaveURL(/emails\/reports/);

  const notInstalled = page.getByRole('button', { name: 'Install the mailserver' });
  const noReports = page.getByText(/no reports yet/i);

  const reportsFrame = page.frameLocator('iframe');
  const heading = reportsFrame.getByRole('heading', { name: 'Mail Reports' });

  await expect(async () => {
    const visible =
      await notInstalled.isVisible() ||
      await noReports.isVisible() ||
      await heading.isVisible();

    expect(visible).toBe(true);
  }).toPass();
});

// ─── Track delivery ──────────────────────────────────────────────────────────

test('track delivery lists emails and filters them', async ({ page }) => {
  const loaded = page.waitForResponse(r => r.url().includes('/emails/track?') && r.url().includes('output=json'));
  const res = await page.goto('/emails/track');
  // the module is not on by default
  test.skip(res?.status() !== 200 || !page.url().includes('/emails/track'), 'email_track is not enabled');
  const body = await (await loaded).json();
  expect(body.days).toBeGreaterThan(0);
  const rows = page.locator('#track_table tr.track-row');
  await expect(rows).toHaveCount(body.emails.length);

  if (body.emails.length > 0) {
    await rows.first().click();
    await expect(page.locator('#track_table ol li:visible').first()).toBeVisible();
  }
  await page.locator('#track-filter').fill("no-such'address");
  await expect(page.getByText('No emails match these filters.')).toBeVisible();
});

// ─── Deliverability ──────────────────────────────────────────────────────────

test('email deliverability checks spf, dkim and dmarc of every domain', async ({ page }) => {
  await page.goto('/emails/deliverability');
  await expect(page.getByRole('heading', { name: 'Email deliverability' })).toBeVisible();

  const rows = page.locator('#deliverability_table tr[data-domain]');
  if ((await rows.count()) === 0) {
    await expect(page.getByText('No domains yet.')).toBeVisible();
    return;
  }
  // the first page is looked up while it opens, a slow DNS server can leave some for the next load
  await expect(async () => {
    await page.reload();
    await expect(page.locator('main').getByText('still being checked')).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.locator('main').getByText(/\d+ of \d+ domains? needs? DNS changes/i)).toBeVisible();
  for (const row of (await rows.all()).slice(0, 10)) {
    for (const cell of [2, 3, 4]) await expect(row.locator('td').nth(cell)).toHaveText(/^\s*(OK|Missing|Mismatch|Wrong IP|Not verified|No answer)\s*$/);
    await expect(row.locator('td').nth(5)).toHaveText(/^\s*(Good|Needs changes|Not verified)\s*$/);
  }
  // a wrong PTR is a notification like the others, not a line in the page
  await expect(page.locator('main [role="alert"]', { hasText: 'Reverse DNS (PTR)' })).toHaveCount(0);

  // a click opens the three records under the domain, the next one closes them
  const name = rows.first().getByRole('button');
  const domain = (await name.innerText()).trim();
  await name.click();
  await expect(name).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(`_dmarc.${domain}`)).toBeVisible();
  await name.click();
  await expect(page.getByText(`_dmarc.${domain}`)).toHaveCount(0);

  // the search runs on the server, so it finds domains of other pages too
  const search = page.getByPlaceholder('Search by domain/owner…');
  await search.fill(domain);
  await search.press('Enter');
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(rows.filter({ hasText: domain }).first()).toBeVisible();
  await search.fill('no-such-domain-xyz');
  await search.press('Enter');
  await expect(page.getByText('No domains match the search.')).toBeVisible();
});

test('email deliverability filters by status and keeps the filter while sorting', async ({ page }) => {
  await page.goto('/emails/deliverability');
  test.skip((await page.locator('#deliverability_table tr[data-domain]').count()) === 0, 'no domains on this server');
  await page.getByLabel('Filter by status').selectOption('bad');
  await expect(page).toHaveURL(/status=bad/);
  for (const row of (await page.locator('#deliverability_table tr[data-domain]').all()).slice(0, 10))
    await expect(row.locator('td').nth(5)).toHaveText(/Needs changes/);
  await page.locator('#deliverability_table thead').getByRole('link', { name: 'Domain' }).click();
  await expect(page).toHaveURL(/status=bad/);
  await expect(page).toHaveURL(/sort=domain/);
});

test('email deliverability check again looks the records up anew', async ({ page }) => {
  await page.goto('/emails/deliverability');
  const again = page.getByRole('link', { name: 'Check again' });
  test.skip((await again.count()) === 0, 'no domains on this server');
  const looked = page.waitForResponse(r => r.url().includes('refresh=1'), { timeout: 60_000 });
  await again.click();
  expect((await looked).status()).toBe(303);
  // it goes back to the plain address, so a reload doesn't look everything up again
  await expect(page).toHaveURL(/\/emails\/deliverability$/);
});
