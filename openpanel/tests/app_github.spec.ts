import { test, expect, type Page } from '@playwright/test';
import { ensureDomains, expectInstallSuccess, panelOlderThan } from '../helpers';
import { apiClient, panelFetch } from './lib/panel';

// install forms with a repository of a connected GitHub account, OpenPanel discussion #1535
// GITHUB_TOKEN_TEST in .env is optional, a token that can read public repositories is enough for the real install

const TYPES = ['nodejs', 'python', 'ruby', 'java', 'dotnet'];
const DOMAIN = 'waf.tests.openpanel.org';
const APP = 'pwgithub';
const REPO = 'stefanpejcic/nodejs-helloworld';
const TOKEN = process.env.GITHUB_TOKEN_TEST;

const PLAN = {
  app_type: 'nodejs', framework: 'next', start_cmd: 'npm run build && HOST=0.0.0.0 PORT=3000 npm start',
  install_dependencies: true, port: 3000, version: 'latest', notes: ['npm run build runs on every start.'],
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

// a build of the next version still reports the old number, so look for the form as well
async function openForm(page: Page, type: string) {
  await page.goto(`/${type}/install`);
  if (!(await page.locator('#via-github').count())) {
    test.skip(await panelOlderThan(page, '2.1.3'), 'needs OpenPanel 2.1.3');
    await page.goto(`/${type}/install`);
  }
  await page.locator('#open_git_repo_field').click();
  await expect(page.locator('#git_repo_field')).toBeVisible();
}

async function fakeGithub(page: Page, plan: object = PLAN) {
  await page.route('**/git/github/accounts.json', r => r.fulfill({ json: { accounts: [{ id: 'a1', login: 'demo', title: 'demo' }], repos: {} } }));
  await page.route('**/git/github/repos.json*', r => r.fulfill({ json: { repos: [
    { full_name: 'demo/shop', private: true, description: 'Next.js shop', default_branch: 'main' },
    { full_name: 'demo/api', private: false, default_branch: 'main' },
  ] } }));
  await page.route('**/git/github/branches.json*', r => r.fulfill({ json: { branches: ['develop', 'main'], default_branch: 'main' } }));
  await page.route('**/json/detect_github_app', r => r.fulfill({ json: plan }));
}

// keeps the form post in the browser and returns its fields
async function capturePost(page: Page) {
  const posts: Record<string, string>[] = [];
  await page.route('**/nodejs/install', async r => {
    if (r.request().method() !== 'POST') return r.fallback();
    const body = r.request().postData() ?? '';
    posts.push(Object.fromEntries([...body.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)/g)].map(m => [m[1], m[2]])));
    await r.fulfill({ contentType: 'application/x-ndjson', body: '{"error":"stopped by the test"}\n' });
  });
  return posts;
}

for (const type of TYPES) {
  test(`${type}: without an account the form links to the Git page`, async ({ page }) => {
    await page.route('**/git/github/accounts.json', r => r.fulfill({ json: { accounts: [], repos: {} } }));
    await openForm(page, type);
    await page.locator('#via-github').click();
    await expect(page.locator('#github_source').getByRole('link', { name: 'Connect a GitHub account' })).toHaveAttribute('href', '/git?accounts=1');
  });
}

test('Git opens on the GitHub account when one is connected, else on the URL', async ({ page }) => {
  await page.route('**/git/github/accounts.json', r => r.fulfill({ json: { accounts: [], repos: {} } }));
  await openForm(page, 'nodejs');
  await expect(page.locator('#git_repo_url')).toBeVisible();
  await page.unroute('**/git/github/accounts.json');

  await fakeGithub(page);
  await openForm(page, 'nodejs');
  await expect(page.locator('#gh-opt-0')).toBeVisible();
  await expect(page.locator('#git_repo_url')).toBeHidden();
});

test('the link opens the form for connecting an account', async ({ page }) => {
  await openForm(page, 'nodejs');
  await page.goto('/git?accounts=1');
  await expect(page.locator('#account_token')).toBeVisible();
});

test('Add repository on the Git page opens on the GitHub account when one is connected', async ({ page }) => {
  await openForm(page, 'nodejs');
  const connected = (await panelFetch(page, 'GET', '/git/github/accounts.json')).json.accounts.length > 0;
  await page.goto('/git');
  await page.locator('#add-repository').click();
  await expect(page.locator('#via-github')).toHaveAttribute('aria-pressed', String(connected));
  await expect(page.locator('#remote_url')).toBeVisible({ visible: !connected });
  if (connected) await expect(page.locator('#gh-opt-0')).toBeVisible({ timeout: 45_000 });
});

test('a picked repository fills in the form and is sent with it', async ({ page }) => {
  await fakeGithub(page);
  const posts = await capturePost(page);
  await openForm(page, 'nodejs');
  await page.locator('#service_name').fill(APP);
  await page.locator('#domain_id').selectOption({ label: DOMAIN });
  await page.locator('#via-github').click();
  await expect(page.locator('#gh-opt-0')).toBeVisible();
  await expect(page.locator('#startup_file'), 'startup fields come after the repository').toBeHidden();

  await page.locator('#installButton').click();
  await expect(page.locator('#github_source [role=alert]').filter({ hasText: 'Select a repository' })).toBeVisible();
  expect(posts, 'nothing is installed without a repository').toHaveLength(0);

  await page.locator('#gh-opt-0').click();
  await expect(page.locator('#custom_cmd')).toHaveValue(PLAN.start_cmd);
  await expect(page.locator('#port')).toHaveValue('3000');
  await expect(page.locator('#startup_file')).toHaveValue('');

  await page.locator('#installButton').click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ account: 'a1', github_repo: 'demo/shop', branch: 'main', custom_cmd: PLAN.start_cmd });
  expect(posts[0]).not.toHaveProperty('git_repo_url');
});

test('the startup file follows the domain and subfolder', async ({ page }) => {
  await fakeGithub(page, { app_type: 'nodejs', framework: 'nodejs', startup_file: '/var/www/html/server.js', port: 3000, version: '', install_dependencies: false });
  await openForm(page, 'nodejs');
  await page.locator('#via-github').click();
  await page.locator('#gh-opt-1').click();
  await expect(page.locator('#startup_file')).toHaveValue(/\/server\.js$/);
  await page.locator('#domain_id').selectOption({ label: DOMAIN });
  await page.locator('#subdirectory').fill('shop');
  await expect(page.locator('#startup_file')).toHaveValue(`/var/www/html/${DOMAIN}/shop/server.js`);
  await expect(page.locator('#requirements')).not.toBeChecked();
});

test('a repository is not sent after switching to a URL or to files in the folder', async ({ page }) => {
  await fakeGithub(page);
  const posts = await capturePost(page);
  for (const leave of ['url', 'folder']) {
    await openForm(page, 'nodejs');
    await page.locator('#service_name').fill(APP);
    await page.locator('#domain_id').selectOption({ label: DOMAIN });
    await page.locator('#via-github').click();
    await page.locator('#gh-opt-0').click();
    await expect(page.locator('#custom_cmd')).toHaveValue(PLAN.start_cmd);
    if (leave === 'url') await page.locator('#git_repo_field').getByRole('button', { name: 'Repository URL' }).click();
    else await page.locator('#use_folder_files').click();
    if (leave === 'url') await page.locator('#git_repo_url').fill('https://github.com/stefanpejcic/nodejs-helloworld.git');
    await page.locator('#startup_file').fill(`/var/www/html/${DOMAIN}/app.js`);
    const before = posts.length;
    await page.locator('#installButton').click();
    await expect.poll(() => posts.length, leave).toBe(before + 1);
    expect(posts[before], leave).not.toHaveProperty('github_repo');
    expect(posts[before], leave).not.toHaveProperty('account');
  }
});

test('the server refuses bad input', async ({ page }) => {
  await openForm(page, 'nodejs');
  const detect = (o: Record<string, string>) =>
    panelFetch(page, 'POST', '/json/detect_github_app', { account: 'nope', github_repo: REPO, branch: '', app_type: 'nodejs', ...o }, { form: true });
  expect((await detect({ app_type: 'perl' })).status).toBe(400);
  expect((await detect({ branch: '--upload-pack=id' })).status).toBe(400);
  expect((await detect({})).json.error).toContain('no longer connected');

  // API tokens can be limited to one app type, so they don't reach the GitHub accounts
  const api = await apiClient();
  const domainId = await page.locator('#domain_id option', { hasText: DOMAIN }).first().getAttribute('value');
  const res = await api.post('/api/nodejs/install', { form: { service_name: APP, domain_id: domainId!, subdirectory: APP, account: 'nope', github_repo: REPO } });
  expect(await res.text()).toContain('can only be picked in the panel');
  await api.dispose();
});

async function removeApp(page: Page) {
  await page.goto('/dashboard');
  await panelFetch(page, 'POST', `/pm2/delete/${DOMAIN}/${APP}`, {}, { form: true });
  const q = new URLSearchParams({ path_param: DOMAIN, mode: 'permanent', filename: APP, item_type: 'directory' });
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
}

test('a repository URL is downloaded once, the install moves that copy', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await openForm(page, 'nodejs');
  await page.locator('#service_name').fill(APP);
  // unlike with an account, only the startup file is filled in
  await page.locator('#port').fill('3000');
  await page.locator('#domain_id').selectOption({ label: DOMAIN });
  await page.locator('#subdirectory').fill(APP);
  await page.locator('#git_repo_field').getByRole('button', { name: 'Repository URL' }).click();
  await page.locator('#git_repo_url').fill(`https://github.com/${REPO}.git`);
  await page.locator('#git_repo_url').blur();
  await expect(page.locator('#git-detect-result')).toContainText('Detected startup file', { timeout: 60_000 });
  await expect(page.locator('#startup_file')).toHaveValue(new RegExp(`/${DOMAIN}/${APP}/.+\\.js$`));
  await page.locator('#requirements').check({ force: true });
  try {
    await page.locator('#installButton').click();
    await expect(page.getByText(/setup completed/i).and(page.locator(':not(pre)'))).toBeVisible({ timeout: 180_000 });
    await expectInstallSuccess(page);
    await expect(page.locator('#installLog')).toContainText('already downloaded');
    await expect.poll(async () => (await page.request.get(`https://${DOMAIN}/${APP}/`)).status(), { timeout: 150_000 }).toBeLessThan(500);
  } finally {
    await removeApp(page);
  }
});

test('a real install from a connected account', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  await openForm(page, 'nodejs');
  const accounts = async () => (await panelFetch(page, 'GET', '/git/github/accounts.json')).json;
  const act = (f: Record<string, string>) => panelFetch(page, 'POST', '/git/action.json', f, { form: true });
  let connected = '';
  if (!(await accounts()).accounts.length) {
    test.skip(!TOKEN, 'no GitHub account is connected and GITHUB_TOKEN_TEST is not set');
    expect((await act({ action: 'account_add', token: TOKEN!, label: 'playwright' })).status).toBe(200);
    connected = (await accounts()).accounts[0].id;
  }
  const before = Object.keys((await accounts()).repos);
  try {
    await openForm(page, 'nodejs');
    await page.locator('#service_name').fill(APP);
    await page.locator('#domain_id').selectOption({ label: DOMAIN });
    await page.locator('#subdirectory').fill(APP);
    await page.locator('#via-github').click();
    await page.locator('[data-gh-search]').fill(REPO);
    await page.locator('#gh-opt-0').click();
    await expect(page.locator('#custom_cmd')).toHaveValue(/npm start/, { timeout: 45_000 });
    await page.locator('#installButton').click();
    await expect(page.getByText(/setup completed/i).and(page.locator(':not(pre)'))).toBeVisible({ timeout: 180_000 });
    await expectInstallSuccess(page);
    const added = Object.keys((await accounts()).repos).filter(n => !before.includes(n));
    expect(added, 'the repository is on the Git page').toHaveLength(1);
    // any answer from the app will do, not every example serves a subfolder
    await expect.poll(async () => (await page.request.get(`https://${DOMAIN}/${APP}/`)).status(), { timeout: 150_000 }).toBeLessThan(500);
  } finally {
    await removeApp(page);
    for (const name of Object.keys((await accounts()).repos).filter(n => !before.includes(n))) await act({ action: 'delete', repo: name });
    if (connected) await act({ action: 'account_remove', account: connected });
  }
});
