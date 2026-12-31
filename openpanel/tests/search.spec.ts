import { test, expect } from '@playwright/test';
import { apiClient, makeFolder, panelFetch, runId, writeFile } from './lib/panel';

// /json/search/{what}, what the header search box asks while you type (and /api/search/{what} for the api)

const id = runId();
const DIR = `searchtest_${id}`;
const FILE = `needle_${id}.txt`;
const SUB = `haystack_${id}`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await makeFolder(page, '', DIR);
  await makeFolder(page, DIR, SUB);
  await writeFile(page, `${DIR}/${SUB}/${FILE}`, 'find me');
  await writeFile(page, `${DIR}/${SUB}/other_${id}.php`, '<?php');
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' });
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  await page.close();
});

test('files are found by part of the name, with their folder', async ({ page }) => {
  const r = await panelFetch(page, 'GET', `/json/search/files?q=${encodeURIComponent(`needle_${id}`)}`);
  expect(r.status, r.text).toBe(200);
  expect(r.json).toEqual([{ name: FILE, path: `${DIR}/${SUB}` }]);

  // ext narrows it down, case doesn't matter
  const php = await panelFetch(page, 'GET', `/json/search/files?q=${id}&ext=.PHP`);
  expect(php.json.map((f: any) => f.name)).toEqual([`other_${id}.php`]);

  // folder= starts the search lower down
  const inFolder = await panelFetch(page, 'GET', `/json/search/files?q=${id}&folder=${encodeURIComponent(`${DIR}/${SUB}`)}`);
  expect(inFolder.json.length).toBe(2);
});

test('folders are found the same way', async ({ page }) => {
  const r = await panelFetch(page, 'GET', `/json/search/folders?q=${encodeURIComponent(SUB)}`);
  expect(r.status).toBe(200);
  expect(r.json).toEqual([{ name: SUB, path: `${DIR}/${SUB}` }]);
});

test('search can not leave the website files', async ({ page }) => {
  for (const what of ['files', 'folders']) {
    for (const folder of ['../../../../etc', '/../../..', '../../']) {
      const r = await panelFetch(page, 'GET', `/json/search/${what}?q=passwd&folder=${encodeURIComponent(folder)}`);
      expect(r.status, `${what} folder=${folder}: ${r.text}`).toBe(400);
    }
  }
  // an absolute path is joined under the files, so it just finds nothing
  const abs = await panelFetch(page, 'GET', `/json/search/files?q=passwd&folder=${encodeURIComponent('/etc')}`);
  expect(abs.json ?? []).toEqual([]);
});

test('features lists only pages this account can open', async ({ page }) => {
  const r = await panelFetch(page, 'GET', '/json/search/features');
  expect(r.status).toBe(200);
  expect(Array.isArray(r.json)).toBe(true);
  expect(r.json.length).toBeGreaterThan(0);
  // without a search word every page is listed
  expect(r.json.length).toBeLessThanOrEqual(300);
  // every hit has to open without a 403
  for (const f of r.json.slice(0, 5)) {
    const link = f.link || f.url || f.route;
    if (!link || !link.startsWith('/')) continue;
    const res = await page.request.get(link, { failOnStatusCode: false });
    expect(res.status(), link).not.toBe(403);
  }
});

test('unknown search types are a 404', async ({ page }) => {
  for (const what of ['nope', 'users', '..', 'files%2F..']) {
    const r = await panelFetch(page, 'GET', `/json/search/${what}?q=a`);
    expect(r.status, what).toBe(404);
  }
});

test('enterprise search types list the account\'s own things or say not available', async ({ page }) => {
  const domains = await panelFetch(page, 'GET', '/json/search/domains?q=tests.openpanel.org');
  if (domains.status === 403) {
    expect(domains.json.error).toMatch(/not available/i);
    console.log('community edition, enterprise search types are refused');
    return;
  }
  expect(domains.status).toBe(200);
  const names = (domains.json as any[]).map(d => d.name ?? d.domain_url ?? '');
  expect(names.some(n => n.includes('shared.tests.openpanel.org') || n.includes('tests.openpanel.org'))).toBe(true);
  for (const what of ['emails', 'ftp', 'containers', 'services', 'crons', 'mysql_databases', 'websites']) {
    const r = await panelFetch(page, 'GET', `/json/search/${what}?q=a`);
    expect([200, 403], `${what}: ${r.text.slice(0, 200)}`).toContain(r.status);
    // ftp and a few others answer null instead of [] when there's nothing, the search box copes with (list || [])
    if (r.status === 200) expect(r.json === null || Array.isArray(r.json), what).toBe(true);
  }
});

test('api search works with a token', async () => {
  const api = await apiClient();
  const res = await api.get(`/api/search/files?q=${encodeURIComponent(`needle_${id}`)}`);
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual([{ name: FILE, path: `${DIR}/${SUB}` }]);
  expect((await api.get('/api/search/files?q=x&folder=..%2F..%2F..')).status()).toBe(400);
  await api.dispose();
});
