#!/bin/bash
################################################################################
# Restoring an archive somebody changed
#
# A reseller can restore an archive they made, and an account's own backup holds whatever is in its home,
# so nothing in it may lead out of the new account:
#  - a folder for email, a link instead of docker-data, an AppArmor profile, a dedicated IP with Caddy directives
#  - the system user, group or containers of another account
#  - mailboxes and FTP accounts with the ids or folder of another account
#  - and a normal backup has to come back with its mailboxes
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/restore_archives.sh
#   TEST_PLAN='Standard plan' bash opencli/restore_archives.sh
#
# Makes accounts with a random name and deletes them at the end (also on Ctrl+C). No other account is changed.
################################################################################

R=$(tr -dc a-z </dev/urandom | head -c 5)
V="pwv$R"; E="pwe$R"; G="pwg$R"
DV="restore-$R.net"; DE="restore-$R.org"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
T=$(mktemp -d /root/restore-test.XXXXXX)

PASS=0; FAIL=0; SKIP=0; FAILED=()
GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[0;33m'; NC='\033[0m'
pass() { echo -e "  ${GREEN}PASS${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}FAIL${NC} $1"; FAIL=$((FAIL+1)); FAILED+=("$1"); }
skip() { echo -e "  ${YELLOW}SKIP${NC} $1"; SKIP=$((SKIP+1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
oc() { opencli "$@" </dev/null; }
q() { mariadb -N -s -e "$1" 2>/dev/null || mysql -N -s -e "$1"; }

[ "$(id -u)" = "0" ] || { echo "Run as root on the OpenPanel server."; exit 1; }
command -v opencli >/dev/null || { echo "opencli not found, run this on the OpenPanel server."; exit 1; }
PLAN="${TEST_PLAN:-$(q 'SELECT name FROM plans ORDER BY id LIMIT 1')}"
[ -n "$PLAN" ] || { echo "No plan found, set TEST_PLAN."; exit 1; }

cleanup() {
    trap - EXIT INT TERM
    local u
    for u in "$V" "$E" "$G"; do oc user-delete "$u" -y >/dev/null 2>&1; done
    rm -rf "$T"
    echo
    echo "Passed: $PASS  Failed: $FAIL  Skipped: $SKIP"
    [ "$FAIL" -eq 0 ] || { printf '  - %s\n' "${FAILED[@]}"; exit 1; }
    exit 0
}
trap cleanup EXIT INT TERM

# an archive with the files user-backup makes, $1 is the username in it and $2 the system user
archive() {
    local w="$T/w"
    rm -rf "$w"; mkdir -p "$w"/{db,system,core,docker,emails,ftp,mail_external,homedir/public}
    printf 'BACKUP_FORMAT_VERSION="1.1"\nUSERNAME="%s"\nCONTEXT="%s"\nSOURCE_UID="1500"\nSOURCE_GID="1500"\n' "$1" "$2" > "$w/manifest.env"
    echo "$2:x:1500:$(id -g "$V")::/home/$2:/bin/bash" > "$w/system/passwd.user"
    echo "INSERT INTO users (username,password,email,server,plan_id) VALUES ('$1','x','pw@example.net','$2',1);" > "$w/db/user.sql"
    echo "INSERT INTO plans (name) VALUES ('$PLAN');" > "$w/db/plan.sql"
    echo "$DE /var/www/html/$DE 8.3" > "$w/db/domains.list"
    printf 'info@%s|{SHA512-CRYPT}$6$ab$cd|1500\nx@%s|{PLAIN}p:5000:5000::/var/mail/%s/info::|1500\n' "$DE" "$DE" "$DV" > "$w/emails/postfix-accounts.cf"
    echo "x@$DE:1G userdb_mail=/var/mail/$DV" > "$w/emails/dovecot-quotas.cf"
    echo "a@$DE|\$6\$ab\$cd|/var/www/html/|0|0|1 b|\$6\$ab\$cd|/home/$V|0|0" > "$w/ftp/users.list"
    echo "$V: nginx mysql mariadb" > "$w/docker/containers.txt"
    echo "x" > "$w/docker/apparmor.profile"
    printf '{"ip":"192.0.2.1 {\\n import /etc/shadow\\n}"}' > "$w/core/ip.json"
    ln -s "$T/precious" "$w/homedir/docker-data"
    mkdir -p "$T/m/mail/$DE/info/cur" "$T/m/mail/cron.d"; echo x > "$T/m/mail/cron.d/pw"
    tar -C "$T/m" -cf "$w/mail_external/mail.tar" mail; echo "$T/outside" > "$w/mail_external/path.txt"
    tar -C "$w" -czf "$T/a.tar.gz" .
}

oc user-add "$V" "$PASSW" "$V@example.net" "$PLAN" >/dev/null 2>&1
id "$V" >/dev/null 2>&1 || { fail "the account could not be made"; exit 1; }
oc domains-add "$DV" "$V" >/dev/null 2>&1
mkdir -p "$T/precious"; echo x > "$T/precious/keep"
running() { podman --url "unix:///run/user/$(id -u "$V")/podman/podman.sock" ps -q 2>/dev/null | sort; }

echo "The system user of another account"
before=$(running); home=$(find "/home/$V" -maxdepth 1 -printf '%p %u %i\n' | sort | md5sum)
archive "$E" "$V"
check "is refused" bash -c "opencli user-restore --file '$T/a.tar.gz' </dev/null 2>&1 | grep -q 'belongs to another account'"
check "and no account is made" [ "$(q "SELECT COUNT(*) FROM users WHERE username='$E'")" = 0 ]
archive root root
check "root is refused too" bash -c "opencli user-restore --file '$T/a.tar.gz' </dev/null 2>&1 | grep -q 'FATAL'"

echo "An archive that points at other places"
archive "$E" "$E"
oc user-restore --file "$T/a.tar.gz" > "$T/out" 2>&1
check "it is restored" grep -q SUCCESS "$T/out"
check "email isn't written to the folder it names" [ ! -e "$T/outside" ]
check "nothing is deleted through a link in the home" [ -e "$T/precious/keep" ]
check "its AppArmor profile isn't used" [ ! -e "/etc/apparmor.d/home.$E.bin.rootlesskit" ]
check "its dedicated IP isn't used" [ ! -e "/etc/openpanel/openpanel/core/users/$E/ip.json" ]
check "it isn't in the group of the other account" [ "$(id -gn "$E" 2>/dev/null)" = "$E" ]
check "the other account's containers still run" [ "$(running)" = "$before" ]
check "and its home is the same" [ "$(find "/home/$V" -maxdepth 1 -printf '%p %u %i\n' | sort | md5sum)" = "$home" ]
DMS=/usr/local/mail/openmail/docker-data/dms/config
if [ -f "$DMS/postfix-accounts.cf" ]; then
    check "a mailbox in the folder of the other account is left out" bash -c "! grep -q '^x@$DE' '$DMS/postfix-accounts.cf' && ! grep -q '^x@$DE' '$DMS/dovecot-quotas.cf' 2>/dev/null"
    check "a normal one is back with the new id" grep -q "^info@$DE|.*|$(id -u "$E")\$" "$DMS/postfix-accounts.cf"
else
    skip "mailboxes, the mail server is not set up"
fi
L="/etc/openpanel/ftp/users/$E/users.list"
if [ -f "$L" ]; then
    check "FTP accounts get only the ids of the account" bash -c "awk -F'|' -v g='$(id -u "$E")' '\$4!=g || \$5!=g || NF>6 {exit 1}' '$L'"
else
    skip "FTP accounts, the FTP server is not running"
fi

echo "A normal backup"
oc user-delete "$E" -y >/dev/null 2>&1
echo "hello-$R" > "/home/$V/pw-restore.txt"
oc user-backup --account "$V" --output "$T" > "$T/out" 2>&1
F=$(find "$T" -maxdepth 2 -name '*.tar.gz' ! -name a.tar.gz | head -1)
if [ -n "$F" ]; then
    oc user-restore --file "$F" --new-username="$G" > "$T/out" 2>&1
    check "comes back under another name" grep -q "hello-$R" "/home/$G/pw-restore.txt"
    check "the original keeps running" [ "$(running)" = "$before" ]
else
    skip "the backup could not be made"
fi
