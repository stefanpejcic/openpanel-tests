
1. Neka agent vidi skill. Claude Code ne učitava security/SKILL.md sam od sebe. Najlakše je da ga kopiraš tamo gde ga traži:

mkdir -p ~/openpanel-tests/.claude/skills/openpanel-security-audit
cp -r ~/openpanel-tests/security/* ~/openpanel-tests/.claude/skills/openpanel-security-audit/

Ili ga samo uputi na fajl u promptu, kao u primeru ispod.

2. Izveštaji ne smeju u javni repo. Pre prvog pokretanja:

echo "security/reports/" >> ~/openpanel-tests/.gitignore

3. Prompt za novog agenta (pokreni claude u ~/openpanel-tests):

Pročitaj security/SKILL.md i security/references/panel-cve-watchlist.md i radi tačno po njima.
Izvorni kod: ~/OpenPanel/openpanel (user panel), ~/openadmin, ~/opencli, ~/openpanel-configuration.
Threat model: ~/OpenPanel/openpanel/THREAT-MODEL.md — svaki nalaz veži za invarijantu koju krši.
Izveštaj i cleanup log piši u security/reports/<datum>/, ništa od toga ne commit-uj.

4. Pripremi za korak 0. Agent će odmah tražiti:
- IP adresu i SSH pristup test serveru;
- root ili OpenAdmin pristup;
- URL panela;
- verziju (opencli version);
- potvrdu da je server tvoj i da je izolovana test mašina.

Na serveru ne sme biti pravih klijenata. Za test naloge skill i dalje navodi pogrešnu sintaksu (opencli user-add <user> <password> <plan>); ispravno je opencli user-add <user> <pass> <email> '<plan>'. Agentu to napiši u prompt ili ispravi u skill-u.

Iz moje provere vredi da agent uradi prvo:
- Da li prazan secret fajl, koji internal/core/secret/secret.go prihvata kao ključ, omogućava falsifikovanje reset tokena ili sesija.
- Kategorija 15 (CVE watch): u prethodnoj pretrazi NVD-a našao sam preko 100 novih CVE-ova iz 2025–2026, a nijedan još nije u watchlist-u. Najbliži tvojoj arhitekturi su oni iz Froxlor-a (symlink + chown -R kroz root cron), Hestia (vrednosti koje root kasnije obrađuje u redu poslova), Dokploy i Coolify (autorizacija websocket terminala, direktive u compose fajlovima).

Kad agent završi, javi ako hoćeš da prođemo kroz nalaze.
