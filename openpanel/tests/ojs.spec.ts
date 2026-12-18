import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// OJS through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'ojs.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'ojs',
  name: 'OJS',
  domain: DOMAIN,
  features: ['cache', 'logs', 'backups', 'clone'],
  login: true,
  responds: /Open Journal|journal/i,
});
