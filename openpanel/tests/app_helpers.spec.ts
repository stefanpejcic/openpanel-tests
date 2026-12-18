import { test, expect } from '@playwright/test';
import { apiClient, makeFolder, panelFetch, runId, writeFile } from './lib/panel';

// the lookups behind the nodejs/python/ruby/java/dotnet install forms

const DIR = `apphelpers_${runId()}`;

test('versions for every runtime', async ({ page }) => {
  await page.goto('/dashboard');
  const api = await apiClient();
  for (const type of ['nodejs', 'python', 'ruby', 'java', 'dotnet']) {
    const r = await panelFetch(page, 'GET', `/docker/tags/${type}`);
    expect(r.status, `${type}: ${r.text.slice(0, 200)}`).toBe(200);
    expect(r.json.length, type).toBeGreaterThan(0);
    expect(r.json[0].latest, type).toMatch(/^\d+/);
    expect((await api.get(`/api/docker/tags/${type}`)).status(), `api ${type}`).toBe(200);
  }
  expect((await panelFetch(page, 'GET', '/docker/tags/perl')).status).toBe(400);
  await api.dispose();
});

test('startup file check', async ({ page }) => {
  await makeFolder(page, '', DIR);
  await writeFile(page, `${DIR}/app.js`, '// app');
  const check = (file: string) => panelFetch(page, 'POST', '/json/check_if_file_exists', { file }, { form: true });
  try {
    expect((await check(`/var/www/html/${DIR}/app.js`)).json.exists).toBe(true);
    expect((await check(`${DIR}/app.js`)).json.exists).toBe(true);
    expect((await check(`/var/www/html/${DIR}/nope.js`)).json.exists).toBe(false);
    expect((await check('')).status).toBe(400);
    expect((await check(`${DIR}/app.txt`)).status).toBe(400);
    expect((await check('../../../../../../etc/passwd')).status).toBe(400);
  } finally {
    const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: DIR, item_type: 'directory' });
    await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  }
});

test('startup file detection from a git repository', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/dashboard');
  const detect = (git_repo_url: string, app_type: string) =>
    panelFetch(page, 'POST', '/json/detect_git_startup_file', { git_repo_url, app_type }, { form: true });

  const ok = await detect('https://github.com/stefanpejcic/nodejs-helloworld', 'nodejs');
  test.skip(ok.status === 403, 'git is not on this plan');
  expect(ok.status, ok.text).toBe(200);
  expect(ok.json.startup_file, ok.text).toMatch(/\.js$/);

  for (const url of ['', 'file:///etc', '--upload-pack=id', 'not a url']) {
    expect((await detect(url, 'nodejs')).status, url).toBe(400);
  }
  expect((await detect('https://github.com/stefanpejcic/nodejs-helloworld', 'perl')).status).toBe(400);
});
