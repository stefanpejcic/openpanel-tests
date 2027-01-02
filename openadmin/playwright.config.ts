import { defineConfig } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });

const BASE_URL = process.env.BASE_URL;
// with a second server set, it's joined to BASE_URL as a slave and every spec runs on it too, logged in from the master
const SLAVE_URL = process.env.SLAVE_URL;

// specs that only read (pages, lists, json, verify-only forms) run in parallel first, on as many workers as the
// server has cores (E2E_CPUS, run-tests.sh); everything else changes the server, accounts or settings and runs
// one at a time afterwards as the 'tests' project, in file order (a-plans, aa-users first, zzz-api last)
const PARALLEL_SPECS = [
  'account', 'dashboard', 'databases', 'domains_logs_stats', 'domains_ssl', 'login_2fa',
  'misc_endpoints', 'notifications_gallery', 'security_center', 'security_imunify', 'server_migrate', 'server_resource_usage',
  'server_root_password', 'services_crash_logs', 'services_limits', 'services_podman', 'settings_caddy',
  'settings_license', 'shortcuts', 'support_report', 'system_ips', 'tasks', 'users_import',
];
const PARALLEL_MATCH = new RegExp(`[\\\\/](${PARALLEL_SPECS.join('|')})\\.spec\\.ts$`);

if (!BASE_URL) {
  throw new Error('BASE_URL must be set in .env');
}

export default defineConfig({
  testDir: '.',

  // opt-in whole-suite wall clock (CI sets PW_GLOBAL_TIMEOUT); the cron runner
  // leaves it unset and is unaffected. Lets CI abort a stuck run cleanly with
  // reports written, instead of hanging to the job's hard timeout.
  globalTimeout: process.env.PW_GLOBAL_TIMEOUT ? Number(process.env.PW_GLOBAL_TIMEOUT) : undefined,

  use: {
    baseURL: BASE_URL,
    ignoreHTTPSErrors: true,
    // a button that is gone fails after a minute, not at the end of a 10 minute test
    actionTimeout: 60_000,
  },

  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: 'cluster-setup',
      testMatch: /cluster\.setup\.ts/,
      dependencies: ['setup'],
    },
    {
      // issue #1357, Delete unused has to run before any plan, user or service exists
      name: 'podman-cleanup',
      testDir: './tests',
      testMatch: /0-podman_delete_unused\.spec\.ts/,
      dependencies: ['cluster-setup'],
      use: {
        storageState: path.join(__dirname, '../.auth/session.json'),
      },
    },
    // the read-only specs, run-tests.sh selects this one, its teardown runs the rest even when some failed here
    {
      name: 'tests-parallel',
      testDir: './tests',
      testMatch: PARALLEL_MATCH,
      dependencies: ['podman-cleanup'],
      teardown: 'tests',
      use: {
        storageState: path.join(__dirname, '../.auth/session.json'),
      },
    },
    {
      name: 'tests',
      testDir: './tests',
      testMatch: /.*\.spec\.ts/,
      testIgnore: [/0-podman_delete_unused\.spec\.ts/, PARALLEL_MATCH],
      workers: 1,
      use: {
        storageState: path.join(__dirname, '../.auth/session.json'),
      },
    },
    ...(SLAVE_URL
      ? [
          {
            name: 'tests-slave',
            testDir: './tests',
            testMatch: /.*\.spec\.ts/,
            // the cluster page and the switcher only exist on the master
            // an admin from the master has no password on the slave, cluster.spec.ts opens its terminal
            testIgnore: [/[\\/]cluster\.spec\.ts/, /[\\/]terminal\.spec\.ts/, /0-podman_delete_unused\.spec\.ts/],
            // not on tests, a failed master spec would skip the whole slave run
            dependencies: ['cluster-setup'],
            workers: 1,
            use: {
              baseURL: SLAVE_URL,
              storageState: path.join(__dirname, '../.auth/session-slave.json'),
            },
          },
        ]
      : []),
  ],
});
