# Usage

## OS Install tests
Run on playwright server, edit the info on beginning of the file and run the test.
```
bash opencli/os_install.sh
```

---

## API
Run on openpanel test server, not on playwright server:
```
RUN_WRITE_TESTS=1 ADMIN_USER=stefan ADMIN_PASSWORD=stefan ./api.sh
```

---

## Disk and inode quotas
Run on openpanel test server, not on playwright server. Checks that an account's plan limits count, and stop, every file in its home, also the ones its containers write as subuids (database data, files made by PHP and the webserver):
```
bash opencli/quota.sh                       # testinguser
QUOTA_USER=someuser bash opencli/quota.sh
```
The limits are lowered for a moment to test that writes over them fail, then put back from the plan. With project quotas off the subuid checks fail, turn them on with `opencli user-quota --enable-project` and reboot.

To also check a WordPress site on another account (files uploaded through wp-admin, plugins, themes), run the WordPress spec on its domain from the playwright server:
```
PANEL_USERNAME=someuser PANEL_PASSWORD=... npx playwright test -c openpanel/playwright.config.ts --project=login
PANEL_USERNAME=someuser PANEL_PASSWORD=... WP_DOMAIN=some.domain npx playwright test -c openpanel/playwright.config.ts --project=installers --no-deps openpanel/tests/wordpress.spec.ts -g "install wordpress|wp-admin"
```

---

## Account isolation
Run on openpanel test server, not on playwright server. Checks that one account can't break or take over another one: a domain and its www name as two domains, names under another account's subdomain, Caddy's admin API, sockets folders and phpMyAdmin login links:
```
bash opencli/account_isolation.sh                       # testinguser and testinguser2
USER_A=someuser USER_B=otheruser bash opencli/account_isolation.sh
```
It adds a few `isolation-test-*.com` domains, breaks Caddy's configuration for a moment without reloading it, and removes everything at the end. The user panel CI runs it after the suite.

---

## Names, renames and suspending
Run on openpanel test server, not on playwright server. Makes two accounts with similar domains (`.co` and `.com`) and checks that commands for one still work after a rename or a suspension and never touch the other: limits, mailboxes, blocked IPs, links planted in the home, email in the queue, DNSSEC and domains added and deleted at the same time:
```
bash opencli/account_names.sh
TEST_PLAN='Standard plan' bash opencli/account_names.sh
```
The accounts get a random name and are deleted at the end, no other account is changed.

---

## Fix Permissions
Run on openpanel test server, not on playwright server. Makes an OpenLiteSpeed and an Apache account, each with WordPress and three FTP users, and checks that after Fix Permissions, also with the web server stopped, PHP and the FTP users can still write and change each other's files:
```
bash opencli/fix_permissions.sh
TEST_PLAN='Standard plan' bash opencli/fix_permissions.sh
OPENCLI=/root/opencli-new bash opencli/fix_permissions.sh     # Fix Permissions from another opencli
KEEP=1 bash opencli/fix_permissions.sh                        # leave the accounts, to look at them
```
The accounts get a random name and are deleted at the end, no other account is changed.

---

## Restoring a changed archive
Run on openpanel test server, not on playwright server. Restores archives that name another account's system user, folders outside the account, somebody else's ids or a link instead of `docker-data`, and checks that nothing outside the new account changes. Then restores a normal backup under another name:
```
bash opencli/restore_archives.sh
TEST_PLAN='Standard plan' bash opencli/restore_archives.sh
```

---

## Importing a changed cPanel backup
Run on openpanel test server, not on playwright server. Imports a cPanel backup with commands in the database dump and names, links to other files and data for another account's domain, then a normal one:
```
bash opencli/cpanel_import.sh
IMPORT_BRANCH=my-branch bash opencli/cpanel_import.sh     # the import script from another branch
bash opencli/cyberpanel_import.sh     # the same for a CyberPanel backup
bash opencli/directadmin_import.sh    # and for a DirectAdmin backup
```
