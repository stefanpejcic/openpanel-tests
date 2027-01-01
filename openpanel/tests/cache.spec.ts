import { test, expect } from '@playwright/test';
import { confirmDialog, ensureDomainPhp, ensureDomains } from '../helpers';

async function navigateToPage(page: any, service: string) {
  await page.goto(`/cache/${service}`);
  await expect(page).toHaveURL(new RegExp(`cache/${service}`));
}

// WCAG contrast of an element's text on what's painted behind it
async function textContrast(el: any): Promise<number> {
  return el.evaluate((node: HTMLElement) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const layers: string[] = [];
    for (let e: HTMLElement | null = node; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1, 1);
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    let back = 1;
    for (const l of layers) back = paint(l);
    const text = paint(getComputedStyle(node).color);
    return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
  });
}

// cache services
const services = [
  {
    name: 'redis',
    port: '6379',
  },
  {
    name: 'valkey',
    port: '6379',
  },
  {
    name: 'memcached',
    port: '11211',
  },
  {
    name: 'elasticsearch',
    port: '9200',
  },
  {
    name: 'opensearch',
    port: '9200',
  },
];

// own domain, pinned to PHP 8.5: the default 8.6 image has no redis extension yet,
// so the redis and valkey connection tests would fail with REDIS_EXTENSION_MISSING
const domain = 'cache.tests.openpanel.org';
const phpVersion = '8.5';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, domain);
  await ensureDomainPhp(browser, testInfo, domain, phpVersion);
});

// PHP connection test scripts per service
const connectionPhpScripts: Record<string, string> = {
  redis: `<?php
if (!class_exists('Redis')) {
    die('REDIS_EXTENSION_MISSING');
}

$redis = new Redis();
try {
  $redis->connect('redis', 6379, 3);
  $pong = $redis->ping();
  if ($pong === true || $pong === '+PONG' || $pong === 'PONG') {
    echo 'REDIS_OK';
  } else {
    echo 'REDIS_FAIL:unexpected_ping_response';
  }
} catch (Exception $e) {
  echo 'REDIS_FAIL:' . $e->getMessage();
}`,

  valkey: `<?php
if (!class_exists('Redis')) {
    die('REDIS_EXTENSION_MISSING');
}

$redis = new Redis();
try {
  $redis->connect('valkey', 6379, 3);
  $pong = $redis->ping();
  if ($pong === true || $pong === '+PONG' || $pong === 'PONG') {
    echo 'VALKEY_OK';
  } else {
    echo 'VALKEY_FAIL:unexpected_ping_response';
  }
} catch (Exception $e) {
  echo 'VALKEY_FAIL:' . $e->getMessage();
}`,
  
  memcached: `<?php
if (class_exists('Memcached')) {
  $mc = new Memcached();
  $mc->addServer('memcached', 11211);
  $key = 'openpanel_test_' . time();
  $mc->set($key, 'ok', 10);
  $val = $mc->get($key);
  if ($val === 'ok') {
    echo 'MEMCACHED_OK';
  } else {
    echo 'MEMCACHED_FAIL:get_returned_' . var_export($val, true);
  }
} else {
  $host = 'memcached';
  $port = 11211;
  
  $fp = fsockopen($host, $port, $errno, $errstr, 2);
  
  if (!$fp) {
      die("MEMCACHED_FAIL:connection_failed");
  }
  
  $key = 'openpanel_test_' . time();
  $value = 'ok';
  
  $cmd = "set $key 0 10 " . strlen($value) . "\\r\\n$value\\r\\n";
  fwrite($fp, $cmd);
  $setResponse = trim(fgets($fp));
  
  if ($setResponse !== "STORED") {
      fclose($fp);
      die("MEMCACHED_FAIL:set_" . $setResponse);
  }
  fwrite($fp, "get $key\\r\\n");
  
  $getResponse = '';
  while (!feof($fp)) {
      $line = fgets($fp);
      if (strpos($line, "END") !== false) {
          break;
      }
      $getResponse .= $line;
  }
  
  fclose($fp);
  
  if (strpos($getResponse, $value) !== false) {
      echo "MEMCACHED_OK";
  } else {
      echo "MEMCACHED_FAIL:get_returned_" . var_export($getResponse, true);
  }
}`,
 
  elasticsearch: `<?php
$url = 'http://elasticsearch:9200/_cluster/health';
$ctx = stream_context_create(['http' => ['timeout' => 5]]);
$res = @file_get_contents($url, false, $ctx);
if ($res === false) {
  echo 'ELASTICSEARCH_FAIL:could_not_reach_host';
} else {
  $json = json_decode($res, true);
  $status = $json['status'] ?? 'unknown';
  if (in_array($status, ['green', 'yellow'])) {
    echo 'ELASTICSEARCH_OK';
  } else {
    echo 'ELASTICSEARCH_FAIL:status_' . $status;
  }
}`,
 
  opensearch: `<?php
$url = 'http://opensearch:9200/_cluster/health';
$ctx = stream_context_create(['http' => ['timeout' => 5]]);
$res = @file_get_contents($url, false, $ctx);
if ($res === false) {
  echo 'OPENSEARCH_FAIL:could_not_reach_host';
} else {
  $json = json_decode($res, true);
  $status = $json['status'] ?? 'unknown';
  if (in_array($status, ['green', 'yellow'])) {
    echo 'OPENSEARCH_OK';
  } else {
    echo 'OPENSEARCH_FAIL:status_' . $status;
  }
}`,
};
 

for (const service of services) {
  test(service.name, async ({ page }) => {
    test.setTimeout(6 * 60_000); // room for the Running wait plus the healthcheck, elasticsearch is slow to boot

    // PRE-CLEANUP: ensure service is disabled before starting
    await navigateToPage(page, service.name);
    const initialStatus = await page.locator('#service-page-status').textContent();
    // Starting too: another spec may have just started it and its healthcheck hasn't passed yet
    if (['Running', 'Starting'].includes(initialStatus?.trim() ?? '')) {
      const disableBtnPre = page.locator('button', { hasText: 'Click to Disable' });
      await disableBtnPre.click();
      await confirmDialog(page);
      await expect(page.locator('text=is now disabled')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('#service-page-status')).toHaveText('Disabled');
    }
    
    await navigateToPage(page, service.name);

    // CHECK
    const statusText = page.locator('#service-page-status');
    await expect(statusText).toHaveText('Disabled');
    const nameText = await page.locator('#service-page-name').textContent();
    expect(nameText?.toLowerCase()).toContain(service.name);
    await expect(page.locator('#service-page-port')).toHaveText(service.port);

    console.log(`${service.name} page has expected info`);

    // ENABLE
    const enableBtn = page.locator('button', { hasText: 'Click to Enable' });
    await enableBtn.click();
    await expect(page.locator('text=is now enabled')).toBeVisible({ timeout: 60_000 });

    // elasticsearch boots in 40s on an idle server, almost 3 minutes on its one CPU while the other specs run
    const timeoutMs = ['elasticsearch', 'opensearch'].includes(service.name) ? 210_000 : 90_000;
    const startTime = Date.now();
    let isRunning = false;
    
    while (Date.now() - startTime < timeoutMs) {
      await navigateToPage(page, service.name);
      
      const statusText = page.locator('#service-page-status');
      
      try {
        await statusText.waitFor({ state: 'visible', timeout: 3000 });
        const status = await statusText.textContent();
        
        if (status?.trim() === 'Running') {
          isRunning = true;
          break;
        }
      } catch {
        // continue
      }
    
      await page.waitForTimeout(1000);
    }
    
    if (!isRunning) {
      throw new Error(`${service.name} did not reach Running state within ${timeoutMs}ms`);
    }

    const greenBars = page.locator('.bg-emerald-500').first();
    await expect(greenBars).toBeAttached();
    console.log(`${service.name} starts successfully`);

    // TEST CONNECTION
    // one file per service, opcache can keep running the previous service's script from a reused file
    await page.goto(`/file-manager/edit-file/${domain}/cache_connection_test_${service.name}.php?editor=text&new=true`);
    await page.locator('#editor-text').fill(connectionPhpScripts[service.name]);
    await page.getByRole('button', { name: 'Save' }).click();
    // wait for the save, otherwise the page below can still run the previous service's script
    await expect(page.getByText(/saved|success/i).first()).toBeVisible();
    const testUrl = `https://${domain}/cache_connection_test_${service.name}.php?nocache=${Math.floor(Math.random() * 100_000)}`;
    // the webserver resolves php-fpm per request and a lookup can miss while podman's dns reloads after a container change
    let body: string | null = '';
    for (let i = 0; i < 18; i++) {
      await page.goto(testUrl);
      body = await page.locator('body').textContent();
      // apache shows Proxy Error, nginx 502 Bad Gateway
      const proxyMiss = !!body?.includes('Proxy Error') || !!body?.includes('Bad Gateway');
      // a fresh opensearch/elasticsearch node reports red (or isn't listening yet) for a while after the container is Running, while its system indices start
      const searchStarting = /_FAIL:(status_red|could_not_reach_host)/.test(body ?? '');
      // api.spec restarts the same services of this account in parallel, a refused connection is retried
      const restarting = /_FAIL:.*Connection refused/i.test(body ?? '');
      if (!proxyMiss && !searchStarting && !restarting) break;
      await page.waitForTimeout(5000);
    }
    const expectedOk = `${service.name.toUpperCase()}_OK`;
    await expect(body?.trim().includes(expectedOk), `Expected "${expectedOk}" in response but got: ${body}`).toBe(true);
    console.log(`${service.name} connection test from php passed`);
  
    // CONTAINER STATS
    await navigateToPage(page, service.name);
    
    const statsContainer = page.locator('#service-page-stats');
    // stats are a dl of dt/dd rows, labels may be sentence case
    await expect(statsContainer.locator('dd').filter({ hasText: '--' })).toHaveCount(0, { timeout: 15000 });
    await expect(statsContainer.locator('dd').first()).toBeVisible({ timeout: 15000 });
    const statItems = statsContainer.locator('div:has(> dt)');
    const count = await statItems.count();
    const stats = {};
    const canon = ['ID', 'Name', 'CPU Usage', 'Memory Usage', 'Memory %', 'Network I/O', 'Block I/O', 'PIDs'];
    for (let i = 0; i < count; i++) {
      const item = statItems.nth(i);
      const label = (await item.locator('dt').innerText()).trim();
      const value = (await item.locator('dd').innerText()).trim();
      const key = canon.find(k => k.toLowerCase() === label.toLowerCase()) || label;
      stats[key] = value;
    }
    const getStat = (label) => statsContainer.locator('div:has(> dt)', { has: page.locator('dt', { hasText: new RegExp(`^${label}$`, 'i') }) }).locator('dd');

    const requiredKeys = ['ID', 'Name', 'CPU Usage', 'Memory Usage', 'Memory %', 'Network I/O', 'Block I/O', 'PIDs'];
    for (const key of requiredKeys) {
      expect(stats).toHaveProperty(key, expect.any(String));
    }
    
    await expect(getStat('Name')).toHaveText(service.name);
    
    const validations = {
      'ID':           { re: /^[a-f0-9]{12}$/,                    desc: '12 hex chars' },
      'CPU Usage':    { re: /^\d+\.\d+%$/,                       desc: 'percentage like 0.05%' },
      'Memory Usage': { re: /^\d+(\.\d+)?\w+\s*\/\s*\d+(\.\d+)?\w+$/, desc: 'bytes like 2.098MiB / 102.4MiB' },
      'Memory %':     { re: /^\d+\.\d+%$/,                       desc: 'percentage like 2.05%' },
      'Network I/O':  { re: /^\d+(\.\d+)?\w+\s*\/\s*\d+(\.\d+)?\w+$/, desc: 'bytes like 1.04kB / 126B' },
      'Block I/O':    { re: /^\d+(\.\d+)?\w+\s*\/\s*\d+(\.\d+)?\w+$/, desc: 'bytes like 147kB / 0B' },
      'PIDs':         { re: /^\d+$/,                             desc: 'integer like 10' },
    };
    
    for (const [label, { re, desc }] of Object.entries(validations)) {
      const value = stats[label];
      expect(re.test(value), `"${label}" value "${value}" should match ${desc}`).toBe(true);
    }  

    // LOGS
    await page.click('button:has-text("View container log")');
    await page.waitForTimeout(1000);
    const logContent = page.locator('#log-content');
    await expect(logContent).not.toHaveText('No logs.');
    await expect(logContent).not.toBeEmpty();
    console.log(`${service.name} logs are available`);

    // DISABLE
    await navigateToPage(page, service.name);
    const disableBtn = page.locator('button', { hasText: 'Click to Disable' });
    // the text was white on white in light mode, https://github.com/stefanpejcic/OpenPanel/issues/1335
    for (const dark of [false, true]) {
      await page.evaluate(on => document.documentElement.classList.toggle('dark', on), dark);
      await page.waitForTimeout(300);
      expect(await textContrast(disableBtn), dark ? 'dark mode' : 'light mode').toBeGreaterThan(3);
    }
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await disableBtn.click();
    await confirmDialog(page);
    await expect(page.locator('text=is now disabled')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('#service-page-status')).toHaveText('Disabled');
    await expect(page.locator('.bg-gray-400').first()).toBeAttached();
    console.log(`${service.name} is disabled successfully`);
  });
}
