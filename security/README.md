# OpenPanel security audit

Checklist for pentesting OpenPanel (user panel, OpenAdmin, opencli) with an AI agent such as Claude Code.

- [`SKILL.md`](SKILL.md) - what to test, category by category, and how to report it
- [`references/panel-cve-watchlist.md`](references/panel-cve-watchlist.md) - CVEs from other hosting panels, used as hints for what to re-check in OpenPanel

## 1. Make the skill visible to the agent

Claude Code doesn't load `security/SKILL.md` on its own. Either copy it to where it looks for skills:

```bash
mkdir -p ~/openpanel-tests/.claude/skills/openpanel-security-audit
cp -r ~/openpanel-tests/security/* ~/openpanel-tests/.claude/skills/openpanel-security-audit/
```

or point the agent at the file in the prompt (see step 3).

## 2. Keep reports out of this repo

This repo is public. Reports with findings must never be committed before a fix is released:

```bash
grep -qxF 'security/reports/' ~/openpanel-tests/.gitignore || echo 'security/reports/' >> ~/openpanel-tests/.gitignore
```

## 3. Start the agent

Run `claude` in `~/openpanel-tests` and give it:

```
Read security/SKILL.md and security/references/panel-cve-watchlist.md and follow them exactly.
Source code: ~/OpenPanel/openpanel (user panel), ~/openadmin, ~/opencli, ~/openpanel-configuration.
Threat model: ~/OpenPanel/openpanel/THREAT-MODEL.md - tie every finding to the invariant it breaks.
Write the report and cleanup log to security/reports/<date>/ and don't commit any of it.
```

## 4. Have the test server ready

The agent asks for these first (step 0 in `SKILL.md`):

- IP and SSH access to the test server
- root or OpenAdmin access
- panel URL
- OpenPanel version (`opencli version`)
- confirmation that the server is yours and is an isolated test box

Never run it against a server with real customers.

Test accounts are created with:

```bash
opencli user-add <user> <password> <email> '<plan>'
```

`SKILL.md` still shows the old `opencli user-add <user> <password> <plan>` syntax, so tell the agent the right one.

## Good first targets

- Category 15 (CVE watch): the watchlist doesn't have the 2025-2026 CVEs yet. Closest to OpenPanel's design are Froxlor (symlinks + `chown -R` from a root cron), HestiaCP (values a root job later reads from a queue), and Dokploy / Coolify (websocket terminal authorization, compose file directives).
