import { test, expect } from '@playwright/test';
import { ensureDomains } from '../../helpers';
import { panelFetch, waitForSite } from './panel';

// backup, restore and clone checks for the container apps (nodejs, python, ruby, java, dotnet), called between install and remove
// these routes look the app up by its service name, not the domain
export function appBackupTests(o: { service: string; domain: string; responds: RegExp; file: string }) {
  let date = '';

  test('backup the app and see it in the list', async ({ page }) => {
    test.setTimeout(3 * 60_000);
    await page.goto(`/website?domain=${o.domain}`);
    const run = await panelFetch(page, 'POST', `/pm2/backup/${o.service}`);
    expect(run.status, run.text).toBe(200);
    expect(run.json.status).toBe('success');
    expect(run.json.date).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
    date = run.json.date;

    const list = await panelFetch(page, 'GET', `/pm2/backups/${o.service}`);
    expect(list.status).toBe(200);
    expect(list.json).toContain(date);
  });

  test('restore brings a deleted file back', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    const folder = `/files/${o.domain}`;
    const q = new URLSearchParams({ path_param: o.domain, mode: 'permanent', filename: o.file, item_type: 'file' });
    await page.goto(folder);
    const del = await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
    expect(del.json?.success, del.text).toBe(true);

    const r = await panelFetch(page, 'POST', `/pm2/restore/${o.service}?backup_date=${date}`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.status).toBe('success');
    expect(r.json.warning, 'container did not come back after the restore').toBeUndefined();

    await page.goto(folder);
    await expect(page.locator(`#filemanager_table tbody tr[data-file="${o.file}"]`)).toBeVisible();
    await waitForSite(page, `https://${o.domain}/`, o.responds);
  });

  test('backup, restore and clone refuse bad input', async ({ page }) => {
    await page.goto(`/website?domain=${o.domain}`);
    for (const bad of ['../../etc', '2026-01-01', '']) {
      const r = await panelFetch(page, 'POST', `/pm2/restore/${o.service}?backup_date=${encodeURIComponent(bad)}`);
      expect(r.status, `backup_date=${bad}`).toBe(400);
    }
    expect((await panelFetch(page, 'POST', `/pm2/restore/${o.service}?backup_date=1999-01-01_00-00-00`)).status).toBe(404);
    expect((await panelFetch(page, 'POST', '/pm2/backup/nosuchservicexyz')).status).toBe(404);
    expect((await panelFetch(page, 'GET', '/pm2/backups/nosuchservicexyz')).status).toBe(404);
    expect((await panelFetch(page, 'POST', '/pm2/clone/nosuchservicexyz', {}, { form: true })).status).toBe(404);
    expect((await panelFetch(page, 'POST', `/pm2/clone/${o.service}`, {}, { form: true })).status).toBe(400);
    const noDomain = await panelFetch(page, 'POST', `/pm2/clone/${o.service}`,
      { target_domain_id: '999999999', target_service_name: 'pwclone', startup_file: 'x' }, { form: true });
    expect(noDomain.status).toBe(400);
  });
}

// clones the app into a folder of another domain, checks that it answers there and removes the clone
export function appCloneTest(o: { service: string; installUrl: string; startupFile: string; responds: RegExp }) {
  const target = 'extras.tests.openpanel.org';
  // the pm2 routes match part of the service name, so the clone's can't contain the original's
  const name = `pwklon${o.service.slice(0, 4)}`;

  test('clone the app to another domain', async ({ page, browser }, testInfo) => {
    test.setTimeout(8 * 60_000);
    await ensureDomains(browser, testInfo, target);
    await page.goto(o.installUrl);
    const domainId = await page.locator('#domain_id option').filter({ hasText: target }).first().getAttribute('value');
    const clone = await panelFetch(page, 'POST', `/pm2/clone/${o.service}`, {
      target_domain_id: domainId!, target_subdirectory: name, target_service_name: name,
      startup_file: `/var/www/html/${target}/${name}/${o.startupFile}`,
    }, { form: true });
    try {
      expect(clone.status, clone.text).toBe(200);
      expect(clone.json.target).toBe(`${target}/${name}`);
      await waitForSite(page, `https://${target}/${name}/`, o.responds);
    } finally {
      await page.goto('/sites');
      await panelFetch(page, 'POST', `/pm2/delete/${target}/${name}`);
      const q = new URLSearchParams({ path_param: target, mode: 'permanent', filename: name, item_type: 'directory' });
      await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
    }
    await page.goto('/sites');
    await expect(page.getByRole('row').filter({ hasText: `${target}/${name}` })).toHaveCount(0);
  });
}
