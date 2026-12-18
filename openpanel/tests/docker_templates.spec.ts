import { test, expect } from '@playwright/test';

// the one-click Docker apps on the auto-installer (applications.yml), each card only prefills /containers/new, nothing is created here

test('auto-installer lists docker apps that link to the new service form', async ({ page }) => {
  await page.goto('/auto-installer');
  const heading = page.getByRole('heading', { name: 'Docker applications' });
  test.skip(!(await heading.count()), 'no docker templates on this server (hidden or none loaded)');

  const links = page.locator('a[href^="/containers/new?"]');
  expect(await links.count()).toBeGreaterThan(0);
  for (const href of await links.evaluateAll(as => as.map(a => a.getAttribute('href')!))) {
    const q = new URL(href, 'https://x').searchParams;
    expect(q.get('image'), href).toBeTruthy();
    expect(q.get('name'), href).toMatch(/^[a-z][a-z0-9]{2,}$/);
    expect(q.get('template'), href).toBe(q.get('name'));
  }
});

test('opening a docker app prefills the form with its image, name and limits', async ({ page }) => {
  await page.goto('/auto-installer');
  const link = page.locator('a[href^="/containers/new?"]').first();
  test.skip(!(await link.count()), 'no docker templates on this server');
  const href = (await link.getAttribute('href'))!;
  const q = new URL(href, 'https://x').searchParams;

  await page.goto(href);
  await expect(page.locator('#image')).toHaveValue(q.get('image')!);
  await expect(page.locator('#service_name')).toHaveValue(q.get('name')!);
  if (q.get('cpu')) await expect(page.locator('#cpu')).toHaveValue(String(Number(q.get('cpu'))));
  if (q.get('ram')) {
    const ram = q.get('ram')!.toUpperCase();
    await expect(page.locator('input[name="ram"]')).toHaveValue(/[0-9.]+G/);
    if (/^\d+(\.\d+)?G?$/.test(ram)) await expect(page.locator('input[name="ram"]')).toHaveValue(ram.endsWith('G') ? ram : `${ram}G`);
  }
  if (q.get('port')) await expect(page.locator('#port')).toHaveValue(q.get('port')!);
});

test('a hand made prefill link fills the form the same way', async ({ page }) => {
  await page.goto('/containers/new?image=nginx:alpine&name=Pwtpl&cpu=0.25&ram=2&pids=300&env=FOO%3Dbar');
  await expect(page.locator('#image')).toHaveValue('nginx:alpine');
  // names are lowercased like the form does it
  await expect(page.locator('#service_name')).toHaveValue('pwtpl');
  await expect(page.locator('#cpu')).toHaveValue('0.25');
  await expect(page.locator('input[name="ram"]')).toHaveValue('2G');
  await expect(page.locator('textarea[name="environment"]')).toHaveValue(/FOO[=:] ?bar/);
});

test('a prefill link can not point a volume outside the account', async ({ page }) => {
  await page.goto('/containers/new?image=nginx:alpine&name=pwtplvol&volume=%2Fetc%3A%2Fhost-etc&volume=..%2F..%3A%2Fup');
  await expect(page.locator('#image')).toHaveValue('nginx:alpine');
  const html = await page.content();
  expect(html).not.toMatch(/value="\/etc"/);
  expect(html).not.toMatch(/value="\.\.\/\.\."/);
});
