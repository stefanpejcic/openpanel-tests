import { test, expect, type Page } from '@playwright/test';
import { hasDomain, withLock } from '../helpers';

// the 20 suggestions for the user panel, number 5 is in serial/account_settings.spec.ts

const PHONE = { width: 390, height: 844 };
const id = Math.random().toString(36).slice(2, 8);

// everything inside the screen, so nothing has to be scrolled sideways to be clicked
async function onScreen(page: Page, selector: string) {
  const box = await page.locator(selector).locator('visible=true').first().boundingBox();
  expect(box, selector).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  return box!;
}

test.describe.serial('a new domain', () => {
  const domain = `ux20-${id}.example.com`;

  test.afterAll(async ({ browser }, info) => {
    const page = await browser.newPage({ baseURL: info.project.use.baseURL, storageState: info.project.use.storageState as string, ignoreHTTPSErrors: true });
    await withLock('domains', async () => {
      if (!(await hasDomain(page, domain))) return;
      await page.goto(`/domains/delete?domain=${domain}`);
      await page.getByRole('button', { name: /delete domain/i }).click();
      await expect(page.locator('body')).toContainText(/deleted successfully/i, { timeout: 60_000 });
    });
    await page.close();
  });

  test('1: says where to point it and what to do next', async ({ page }) => {
    test.setTimeout(120_000);
    await withLock('domains', async () => {
      await page.goto('/domains/new');
      await expect(page.locator('#domainAdded')).toBeHidden();
      await page.getByRole('textbox', { name: 'Domain*' }).fill(domain);
      await page.getByRole('button', { name: 'Add Domain' }).click();
      await expect(page.locator('#domainAdded')).toBeVisible({ timeout: 60_000 });
    });
    const card = page.locator('#domainAdded');
    await expect(card.getByRole('heading')).toHaveText(`${domain} is added`);
    await expect(card.getByRole('heading')).toBeInViewport();
    // below the form, so the form doesn't move
    expect((await card.boundingBox())!.y).toBeGreaterThan((await page.locator('#toAddActive').boundingBox())!.y);
    await expect(card.locator('dl')).toContainText(/\d+\.\d+\.\d+\.\d+/);
    await expect(card.getByRole('link', { name: 'Open files' })).toHaveAttribute('href', `/files/${domain}`);
    await card.getByRole('link', { name: 'Install WordPress' }).click();
    await expect(page.locator('#domain_id option:checked')).toHaveText(new RegExp(domain.replaceAll('.', '\\.')));
    await page.goto(`/emails/new?domain=${domain}`);
    await expect(page.locator('#domain')).toHaveValue(domain);
  });

  test('2: SSL says why there is no certificate, the same in the list and on its page', async ({ page }) => {
    await page.goto(`/domains/ssl?domain_name=${domain}`);
    await expect(page.getByText('Not issued yet').first()).toBeVisible();
    // example.com has no such record
    await expect(page.locator('#ssl-reason')).toContainText(`${domain} doesn't point anywhere yet. Add an A record with`, { timeout: 15_000 });
    await expect(page.locator('#ssl-reason a')).toHaveAttribute('href', `/domains/edit-dns-zone/${domain}`);
    await page.goto('/domains/ssl');
    await expect(page.locator('tr', { hasText: domain }).first()).toContainText('Not issued yet');
    await expect(page.locator('main')).not.toContainText('Pending');
    // someone else's domain isn't looked up
    expect((await page.request.get('/domains/ssl/reason?domain_name=openpanel.com')).status()).toBe(403);
  });
});

test('3: search knows other words and says when it finds nothing', async ({ page }) => {
  await page.goto('/dashboard');
  const dialog = page.locator('#searchGroup');
  const input = dialog.locator('input[type=search]');
  await expect(async () => {
    if (!(await input.isVisible())) await page.locator('#openSearchBtn').click({ timeout: 1000 });
    await expect(input).toBeVisible({ timeout: 1000 });
  }).toPass();
  for (const [words, link] of [['nameserver', '/domains'], ['upload_max', '/php'], ['https', '/domains/ssl'], ['outlook', '/emails']]) {
    await input.fill(words);
    await expect(dialog.locator(`a[href^="${link}"]`).first(), words).toBeVisible();
  }
  await input.fill('zzqqxx');
  await expect(page.locator('#searchEmpty')).toHaveText(/No results for .zzqqxx/);
});

test('4: Terminate asks first, and the main process has a way to restart', async ({ page }) => {
  await page.goto('/process-manager');
  const button = page.getByRole('button', { name: 'Terminate', exact: true }).first();
  let posted = false;
  page.on('request', r => { posted ||= r.method() === 'POST' && r.url().endsWith('/process-manager'); });
  if (await button.count()) {
    await button.click();
    await expect(page.getByRole('alertdialog')).toContainText('Terminate this process?');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(posted).toBe(false);
  }
  const main = page.locator('tbody tr[x-show]').filter({ has: page.locator('td[data-sort-col="pid"]', { hasText: /^\s*1\s*$/ }) }).first();
  await expect(main.getByRole('link', { name: 'Restart' })).toHaveAttribute('href', /^\/(services\/|containers)/);
});

test('6: a mailbox can be opened and managed on a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/emails');
  const rows = page.locator('#email-accounts tbody tr[x-show]');
  test.skip(!(await rows.count()), 'the account has no mailboxes');
  const menu = rows.first().locator('button[aria-haspopup]:visible').last();
  const box = (await menu.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(32);
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Manage' }).locator('visible=true')).toBeInViewport();
});

for (const [path, table, field] of [['/emails', '#email-accounts', ''], ['/mysql', '', ''], ['/domains', '', '#domains-search'], ['/sites', '', '']]) {
  test(`7: ${path} says when nothing matches`, async ({ page }) => {
    await page.goto(path);
    const note = page.locator('[data-no-match]');
    test.skip(!(await note.count()), 'the list is empty');
    const rows = page.locator(`${await note.getAttribute('data-no-match')} > tbody > tr[x-show]:visible`);
    test.skip(!(await rows.count()), 'the list is empty');
    await expect(note).toBeHidden();
    const before = await rows.count();
    const input = field ? page.locator(field) : page.locator('main input[x-model="searchQuery"]').locator('visible=true').first();
    await input.fill('no-such-thing-zzz');
    await expect(note).toBeVisible();
    await expect(note).toContainText('Nothing matches');
    await note.getByRole('button', { name: 'Show all' }).click();
    await expect(note).toBeHidden();
    await expect(rows).toHaveCount(before);
    await expect(input).toHaveValue('');
  });
}

test('8: opening the database to the internet asks first', async ({ page }) => {
  await page.goto('/mysql/remote-mysql');
  const enable = page.locator('dd button', { hasText: 'Click to Enable' });
  test.skip(!(await enable.count()), 'remote access is on');
  await expect(page.locator('#remote-warning')).toHaveCount(0);
  await enable.click();
  await expect(page.locator('[role=dialog], [role=alertdialog]').last()).toContainText('opens the database port to the whole internet');
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  await expect(page.locator('dd p.text-lg')).toHaveText('Disabled');
});

const rec = (status: string, name: string, expected: string) => ({ type: 'TXT', name, status, current: null, expected });
function mail(status: string, ns: string) {
  return {
    spf: rec(status, 'example.com', 'v=spf1 ip4:198.51.100.7 ~all'), dkim: rec(status, 'mail._domainkey.example.com', 'v=DKIM1; p=abc'),
    dmarc: rec('ok', '_dmarc.example.com', 'v=DMARC1; p=none'), mx: { ...rec('local', 'example.com', ''), type: 'MX' },
    dns: { status: ns, zone: 'example.com', nameservers: ['ns1.example.net'] },
  };
}

test('9: records for another DNS provider are counted and copied at once', async ({ page, context }) => {
  await page.goto('/emails/deliverability');
  const first = page.locator('tr[data-domain]').first();
  await first.waitFor({ timeout: 15_000 }).catch(() => {}); // the rows come after the page
  test.skip(!(await first.count()), 'the account has no domains');
  const domain = await first.getAttribute('data-domain');
  await page.route('**/emails/deliverability**output=json', r => r.fulfill({ json: r.request().url().includes(`/deliverability/${domain}`) ? { domain, ...mail('missing', 'external') } : { domains: [{ domain, ...mail('missing', 'external') }] } }));
  await page.reload();
  await expect(first.getByRole('link', { name: 'Add 2 records at your DNS provider' })).toBeVisible();

  await page.goto(`/emails/deliverability/${domain}`);
  await expect(page.locator('#recordsToAdd')).toContainText('Add 2 records at your DNS provider');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#copyRecordsBtn').click();
  await expect(page.locator('#copyRecordsBtn')).toContainText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('Name: example.com\nValue: v=spf1 ip4:198.51.100.7 ~all');
  expect(text).toContain('Name: mail._domainkey.example.com\nValue: v=DKIM1; p=abc');
  expect(text).not.toContain('_dmarc');

  // served from here: nothing to copy, the panel publishes them
  await page.unroute('**/emails/deliverability**output=json');
  await page.route('**/emails/deliverability**output=json', r => r.fulfill({ json: { domain, ...mail('missing', 'panel') } }));
  await page.reload();
  await expect(page.locator('#deliverabilityResult')).toBeVisible();
  await expect(page.locator('#recordsToAdd')).toHaveCount(0);
});

test('10: the host is the same on every database page', async ({ page }) => {
  await page.goto('/mysql/remote-mysql');
  const other = (await page.locator('#local_server').innerText()).trim();
  const php = (await page.locator('#local_server_php').count()) ? (await page.locator('#local_server_php').innerText()).trim() : other;
  expect(other).toMatch(/^(mysql|mariadb)$/);
  expect([other, 'localhost']).toContain(php);
  for (const path of ['/mysql/new', '/mysql/wizard', '/mysql/user']) {
    await page.goto(path);
    await expect(page.locator('dl > div').filter({ hasText: 'Server' }).first().locator('dd'), path).toHaveText(php);
    if (php !== other) await expect(page.locator('#otherHost'), path).toHaveText(`PHP sites connect to ${php}, Node.js, Python and other apps to ${other}.`);
  }
});

test('11: PHP versions in use are first, the rest is folded', async ({ page }) => {
  for (const path of ['/php/options', '/php/extensions']) {
    const r = await page.goto(path);
    if (r!.status() === 403) continue; // PHP extensions are off on this server
    const rows = page.locator('tr[data-version]');
    const used = await rows.evaluateAll(trs => trs.map(tr => /\d+ domains?/.test((tr as HTMLElement).textContent!)));
    test.skip(!used.some(Boolean), 'no domains');
    expect(used.lastIndexOf(true)).toBe(used.filter(Boolean).length - 1);
    await expect(rows.first()).toContainText(/\d+ domains?/);
    const more = page.locator('#show-all-versions');
    if (await more.count()) {
      expect(await rows.locator('visible=true').count()).toBe(used.filter(Boolean).length);
      await more.click();
      await expect(more).toBeHidden();
    }
    await expect(rows.locator('visible=true')).toHaveCount(used.length);
  }
});

test('12: installers start with the email of the account', async ({ page }) => {
  await page.goto('/account');
  const email = await page.locator('#email').inputValue();
  for (const app of ['wordpress', 'drupal', 'joomla']) {
    const r = await page.goto(`/${app}/install`);
    if (r!.status() === 403 || !(await page.locator('#admin_email').count())) continue;
    await expect(page.locator('#admin_email'), app).toHaveValue(email);
  }
});

test('13: sessions show the browser, the others can be logged out at once', async ({ page }) => {
  await page.goto('/account/sessions');
  const rows = page.locator('#sessions-table tbody tr');
  await expect(rows.first()).toContainText(/Chrome|API|login link/);
  const button = page.locator('#terminate-others');
  // only asked, the other workers are logged in too
  if ((await rows.count()) > 1) {
    await button.click();
    await expect(page.locator('[data-act="ok"]')).toBeVisible();
    await page.locator('[data-act="cancel"]').click();
  } else await expect(button).toHaveCount(0);
});

test('14: IP blocker shows our address and asks before blocking it', async ({ page }) => {
  const r = await page.goto('/security/ip-blocker');
  test.skip(r!.status() === 404, 'IP blocker is off on this server');
  const mine = (await page.locator('#your-ip .font-mono').innerText()).trim();
  const list = page.locator('#blocked_ips');
  const warning = page.locator('#own-ip-warning');
  await list.fill('192.0.2.1\n2001:db8::/32');
  await expect(warning).toBeHidden();
  await list.fill(`192.0.2.1\n${mine}`);
  await expect(warning).toContainText(mine);
  await list.fill(mine.includes(':') ? '::/0' : '0.0.0.0/0');
  await expect(warning).toBeVisible();
  await page.locator('#save-ips').click();
  await expect(page.getByRole('alertdialog')).toContainText('covers your own address');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

  const covers = await page.evaluate(() => {
    const c = (window as any).ipBlocker();
    return [['203.0.113.77', '203.0.113.0/24'], ['203.0.113.77', '203.0.114.0/24'], ['2001:db8:1::5', '2001:db8::/32'], ['2001:db8::5', '2001:db8:0:0:0:0:0:5'], ['2001:db8::5', '2001:db9::/32'], ['203.0.113.77', '2001:db8::/32']]
      .map(([ip, line]) => { c.yourIP = ip; c.ips = line; return !!c.blocksMe(); });
  });
  expect(covers).toEqual([true, false, true, true, false, false]);
});

test('15: both kinds of backup say what they are for', async ({ page }) => {
  const r = await page.goto('/backup-wizard');
  test.skip(r!.status() === 404, 'the backup wizard is off on this server');
  await expect(page.locator('main')).toContainText('One archive of the whole account');
  const link = page.locator('main a[href="/backups/list"]');
  if (!(await link.count())) return;
  await link.click();
  await expect(page.locator('main a[href="/backup-wizard"]')).toBeVisible();
});

test('16: the PHP version of a domain can be changed on a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/php/domains');
  await expect(page.locator('main')).toContainText('the site is down for about 10 seconds');
  await expect(page.locator('main')).not.toContainText('stop all the processes');
  test.skip(!(await page.locator('#php-domains-table select').count()), 'no domains');
  const select = await onScreen(page, '#php-domains-table select');
  const button = await onScreen(page, '#php-domains-table button[type=submit]');
  expect(button.y).toBeGreaterThanOrEqual(select.y + select.height);
});

test('17: file manager on a phone names Upload and has buttons for a finger', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/files');
  await expect(page.locator('main button', { hasText: 'Upload' }).first().getByText('Upload')).toBeVisible();
  const perm = page.locator('[data-perm-open]').locator('visible=true').first();
  if (await perm.count()) {
    const box = (await perm.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(32);
  }
});

test('18: a cron job without a record says why and can be run', async ({ page }) => {
  await page.goto('/cronjobs');
  const record = page.locator('[data-no-record]').first();
  if (!(await page.locator('#toAddActive, tbody tr').count())) test.skip(true, 'no cron jobs');
  await page.waitForLoadState('networkidle');
  test.skip(!(await record.count()), 'every job has a record');
  await record.click();
  await expect(page.getByText('The log has no run of this job.').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run now' }).locator('visible=true').first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Not in the log');
});

test('19: the quota is in MB and GB and a tiny one is pointed out', async ({ page }) => {
  await page.goto('/emails/new');
  const unit = page.locator('#format');
  test.skip(!(await unit.count()), 'no domains');
  await expect(unit.locator('option')).toHaveText(['MB', 'GB']);
  const small = page.locator('#quota_small');
  await expect(small).toBeHidden();
  await unit.selectOption('M');
  await page.locator('#gb').fill('10');
  await expect(small).toBeVisible();
  await page.locator('#gb').fill('500');
  await expect(small).toBeHidden();
});

test('20: the wizard keeps SQL folded away', async ({ page }) => {
  await page.goto('/mysql/new');
  await expect(page.locator('main')).toContainText('A database holds the content of your site');
  await page.goto('/mysql/wizard');
  const sql = page.getByText('GRANT ALL PRIVILEGES');
  await page.locator('#dbname').fill(`ux20${id}`);
  await page.locator('#username').fill(`ux20${id}`);
  await expect(sql).toBeHidden();
  await page.getByText('Show SQL').click();
  await expect(sql).toBeVisible();
});
