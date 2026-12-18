---
name: openpanel-security-audit
description: |
  Security testing checklist for OpenPanel (web-based hosting control panel,
  github.com/stefanpejcic/OpenPanel). Use this whenever the user asks to
  pentest, security-review, or audit OpenPanel (OpenPanel panel, OpenAdmin,
  or opencli), or any fork/derivative of it. Also use when reviewing a diff
  or PR against OpenPanel's codebase for security regressions. Drives Strix,
  Claude Code, or any agent with shell + HTTP tooling through the exact
  vulnerability classes this codebase has repeatedly shipped, instead of a
  generic OWASP sweep. ONLY test targets you own or have written authorization
  to test — this panel manages real system-level privileges (root, podman,
  file ownership) and a successful exploit can execute real commands.
---

# OpenPanel Security Audit Skill

This skill encodes recurring vulnerability patterns found in OpenPanel's own
changelog (versions 2.0.24 → 2.0.37) and its public CVE history (0.2.1–0.3.4).
The same handful of root causes keep reappearing across
unrelated features, so testing by *pattern* catches more than testing by
*endpoint*.

**Safety requirement:** run only inside an isolated VM/container you control,
never against a production host. Several classes below (command injection,
kernel-level privilege escalation, symlink races) execute real commands or
touch real files if they succeed.

## 0. Before anything else — get test environment access

Do this as the very first step, before reading any code or running any
scan. Ask the user for all of the following in one go:

- **SSH access to the test server**: hostname/IP, port, username, and either
  a password or the path to a private key.
- **Root (or sudo) access on that server**, or a panel admin (OpenAdmin)
  login — needed to create disposable low-privilege test accounts with
  `opencli user-add`, since several categories below (3, 4, 5, 6, 13, 14)
  require acting as a *different* low-privilege user than the one who owns
  the data being targeted, to actually prove cross-account access.
- **Panel URL** (e.g. `https://server-ip:2083`) so findings can be verified
  through the real HTTP interface, not only through `opencli`.
- **Explicit confirmation this is their own server / an authorized test
  target**, and that it's isolated (not a production host with real
  customer data) — several checks below execute real commands or alter real
  file ownership if they succeed.
- The **installed OpenPanel version** (`opencli version` or check the
  footer/API) — confirm it against the source tree given, so the right
  changelog/CVE entries apply as precedent.

Do not proceed to code review or scanning until this is provided. If the
user says "just use the server I already gave you," confirm which
credentials from earlier in the conversation to reuse rather than guessing.

## How to use this with an agent

Point Strix, Claude Code, or another agent at the source tree, with SSH
access to the running instance from step 0, and tell it to walk through the
categories below in order. For each category:
1. Grep/search the codebase for the pattern described.
2. For every hit, write a concrete test case (not just "looks suspicious").
3. **Verify live, don't just flag from code review.** SSH into the server
   and actually reproduce it:
   - For anything requiring a second account (ownership/permission bugs,
     stored XSS viewed by another user, cross-account container access):
     create one or two disposable low-privilege test users with
     `opencli user-add <user> <password> <plan>` (or via the panel's user
     creation if no SSH shortcut exists), and use them as the "attacker" and
     "victim" accounts.
   - For file/permission/symlink findings: actually create the symlink,
     actually run the operation over SSH, actually check who owns the
     result afterward — a code pattern that *looks* exploitable but turns
     out to be guarded elsewhere (e.g. by an earlier validation layer)
     should not be reported as confirmed.
   - For HTTP-level findings (CSRF, open redirect, SSRF, XSS, auth bypass):
     send the real request against the panel URL and capture the real
     response.
   - For command injection: use a harmless proof-of-command (e.g. `id`,
     `whoami`, writing a uniquely-named file to `/tmp`) rather than anything
     destructive, and confirm its output/existence over SSH.
4. Record: file/endpoint, exact reproduction steps (including any test
   users created and their credentials), impact, suggested fix, and the raw
   proof (command output, HTTP response, file listing).
5. **Track every test user, test domain, test file, and test cron job
   created during verification** in a running list as you go. At the end,
   clean up everything on that list over SSH (`opencli user-delete`, etc.)
   and print the full list in the final report regardless, in case cleanup
   fails partway or the user wants to double-check manually.

---

## 1. OS Command Injection — highest priority

**Historical precedent:** CVE-2024-53584 (CVSS 9.8) — unsanitized `timezone`
parameter passed into a shell command.

**What to test:**
- Every place user input reaches `exec()`, `system()`, `subprocess`,
  `shell_exec()`, backticks, or is interpolated into an `opencli` shell
  invocation.
- Specifically re-test: timezone, hostname, cron expressions, domain/VirtualHost
  settings, anything passed as a CLI flag to `opencli`.
- `opencli` commands that accept a domain or username: test values starting
  with `-` (OpenPanel has had to explicitly block this — a leading `-` gets
  read as a CLI option instead of a value).
- Try classic separators: `; `, `&&`, `|`, `$()`, backticks, newline, `%0a`.

## 2. Path Traversal / Arbitrary File Access

**Historical precedent:** CVE-2024-53582, CVE-2024-53537 — File Manager
Copy/View/File Actions functions; also a 2.0.37 regression in the OpenAdmin
API (`/api/domains/{domain}/vhost/{username}` accepted `%2F`-encoded `../`).

**What to test:**
- File Manager: Copy, Move, View, Download, Compress — try `../../../etc/passwd`,
  URL-encoded (`%2e%2e%2f`) and double-encoded (`%252e%252e%252f`) variants.
- Any API route that takes a username or domain name in the URL path: test
  for `/`, `\`, and `..` in that value (should be rejected — OpenPanel had to
  add this check explicitly for `/api/users/{username}/autologin` and similar).
- `/plan/apply/<file>` — style routes that serve a file by name from a shared
  directory: check whether the filename is restricted to an expected pattern/
  prefix, or serves anything in that directory to any authenticated user.

## 3. Privilege Escalation via File Ownership / Permission Functions

**Historical precedent:** CVE-2025-25872, CVE-2025-25871 — "Fix Permissions"
function applied chown/chmod with elevated rights without checking that the
caller actually owned the target files.

**What to test:**
- Any bulk chmod/chown/"fix permissions" feature: as a low-privileged user,
  try to target another user's files (via path traversal, symlink, or just a
  differently-owned path under a shared mount).
- Recursive chown/chmod operations: test with a hard link pointing outside
  the account's directory — OpenPanel had to explicitly skip hard-linked
  files for this reason.
- File Manager actions on a symlink: does the operation follow the symlink
  (and act on the real target) or operate on the link itself? Should be the
  latter for untrusted user-controlled paths.

## 4. Symlink Race Conditions (TOCTOU)

**Historical precedent:** a *whole category* of fixes in 2.0.35 — `opencli`
commands writing to `/tmp`, reading theme files, Git operations, backup
restore, malware scan, PageSpeed API key reads, SSL key storage, domain
docroot resolution — all had to be patched for symlink-following.

**What to test:**
- For every `opencli` subcommand or panel feature that reads/writes a file in
  a user-controlled or shared directory (`/tmp`, account home, `.trash`,
  config files, lock files): replace the expected file/folder with a symlink
  before the operation runs, and see if the operation follows it to an
  unintended target.
- Config files the panel rewrites (compose files, cron files): confirm they
  are written via a temp file + atomic rename, never by opening the target
  path directly (which a symlink could redirect).
- FTP home directories: can one account turn its own FTP folder into a
  symlink to read another account's files? (This was a real finding —
  `docker-data` now needs `0750` + non-predictable group.)

## 5. Insecure Default Permissions

**Historical precedent:** 2.0.35 — on older installs, *every local user*
could read the panel DB password, admin password hashes, TOTP secrets, the
license key, and mail password hashes, because files were world-readable.

**What to test:**
- Enumerate every credential/secret file on disk after install (DB creds,
  session secrets, API keys, TOTP seeds, mail passwords, license keys) and
  check actual mode bits — should be `600`/`640`, not `644`/`777`.
- Check log directories (`/var/log/caddy`, `/var/log/openpanel/admin`, per-user
  activity logs) for world-readability — these can contain WAF logs, access
  logs, and activity history other users shouldn't see.
- Any place OpenPanel creates a new directory: confirm it's `0755`, not
  `0777` (there was a literal 0777→0755 fix — check umask handling too).

## 6. Stored XSS via Unescaped Identifiers

**Historical precedent:** 2.0.37 — names of websites, databases, cron jobs,
and other user-supplied *names* (not just free-text fields) were rendered as
raw HTML in search results and in several themes, so HTML in a cron comment
or DB name executed in the browser of anyone who searched for it — including
an admin viewing another user's account.

**What to test:**
- Every place a user-chosen *name* (domain, database, cron job, FTP account,
  file/folder name, service name) is displayed anywhere in the UI — search
  results, listings, autocomplete, file manager — not just in form fields.
  Inject `<script>`/`<img onerror=...>` as the name/label itself.
- Test this from a secondary low-privilege account against what an *admin*
  sees (impersonation / admin-views-user-data is a common escalation path
  here, per the 2.0.37 note that this hit "an administrator logged in as
  that user" too).
- If there are custom themes installed, check them separately — they
  reimplement search/rendering and can reintroduce the same bug independently
  of the core fix.

## 7. CSRF on State-Changing Actions

**Historical precedent:** CVE-2025-25873 — "Change Root Password" had no
CSRF protection. 2.0.37 also had to add CSRF-token requirements to
`redirect`/`redirect_to` parameters used for open redirects.

**What to test:**
- Every account-privilege action (password change, permission change, user
  creation/deletion, API token creation, service start/stop, domain
  deletion): send the request without a CSRF token, with an expired token,
  and with a token from a different session — all should be rejected.
- Pay particular attention to *admin-level destructive* actions (root
  password, OpenAdmin settings) — these have historically been undertested
  compared to regular user actions.

## 8. Open Redirect

**Historical precedent:** 2.0.37 — `redirect_to` and service-start `redirect`
parameters accepted `/\evil.com`, which browsers interpret as a protocol-
relative redirect to another host.

**What to test:**
- Any parameter named `redirect`, `redirect_to`, `return_url`, `next`, `callback`:
  try `/\evil.com`, `//evil.com`, `https:evil.com`, and encoded variants.
- Confirm it's paired with CSRF protection too — an open redirect reachable
  without a token is a worse bug (drive-by), one requiring a token is lower
  severity but still worth noting.

## 9. SSRF

**Historical precedent:** none in OpenPanel yet. (CVE-2026-85614 and the
other 2026 "OpenPanel" CVEs belong to Openpanel-dev/openpanel, an unrelated
analytics product with the same name — don't cite them as OpenPanel history.)

**What to test:**
- Any feature that fetches a URL on the user's behalf (site checker, webhook
  config, import-from-URL, WordPress plugin install from URL, PageSpeed
  check): try `http://127.0.0.1`, `http://169.254.169.254` (cloud metadata),
  internal container network addresses (e.g. `172.x.x.x` podman ranges),
  and a DNS name that resolves to a private IP (rebinding).
- Check whether the fetch follows redirects — a public URL that 302s to an
  internal address is a common bypass for naive IP filters.

## 10. Weak Randomness for Security-Sensitive Values

**Historical precedent:** 2.0.37 — generated passwords (FTP/email/DB/panel
accounts) used `Math.random()`; one-time "Login as user" tokens used Go's
`math/rand` — both are predictable, not cryptographically secure.

**What to test:**
- Grep for `Math.random()` (JS) and `math/rand` (Go) anywhere near password
  generation, token generation, session IDs, or API keys. Should be
  `crypto.randomBytes`/`crypto/rand` equivalents.
- For any "generate password" or "one-time login" feature: check entropy —
  can you predict or brute-force the next value from observed ones?

## 11. Auth/Session Hygiene

**Historical precedent:** 2.0.35 — cookies weren't marked `Secure`, so they
could leak over plaintext HTTP even when the panel was normally accessed via
HTTPS.

**What to test:**
- Inspect session, CSRF, and auth cookies: `Secure`, `HttpOnly`, and
  `SameSite` flags, especially on first-run (pre-domain, IP + port access)
  vs. normal operation.
- Internal service-to-service calls that check TLS certs (e.g. OpenAdmin
  calling back to OpenPanel for email tokens): confirm cert validation is
  actually enforced, not skipped when no cert is configured (there was a
  real bug here — a token + email went to "whoever answered").
- SSH/backup destinations: is the host key pinned on first connection and
  verified on every subsequent one (TOFU), or silently accepted every time
  (MITM risk)?

## 12. Restore/Import Trusting Untrusted Data

**Historical precedent:** 2.0.35 — `opencli user-restore` ran SQL straight
from the backup archive and restored symlinks/device files/setuid bits,
letting a crafted backup escalate a reseller to root.

**What to test:**
- Any import/restore feature (account backup restore, config import, theme/
  plugin install from a package): treat the archive as fully attacker-
  controlled. Does it execute SQL from the dump rather than parsing it as
  data? Does it restore symlinks, device files, setuid bits, or ownership by
  a different UID than the one requesting the restore?
- Specifically test a restore where the archive claims to belong to a
  different (higher-privilege) account than the one performing the restore.

## 13. Container/Network Isolation Between Accounts

**Historical precedent:** 2.0.34 — the mail server trusted its own container
network, so any user's website container could relay mail through the
internal mail server address without authenticating; also, published
container ports bypassed the host firewall entirely.

**What to test:**
- From inside one account's container, attempt to reach internal services
  (mail server, Redis, database) directly on their container-network
  address, bypassing whatever auth the public-facing port enforces.
- Enumerate all container-published ports and cross-check against the
  firewall's allow-list — a port the firewall never explicitly opened may
  still be reachable if the container engine published it directly.
- Check `no-new-privileges` is actually set on every user container (was
  silently broken for a time after a container-engine migration) — without
  it, a setuid binary inside a container can escalate inside that container.

## 14. Authorization Checks Matching UI vs. API

**Historical precedent:** 2.0.35 — several API routes checked a broader
permission flag than the UI page did, so a plan without "remote MySQL access"
enabled could still toggle it via the API directly.

**What to test:**
- For every feature gated by a plan/feature flag in the UI, call the
  equivalent API route directly with an account whose plan lacks that
  feature. The API should 404 or 403, matching the UI's restriction exactly
  — don't assume the UI hiding a button means the backend enforces it.

## 15. Recurring Cross-Panel CVE Watch (run this one every scheduled run)

**Purpose:** other hosting control panels (cPanel, Plesk, DirectAdmin,
CyberPanel, Webmin/Virtualmin, HestiaCP, VestaCP, ISPConfig, CWP, aaPanel)
get hit with the same handful of root-cause patterns, over and over, across
unrelated codebases. Treat their new CVEs as an early-warning signal for
what to proactively re-check in OpenPanel — often *before* OpenPanel itself
has ever had a matching CVE.

See `references/panel-cve-watchlist.md` for the full baseline (10 panels,
~10 CVEs each) organized by panel and tagged with a pattern class (command
injection, auth bypass, double-eval, header-spoofing, symlink TOCTOU,
privilege escalation via ownership functions, etc.).

**On every scheduled run (weekly/monthly):**
1. Web-search each of the 10 panel names + "CVE" + the current year. Compare
   results against the CVE IDs already listed in the watchlist file.
2. For anything new (published after the watchlist's last-updated date):
   - Append it to `references/panel-cve-watchlist.md` under the right
     panel, with today's date and a best-guess pattern-class tag.
   - Check whether OpenPanel has an analogous feature area (file manager,
     cron jobs, DNS record management, backup/restore, service start/stop,
     auth middleware, API routes) and whether the same root-cause shape
     could apply (unquoted shell interpolation, double `eval()`, trusting a
     client-supplied header for access control, chmod/chown without an
     ownership check, auth middleware that only validates one HTTP method,
     deserializing a session/payload without a strict schema, etc.).
   - If a plausible match is found, treat it as a new ad-hoc check under
     whichever category (1–14) it fits best, and verify it live per the
     "verify, don't just flag" rule in section 0 — even though no OpenPanel
     CVE exists for it yet. This is proactive hardening, not just patch
     tracking.
3. Produce a short **digest** at the end of each run: new CVEs found this
   cycle (by panel), which ones map to a plausible OpenPanel risk and why,
   which were checked and cleared, and which need a human's judgment call.
4. If nothing new was found in a given panel, say so explicitly in the
   digest rather than omitting it — a clean scan is still a useful data
   point for the next person reading the digest.

---

## Suggested tool mapping

| Category | Tooling |
|---|---|
| 1, 2 | semgrep (custom rules for exec/system/path-join patterns), manual black-box fuzzing with ffuf/Burp |
| 3, 4, 12 | white-box code review — grep for file ops, chown/chmod, archive extraction |
| 5 | `find / -perm` sweep after a fresh install, inside the test VM |
| 6 | manual injection into every "name" field, check rendered HTML source |
| 7, 8 | manual request replay without token / with wrong origin |
| 9 | manual SSRF payloads against any URL-accepting feature |
| 10 | grep for `Math.random`/`math/rand`, statistical analysis of generated values |
| 11 | browser devtools cookie inspection, `openssl s_client` for cert checks |
| 13, 14 | from inside a low-priv container: `curl` against internal addresses; API vs. UI diff testing |
| 15 | web_search per panel name, diff against `references/panel-cve-watchlist.md` |

## Reporting format

For each confirmed finding: category number from this list, affected file/
route, exact reproduction steps (as actually run over SSH/HTTP, not
hypothetical), impact (what an attacker gains), and suggested fix — mirror
OpenPanel's own changelog phrasing style where possible, since that's the
format the maintainer already reviews fixes in.

At the end of the report, include a **cleanup log**: every test user,
domain, cron job, file, or symlink created during verification, whether it
was successfully removed, and a copy-pasteable `opencli`/SSH command for
anything the human should remove manually just in case.
