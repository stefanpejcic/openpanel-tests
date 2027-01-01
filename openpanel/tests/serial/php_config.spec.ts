import { test, expect } from '@playwright/test';

// changing the default version, php options and php.ini reload or restart php-fpm and change what new
// domains get, which would break app installs running next to it, so these run in the serial project

test('change default php version', async ({ page }) => {
  await page.goto('/php/default');
  await expect(page.getByRole('heading', { name: 'Default PHP version' })).toBeVisible();

  const current = page.locator('#current_default_version');
  const select = page.locator('select[name="new_php_version"]');
  const save = page.locator('form[action="/php/default"] button[type="submit"]');
  const oldVersion = (await current.getAttribute('data-version'))!;
  expect(oldVersion).toMatch(/^\d+\.\d+/);
  await expect(page.getByText(/\d+ domains? uses? it/)).toBeVisible();

  const versions = (await select.locator('option').evaluateAll(all => all.map(o => (o as HTMLOptionElement).value))).filter(Boolean);
  expect(versions.length, 'other versions to pick').toBeGreaterThan(0);
  expect(versions, 'the current default is not one of them').not.toContain(oldVersion);

  // Alpine starting up can reset a choice made right after load, so choose until the button follows
  const change = async (version: string) => {
    await expect(save).toBeDisabled();
    await expect(async () => {
      await select.selectOption(version);
      await expect(save).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await save.click();
    await expect(current).toHaveAttribute('data-version', version);
    await expect(current).toContainText(`PHP ${version}`);
  };

  const old = select.locator('optgroup[label="No security fixes"] option').first();
  if (await old.count()) {
    await expect(async () => {
      await select.selectOption((await old.getAttribute('value'))!);
      await expect(page.getByText('This version no longer gets security fixes.')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await select.selectOption('');
  }

  const newVersion = versions[Math.floor(Math.random() * versions.length)];
  await change(newVersion);
  console.log(`default PHP version changed from ${oldVersion} to ${newVersion}`);
  await change(oldVersion);
});

test('default php version page fits a phone', async ({ page }) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/php/default');
    const select = (await page.locator('select[name="new_php_version"]').boundingBox())!;
    const save = (await page.locator('form[action="/php/default"] button[type="submit"]').boundingBox())!;
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px: page is not wider than the screen`).toBeLessThanOrEqual(0);
    expect(save.y, `${width}px: Save is below the list`).toBeGreaterThanOrEqual(select.y + select.height);
    expect(Math.abs(save.width - select.width), `${width}px: both take the full width`).toBeLessThanOrEqual(2);
  }
});

test('the ring on the default php version page follows the choice', async ({ page }) => {
  await page.goto('/php/default');
  const ring = page.locator('.op-pick-ring.is-big');
  const old = (await page.locator('#current_default_version').getAttribute('data-version'))!;
  await expect(ring).toHaveText(old);
  const select = page.locator('select[name="new_php_version"]');
  const other = (await select.locator('option').evaluateAll(all => all.map(o => (o as HTMLOptionElement).value))).filter(Boolean)[0];
  await expect(async () => {
    await select.selectOption(other);
    await expect(ring).toHaveText(other, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.locator('#new_default_version')).toContainText(`PHP ${other}`);
});

test('edit php options', async ({ page }) => {
  await page.goto('/php/options');  
  const dropdown = page.locator('#php_version');
  const values = await dropdown.locator('option').evaluateAll(options => 
    options
      .map(opt => opt.value)
      .filter(val => val !== "" && val !== "oldVersionValueHere") 
  );
  
  if (values.length === 0) {
    throw new Error('No alternative PHP versions available to select.');
  }

  const randomVersion = values[Math.floor(Math.random() * values.length)];
  await dropdown.selectOption(randomVersion);
  await page.click('#submit_version');

  const successRegex = new RegExp(`${randomVersion} Options`, 'i');
  // the tab bar has the same text hidden on wide screens
  await expect(page.getByText(successRegex).filter({ visible: true }).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/php/php${randomVersion}/options`));

  // 1. max_execution_time
  const maxExecTime = page.locator('input[name="max_execution_time"]');
  await maxExecTime.fill('600');

  // 2. disable_functions
  const disableFuncs = page.locator('input[name="disable_functions"]');
  await disableFuncs.fill('passthru,system');

  // 3. post_max_size
  const postMaxSizeContainer = page.locator('div[data-key="post_max_size"]');
  await postMaxSizeContainer.locator('input.numeric-part').fill('2');
  await postMaxSizeContainer.locator('select.unit-part').selectOption('G');
  
  await page.click('#save-changes-button');
  // the panel reloads php-fpm when it can and only restarts it as a fallback
  await expect(page.getByText(/Configuration edited successfully and PHP-FPM (reloaded|service restarted)/i)).toBeVisible();

  await expect(maxExecTime).toHaveValue('600');
  await expect(disableFuncs).toHaveValue('passthru,system');
  await expect(postMaxSizeContainer.locator('input.numeric-part')).toHaveValue('2');
  await expect(postMaxSizeContainer.locator('select.unit-part')).toHaveValue('G');
  
  console.log(`PHP options editor for version ${randomVersion} is working and verified.`);
  // TODO: test on a website and test on page Search to filter table!
});



test('edit php.ini files', async ({ page }) => {
  await page.goto('/php/php_ini_editor');  
  const dropdown = page.locator('#php_version');
  const values = await dropdown.locator('option').evaluateAll(options =>
    options
      .map(opt => opt.value)
      .filter(val => val !== '')
  );

  if (values.length === 0) {
    throw new Error('No PHP versions available to select.');
  }

  const randomVersion = values[Math.floor(Math.random() * values.length)];
  await dropdown.selectOption(randomVersion);
  await page.click('#submit_version');
  await page.waitForURL(new RegExp(`/php/php${randomVersion}\\.ini/editor`));

  const successRegex = new RegExp(`/etc/php/${randomVersion}/fpm/php.ini`, 'i');
  await expect(page.getByText(successRegex).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/php/php${randomVersion}\\.ini/editor`));


  const editorLocator = page.locator('.CodeMirror'); 
  await expect(editorLocator).toBeVisible();

  const updates = {
    'max_input_time': '120',
    'opcache.enable': '1'
  };
  
  await page.evaluate((settings) => {
    const cm = (document.querySelector('.CodeMirror') as any).CodeMirror;
    let content = cm.getValue();
  
    for (const [key, value] of Object.entries(settings)) {
      const escapedKey = key.replace('.', '\\.');
      const regex = new RegExp(`^;?(${escapedKey}\\s*=\\s*).*`, 'm');
      if (regex.test(content)) {
        content = content.replace(regex, `${key} = ${value}`);
      } else {
        throw new Error(`Directive "${key}" not found in php.ini`);
      }
    }
    cm.setValue(content);
  }, updates);

  await page.click('#save-changes-button');
  const feedbackRegex = new RegExp(`PHP.INI file for PHP-FPM version ${randomVersion} edited successfully`, 'i');
  await expect(page.getByText(feedbackRegex)).toBeVisible();

  const updatedContent = await page.evaluate(() => {
    return document.querySelector('.CodeMirror').CodeMirror.getValue(); //or just textarea!
  });
  
  expect(updatedContent).toContain('max_input_time = 120');
  expect(updatedContent).toContain('opcache.enable = 1');

  console.log(`PHP.INI editor for version ${randomVersion} is working and verified.`);
  // TODO: test on a website
});
