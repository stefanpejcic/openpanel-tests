import { defineConfig } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });

const BASE_URL = process.env.BASE_URL;
// cores of the panel's server, e2e-baseline.sh prints E2E_CPUS for .env; run-tests.sh runs that many workers
const SERVER_CPUS = Number(process.env.E2E_CPUS) || 4;
const INSTALLER_WORKERS = Math.max(1, Math.ceil(SERVER_CPUS * 0.6));

// workers inherit this from the main process, so random names survive a worker restart after a failed test
process.env.TEST_RUN_ID ||= Math.random().toString(36).slice(2, 8);

if (!BASE_URL) {
  throw new Error('BASE_URL must be set in .env');
}

const SESSION_MODERN = '.auth/session-modern.json';
const SESSION_SERIAL = '.auth/session-serial.json';
// with a second account (SERIAL_USERNAME) tests/serial/ runs on it next to the parallel projects, without one it
// shares the account and runs after them, as the setup's teardown (so also when some parallel tests failed)
const SERIAL_ACCOUNT = !!process.env.SERIAL_USERNAME;
// the activity log spec reads what the parallel specs did, so it stays on their account, last
const ACTIVITY_SPEC = /zz-activity_log\.spec\.ts$/;

// since OpenPanel#1253 an account runs one install at a time, a second one fails with "another installation is already in progress"
const INSTALLER_SPECS = /[\\/](drupal|joomla|matomo|mediawiki|moodle|nextcloud|opencart|prestashop|wordpress|website_builder|java|nodejs|python|ruby|flarum|phpbb|dokuwiki|ojs|sofawiki|tinyfilemanager|tinyphotogallery|dotnet|php_app|app_rollback|app_github)\.spec\.ts$/;

// Spec files are independent of each other and run in parallel (--workers=N), tests inside a file stay in order.
// tests/serial/ holds specs that change something account-wide (stop all containers, block the runner's IP,
// restart the webserver or MySQL, end every session, switch the UI language, enable 2FA...), which would break
// whatever runs next to them. They run one at a time as the setup's teardown, so after the parallel tests,
// even when some of those failed.
export default defineConfig({
  testDir: '.',

  // A whole-suite wall clock, opt-in via env so the cron runner (which sets
  // nothing) is unchanged. CI sets PW_GLOBAL_TIMEOUT so a stuck action can't
  // sit until the job's hard cap: Playwright aborts cleanly at this point and
  // still emits the json/html reports, so we get partial results + the log.
  globalTimeout: process.env.PW_GLOBAL_TIMEOUT ? Number(process.env.PW_GLOBAL_TIMEOUT) : undefined,

  use: {
    baseURL: BASE_URL,
    ignoreHTTPSErrors: true,
    acceptDownloads: true,
  },

  // menuStyle pins the menu_style cookie at login (auth.setup.ts), isModern() reads it
  projects: [
    // modern menu (menu_style=modern), the default
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      teardown: SERIAL_ACCOUNT ? 'activity' : 'serial',
      metadata: { menuStyle: 'modern' },
    },
    {
      name: 'setup-serial',
      testMatch: /auth\.setup\.ts/,
      metadata: { menuStyle: 'modern', account: 'serial' },
    },
    // login only: no SUITE_DOMAINS and no serial teardown, for checks on a fresh server (opencli/os_install.sh)
    {
      name: 'login',
      testMatch: /auth\.setup\.ts/,
      metadata: { menuStyle: 'modern', loginOnly: true },
    },
    // Playwright hands out spec files in the order of these projects: serial and installers (each capped by its own
    // workers) come first, so they start right after their setup instead of after the whole queue of parallel specs
    {
      name: 'serial',
      testDir: './tests/serial',
      testMatch: /.*\.spec\.ts/,
      ...(SERIAL_ACCOUNT ? { testIgnore: ACTIVITY_SPEC, dependencies: ['setup-serial'] } : {}),
      workers: 1,
      metadata: SERIAL_ACCOUNT ? { menuStyle: 'modern', account: 'serial' } : { menuStyle: 'modern' },
      use: {
        storageState: SERIAL_ACCOUNT ? SESSION_SERIAL : SESSION_MODERN,
      },
    },
    // installers next to the parallel tests: the panel runs several installs of an account at once (each locks only
    // its own folder, every installer spec has its own domain), about 3 for every 5 cores of the server, 3 on 4 cores
    {
      name: 'installers',
      testDir: './tests',
      testMatch: INSTALLER_SPECS,
      dependencies: ['setup'],
      workers: INSTALLER_WORKERS,
      metadata: { menuStyle: 'modern' },
      use: {
        storageState: SESSION_MODERN,
      },
    },
    {
      name: 'tests',
      testDir: './tests',
      testMatch: /.*\.spec\.ts/,
      testIgnore: [/[\\/]serial[\\/]/, INSTALLER_SPECS],
      dependencies: ['setup'],
      metadata: { menuStyle: 'modern' },
      use: {
        storageState: SESSION_MODERN,
      },
    },
    // the setup's teardown with a serial account: the activity log of the parallel account, after everything on it
    {
      name: 'activity',
      testDir: './tests/serial',
      testMatch: SERIAL_ACCOUNT ? ACTIVITY_SPEC : /^$/,
      workers: 1,
      metadata: { menuStyle: 'modern' },
      use: {
        storageState: SESSION_MODERN,
      },
    },
  ],
});
