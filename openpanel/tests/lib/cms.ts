import { test, expect } from '@playwright/test';
import { runInstaller } from '../../helpers';
import { openSiteTab } from '../../site-tabs';
import { panelFetch, waitForSite } from './panel';

// the site actions every cmsapp module shares (internal/modules/cmsapp/register.go), called from each app spec between install and remove
// features lists only what that app registers, the rest of its routes aren't there

export type CmsFeature = 'cache' | 'logs' | 'versions' | 'maintenance' | 'backups' | 'clone';

const NOT_MINE = 'definitely-not-owned-domain.example';

// path: a page anyone may open, Drupal's standard profile makes / the admin welcome page (403 for visitors) until there's content
export function cmsSharedTests(slug: string, domain: string, features: CmsFeature[], opts: { docroot?: string; responds?: RegExp; path?: string } = {}) {
  const docroot = opts.docroot ?? `/var/www/html/${domain}`;
  const site = `domain=${encodeURIComponent(domain)}&docroot=${encodeURIComponent(docroot)}`;
  const has = (f: CmsFeature) => features.includes(f);

  if (has('cache')) {
    test(`${slug}: clear cache`, async ({ page }) => {
      test.setTimeout(2 * 60_000);
      await page.goto(`/website?domain=${domain}`);
      let r = await panelFetch(page, 'POST', `/${slug}/cache?${site}`);
      if (r.status === 500) {
        // right after the install the app's own first cron can get in the way, seen on drupal
        console.warn(`WARNING: ${slug} cache clear failed, trying once more: ${r.text.slice(-300)}`);
        await page.waitForTimeout(20_000);
        r = await panelFetch(page, 'POST', `/${slug}/cache?${site}`);
      }
      // the reason is at the end, after the warnings
      expect(r.status, r.text.slice(-3000)).toBe(200);
      expect(r.json?.error).toBeFalsy();
      const other = await panelFetch(page, 'POST', `/${slug}/cache?domain=${NOT_MINE}&docroot=${encodeURIComponent(docroot)}`);
      expect(other.status).toBe(400);
    });
  }

  if (has('logs')) {
    test(`${slug}: logs tab`, async ({ page }) => {
      await page.goto(`/website?domain=${domain}`);
      const r = await panelFetch(page, 'GET', `/${slug}/logs?${site}`);
      expect(r.status, r.text.slice(0, 500)).toBe(200);
      expect(r.text.length).toBeGreaterThan(0);
      // the docroot ends up in a shell command, a newline or a path outside the site is refused
      for (const bad of [`${docroot}\nrm -rf /`, '/etc', '/var/www/html/../../etc']) {
        const res = await panelFetch(page, 'GET', `/${slug}/logs?domain=${encodeURIComponent(domain)}&docroot=${encodeURIComponent(bad)}`);
        expect(res.status, JSON.stringify(bad)).toBe(400);
      }
      expect((await panelFetch(page, 'GET', `/${slug}/logs?domain=${NOT_MINE}&docroot=${encodeURIComponent(docroot)}`)).status).toBe(400);
    });
  }

  if (has('versions')) {
    test(`${slug}: available versions for the update tab`, async ({ page }) => {
      await page.goto(`/website?domain=${domain}`);
      const r = await panelFetch(page, 'GET', `/${slug}/versions`);
      // github's api allows 60 calls an hour per ip, repeated runs run out
      test.skip(r.status === 500 && /rate limit|403/i.test(r.text), 'github rate limit');
      expect(r.status, r.text.slice(0, 500)).toBe(200);
      const list = r.json?.versions ?? r.json;
      expect(Array.isArray(list), r.text.slice(0, 300)).toBe(true);
      expect(list.length).toBeGreaterThan(0);
    });
  }

  if (has('maintenance')) {
    test(`${slug}: maintenance mode on and off`, async ({ page }) => {
      test.setTimeout(3 * 60_000);
      await page.goto(`/website?domain=${domain}`);
      const before = await panelFetch(page, 'GET', `/${slug}/maintenance?${site}`);
      expect(before.status, before.text).toBe(200);
      expect(['enabled', 'disabled']).toContain(before.json.status);

      try {
        const on = await panelFetch(page, 'POST', `/${slug}/maintenance?${site}`, { action: 'enable' }, { form: true });
        expect(on.status, on.text).toBe(200);
        expect(on.json.status).toBe('enabled');
        expect((await panelFetch(page, 'GET', `/${slug}/maintenance?${site}`)).json.status).toBe('enabled');
      } finally {
        const off = await panelFetch(page, 'POST', `/${slug}/maintenance?${site}`, { action: 'disable' }, { form: true });
        expect(off.status, off.text).toBe(200);
        expect(off.json.status).toBe('disabled');
      }
      expect((await panelFetch(page, 'GET', `/${slug}/maintenance?${site}`)).json.status).toBe('disabled');

      const bad = await panelFetch(page, 'POST', `/${slug}/maintenance?${site}`, { action: 'explode' }, { form: true });
      expect(bad.status).toBe(400);
      const other = await panelFetch(page, 'POST', `/${slug}/maintenance?domain=${NOT_MINE}&docroot=${encodeURIComponent(docroot)}`, { action: 'enable' }, { form: true });
      expect(other.status).toBe(400);
      await waitForSite(page, `https://${domain}${opts.path ?? '/'}`, opts.responds);
    });
  }

  if (has('backups')) {
    let date = '';
    test(`${slug}: run a backup and see it in the list`, async ({ page }) => {
      test.setTimeout(5 * 60_000);
      await page.goto(`/website?domain=${domain}`);
      const before = await panelFetch(page, 'GET', `/${slug}/backup/get_dates/${domain}?docroot=${encodeURIComponent(docroot)}`);
      expect(before.status, before.text).toBe(200);
      const had = new Set(((before.json ?? []) as any[]).map(d => d.date));

      const run = await panelFetch(page, 'POST', `/${slug}/backup/run/${domain}?docroot=${encodeURIComponent(docroot)}&backup_files=true&backup_database=true`);
      expect(run.status, run.text.slice(0, 500)).toBe(200);
      expect(run.text).toContain('Backup completed successfully!');

      const after = await panelFetch(page, 'GET', `/${slug}/backup/get_dates/${domain}?docroot=${encodeURIComponent(docroot)}`);
      const fresh = ((after.json ?? []) as any[]).filter(d => !had.has(d.date));
      expect(fresh.length, after.text).toBe(1);
      expect(fresh[0].hasFilesBackup, after.text).toBe(true);
      // apps with a database say so, files-only apps leave the key out
      if ('hasDbBackup' in fresh[0]) expect(fresh[0].hasDbBackup, after.text).toBe(true);
      date = fresh[0].date;
    });

    test(`${slug}: restore that backup`, async ({ page }) => {
      test.setTimeout(5 * 60_000);
      test.skip(!date, 'no backup was made');
      await page.goto(`/website?domain=${domain}`);
      const r = await panelFetch(page, 'POST', `/${slug}/backup/restore/${domain}?docroot=${encodeURIComponent(docroot)}&backup_date=${encodeURIComponent(date)}`);
      expect(r.status, r.text.slice(0, 500)).toBe(200);
      await waitForSite(page, `https://${domain}${opts.path ?? '/'}`, opts.responds);
    });

    test(`${slug}: backup routes refuse other domains and odd input`, async ({ page }) => {
      await page.goto(`/website?domain=${domain}`);
      expect((await panelFetch(page, 'GET', `/${slug}/backup/get_dates/${NOT_MINE}`)).status).toBe(403);
      expect((await panelFetch(page, 'POST', `/${slug}/backup/run/${NOT_MINE}?docroot=${encodeURIComponent(docroot)}&backup_files=true`)).status).toBe(403);
      expect((await panelFetch(page, 'POST', `/${slug}/backup/restore/${NOT_MINE}?backup_date=2026-01-01_00-00-00`)).status).toBe(403);
      for (const d of ['../../etc', '2026-01-01', 'x;id']) {
        const res = await panelFetch(page, 'POST', `/${slug}/backup/restore/${domain}?docroot=${encodeURIComponent(docroot)}&backup_date=${encodeURIComponent(d)}`);
        expect(res.status, d).toBe(400);
      }
      const nothing = await panelFetch(page, 'POST', `/${slug}/backup/run/${domain}?docroot=${encodeURIComponent(docroot)}`);
      expect(nothing.status).toBe(400);
      const badRoot = await panelFetch(page, 'POST', `/${slug}/backup/run/${domain}?docroot=${encodeURIComponent('/etc')}&backup_files=true`);
      expect(badRoot.status).not.toBe(200);
    });
  }

  if (has('clone')) {
    test(`${slug}: clone refuses missing fields and domains that are not yours`, async ({ page }) => {
      await page.goto(`/website?domain=${domain}`);
      const empty = await panelFetch(page, 'POST', `/${slug}/clone`, {}, { form: true });
      expect([400, 404], empty.text).toContain(empty.status);
      const other = await panelFetch(page, 'POST', `/${slug}/clone`, {
        source_domain: domain, target_domain: NOT_MINE, source_folder: docroot, subdirectory: '',
      }, { form: true });
      expect(other.status, other.text).not.toBe(200);
      const traversal = await panelFetch(page, 'POST', `/${slug}/clone`, {
        source_domain: domain, target_domain: domain, source_folder: docroot, subdirectory: '../../../etc',
      }, { form: true });
      expect(traversal.status, traversal.text).not.toBe(200);
    });
  }
}

// a whole install -> check -> remove spec for a cmsapp module, the newer apps are all the same shape as joomla.spec.ts
export function cmsInstallerSpec(o: {
  slug: string;
  name: string;
  domain: string;
  features: CmsFeature[];
  // install form fields besides the domain, filled when the page has them and they're empty
  fields?: Record<string, string>;
  responds?: RegExp;
  login?: boolean;
  timeout?: number;
  extra?: () => void;
}) {
  const timeout = o.timeout ?? 13 * 60_000;

  test.describe.configure({ mode: 'serial' });
  test.setTimeout(timeout + 2 * 60_000);

  test.describe(`${o.name} autoinstaller`, () => {
    test('1. install app', async ({ page }) => {
      const res = await page.goto(`/${o.slug}/install`);
      test.skip(!res?.ok() || !page.url().includes(`/${o.slug}/install`), `${o.name} is not on this plan`);
      await page.locator('#domain_id').selectOption({ label: o.domain });
      const defaults: Record<string, string> = {
        site_name: `My ${o.name} Site`, site_title: `My ${o.name} Site`, board_name: `My ${o.name} Board`,
        admin_email: `admin@${o.domain}`, admin_password: `Pw-${Math.random().toString(36).slice(2, 10)}-Aa9!`, ...o.fields,
      };
      for (const [id, value] of Object.entries(defaults)) {
        const input = page.locator(`#${id}`);
        if (!(await input.count()) || !(await input.isVisible()) || !(await input.isEditable())) continue;
        if ((await input.inputValue()) === '') await input.fill(value);
      }
      await runInstaller(page, o.slug, timeout);
    });

    test('2. verify app appears on /sites', async ({ page }) => {
      await page.goto('/sites');
      const row = page.locator(`tr[id="site-row-${o.domain}"]`).or(page.getByRole('row').filter({ hasText: o.domain })).first();
      await expect(row).toBeVisible();
      await row.getByRole('link', { name: 'Manage', exact: true }).click();
      await expect(page).toHaveURL(`/website?domain=${o.domain}`);
    });

    test('3. verify app is responding', async ({ page }) => {
      await waitForSite(page, `https://${o.domain}/`, o.responds);
    });

    if (o.login) {
      test('4. admin auto-login link generation works', async ({ page }) => {
        await page.goto(`/website?domain=${o.domain}`);
        await page.locator(`#${o.slug}_login_button`).click();
        await expect(page.getByText(/auto-login link/i)).toBeVisible({ timeout: 30_000 });
      });
    }

    cmsSharedTests(o.slug, o.domain, o.features, { responds: o.responds });

    o.extra?.();

    test('9. remove app', async ({ page }) => {
      test.setTimeout(3 * 60_000);
      await page.goto(`/website?domain=${o.domain}`);
      await openSiteTab(page, 'remove');
      await page.getByRole('button', { name: 'Delete Application' }).click();
      // the small file based apps ask in a dialog, the rest with a second button on the tab
      const confirm = page.getByRole('button', { name: 'Confirm delete' })
        .or(page.locator('[role=alertdialog] button[data-act="ok"], [role=dialog] button[data-act="ok"]')).first();
      await confirm.click({ timeout: 10_000 });
      await page.waitForURL('/sites', { timeout: 120_000 });
      await expect(page.getByRole('row').filter({ hasText: o.domain })).toHaveCount(0);
    });
  });
}
