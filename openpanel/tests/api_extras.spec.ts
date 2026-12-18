import { test, expect, type APIRequestContext } from '@playwright/test';
import { apiClient, makeFolder, panelFetch, runId, trashItems, writeFile } from './lib/panel';

// what these endpoints answer, api_all_endpoints.spec.ts already checks that every route needs a token and no GET breaks

const id = runId();
const NOT_MINE = 'definitely-not-owned-domain.example';
let api: APIRequestContext;

test.beforeAll(async () => { api = await apiClient(); });
test.afterAll(async () => { await api.dispose(); });

test('hosting and server info', async () => {
  const info = await (await api.get('/api/hosting/info')).json();
  for (const k of ['ip', 'node', 'release', 'system', 'uptime', 'load_avg']) expect(info[k], k).toBeTruthy();
  const plan = await (await api.get('/api/hosting/plan')).json();
  for (const k of ['plan_domains_limit', 'plan_websites_limit', 'plan_disk_limit', 'plan_webserver']) expect(plan, k).toHaveProperty(k);
  const ports = await (await api.get('/api/hosting/ports')).json();
  expect(ports).toHaveProperty('remote_mysql_port');
  const server = await (await api.get('/api/server/info')).json();
  expect(server.info.ip).toBe(info.ip);
  expect(server.plan.plan_webserver).toBe(plan.plan_webserver);
});

test('trash: list, restore and delete one item', async ({ page }) => {
  const dir = `apitrash_${id}`;
  const keep = `apikeep_${id}.txt`;
  const gone = `apigone_${id}.txt`;
  await makeFolder(page, '', dir);
  try {
    await writeFile(page, `${dir}/${keep}`, 'keep');
    await writeFile(page, `${dir}/${gone}`, 'gone');
    await trashItems(page, dir, [{ name: keep }, { name: gone }]);

    const list = await (await api.get('/api/trash')).text();
    expect(list).toContain(keep);
    expect(list).toContain(gone);

    const restored = await (await api.post(`/api/trash/restore?filename=${keep}`)).json();
    expect(restored.success, JSON.stringify(restored)).toBe(true);
    const deleted = await (await api.delete(`/api/trash/delete?filename=${gone}`)).json();
    expect(deleted.success, JSON.stringify(deleted)).toBe(true);

    const after = await (await api.get('/api/trash')).text();
    expect(after).not.toContain(keep);
    expect(after).not.toContain(gone);
    await page.goto(`/files/${dir}`);
    await expect(page.locator(`#filemanager_table tbody tr[data-file="${keep}"]`)).toBeVisible();
    await expect(page.locator(`#filemanager_table tbody tr[data-file="${gone}"]`)).toHaveCount(0);
  } finally {
    const q = new URLSearchParams({ path_param: '', mode: 'permanent', filename: dir, item_type: 'directory' });
    await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  }
});

test('deploy: detect a repository and refuse bad ones', async () => {
  test.setTimeout(90_000);
  const ok = await api.post('/api/deploy/detect', { data: { repo_url: 'https://github.com/stefanpejcic/nodejs-helloworld' } });
  expect(ok.status(), await ok.text()).toBe(200);
  expect((await ok.json()).app_type).toBe('nodejs');
  for (const repo_url of ['', 'file:///etc/passwd', '--upload-pack=id']) {
    expect((await api.post('/api/deploy/detect', { data: { repo_url } })).status(), repo_url).toBe(400);
  }
  expect((await api.get(`/api/deploy/status?site=${NOT_MINE}`)).status()).toBe(403);
});

test('php apps refuse domains that are not yours', async () => {
  expect((await api.get(`/api/php/apps/logs/${NOT_MINE}`)).status()).toBe(403);
  expect((await api.post(`/api/php/apps/composer-install/${NOT_MINE}`)).status()).toBe(403);
  expect((await api.post(`/api/php/apps/composer-update/${NOT_MINE}`)).status()).toBe(403);
  expect((await api.delete(`/api/php/apps/${NOT_MINE}`)).status()).toBe(403);
});

// the registered list decides which apps have which route
test('cms site routes refuse a site id that is not yours', async () => {
  test.setTimeout(3 * 60_000);
  const { endpoints } = await (await api.get('/api/endpoints')).json();
  const wrong: string[] = [];
  let checked = 0;
  for (const e of endpoints as { path: string; methods: string[] }[]) {
    if (!/^\/api\/[a-z]+\/sites\/\{site_id\}(\/(clone|update|cache|scheduler))?$/.test(e.path)) continue;
    for (const method of e.methods) {
      // enough of a body to get past the required fields of a clone or scheduler call
      const res = await api.fetch(e.path.replace('{site_id}', '999999999'), {
        method, data: method === 'GET' ? undefined : { target_domain: NOT_MINE, enabled: false },
      });
      checked++;
      if (![400, 403, 404].includes(res.status())) wrong.push(`${method} ${e.path} -> ${res.status()} ${(await res.text()).slice(0, 120)}`);
    }
  }
  console.log(`${checked} site routes checked`);
  expect(checked).toBeGreaterThan(10);
  expect(wrong).toEqual([]);
});
