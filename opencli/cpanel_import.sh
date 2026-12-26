#!/bin/bash
################################################################################
# Importing a cPanel backup somebody changed
#
# The backup comes from a customer and the import runs as root, so it checks that
#  - a database dump, hostname, mailbox or FTP name can't run a command on the server
#  - links in the backup don't make root read, move or change files elsewhere
#  - the DNS zone, mailboxes and FTP accounts of another account stay as they are
#  - a normal backup comes in with its password, files, mailbox and FTP account
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/cpanel_import.sh
#   IMPORT_BRANCH=podman TEST_PLAN='Standard plan' bash opencli/cpanel_import.sh
#
# Makes three accounts with a random name and deletes them at the end (also on Ctrl+C). No other account is changed.
################################################################################

BRANCH="${IMPORT_BRANCH:-podman}"
R=$(tr -dc a-z </dev/urandom | head -c 5)
V="pwv$R"; E="pwe$R"; G="pwg$R"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
T=$(mktemp -d /root/cpanel-test.XXXXXX)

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

git clone -q --depth 1 --branch "$BRANCH" https://github.com/stefanpejcic/cPanel-to-OpenPanel "$T/import" || { fail "the import script could not be cloned"; exit 1; }

# a small cPanel backup of $1
backup() {
    w="$T/b/cpmove-$1"; d="cp-$1.com"
    rm -rf "$T/b"; mkdir -p "$w"/{cp,homedir/public_html,homedir/etc/$d,homedir/mail/$d/info/cur,mysql,userdata,dnszones,meta,logs}
    printf 'DNS=%s\nCONTACTEMAIL=pw@example.net\nIP=192.0.2.9\nMAILBOX_FORMAT=maildir\n' "$d" > "$w/cp/$1"
    printf 'main_domain: %s\nparked_domains: []\nsub_domains: []\n' "$d" > "$w/userdata/main"
    echo "documentroot: /home/$1/public_html" > "$w/userdata/$d"
    echo "hello-$R" > "$w/homedir/public_html/index.html"; echo mail > "$w/homedir/mail/$d/info/cur/1"
    echo "CREATE DATABASE ${1}_wp;" > "$w/mysql/${1}_wp.create"
    printf 'CREATE TABLE a (b INT);\nINSERT INTO a VALUES (42);\n' > "$w/mysql/${1}_wp.sql"
    echo "GRANT USAGE ON *.* TO '$1'@'localhost' IDENTIFIED BY PASSWORD '*94BDCEBE19083CE2A1F959FD02F964C7AF4CFC29';" > "$w/mysql.sql"
    echo old.example.net > "$w/meta/hostname"
    HASH=$(openssl passwd -6 "$PASSW"); echo "$HASH" > "$w/shadow"
    echo "info:$HASH:1::::::" > "$w/homedir/etc/$d/shadow"
    echo "a@$d:$HASH:1:1:$1:/home/$1/public_html:/x" > "$w/proftpdpasswd"
    echo "1.1.1.1 - -" > "$w/logs/$d"
}
import() {
    tar -C "$T/b" -czf "$T/cpmove-$1.tar.gz" "cpmove-$1"
    bash "$T/import/cp-import.sh" --backup-location="$T/cpmove-$1.tar.gz" --plan-name="$PLAN" > "$T/$1.log" 2>&1 </dev/null
}
data() { echo "/home/$1/docker-data/volumes/$1_html_data/_data"; }
DMS=/usr/local/mail/openmail/docker-data/dms/config/postfix-accounts.cf

oc user-add "$V" "$PASSW" "$V@example.net" "$PLAN" >/dev/null 2>&1
id "$V" >/dev/null 2>&1 || { fail "the account could not be made"; exit 1; }
oc domains-add "cp-$V.com" "$V" >/dev/null 2>&1

echo "A changed backup"
mkdir "$T/ran" "$T/out" "$T/moved"; echo keep > "$T/moved/private"; echo "secret-$R" > "$T/secret"; chmod 600 "$T/secret"
backup "$E"
printf '\\! touch %s\nsystem touch %s\n' "$T/ran/dump" "$T/ran/dump2" >> "$w/mysql/${E}_wp.sql"
echo "GRANT/e touch $T/ran/hostname #" > "$w/meta/hostname"
printf "x\\\\', email='pw@changed.net' where username='%s'; -- " "$V" > "$w/shadow"
printf 'info/e touch %s #:%s:1::::::\n.*:%s:1::::::\n' "$T/ran/mail" "$HASH" "$HASH" >> "$w/homedir/etc/$d/shadow"
printf 'b@%s:%s:1:1:%s:/home/%s/:/x\nc@cp-%s.com:%s:1:1:%s:/home/%s/public_html:/x\n' "$d" "$HASH" "$E" "$V" "$V" "$HASH" "$E" "$E" >> "$w/proftpdpasswd"
printf '$TTL 60\n@ IN A 192.0.2.66\n' > "$w/dnszones/cp-$V.com.db"
ln -s "$T/secret" "$w/logs/access"; ln -s "$T/out" "$w/homedir/logs"
rm -rf "$w/homedir/mail/$d"; ln -s "$T/moved" "$w/homedir/mail/$d"
ln -s "$T/secret" "$w/homedir/x"; chown -h 0:65534 "$w/homedir/x"
others=$(grep -v "@$d|" "$DMS" 2>/dev/null | md5sum); zone=$(md5sum "/etc/bind/zones/cp-$V.com.zone" 2>/dev/null)
import "$E"
check "nothing in it is run on the server" [ -z "$(ls "$T/ran")" ]
check "root isn't led to write elsewhere" [ -z "$(ls "$T/out")" ]
check "or to move files" [ -e "$T/moved/private" ]
check "or to open a private file" [ "$(stat -c %a "$T/secret")" = 600 ]
check "or to copy one into the account" bash -c "! zcat $(data "$E")/logs/cpanel-domlogs/*.gz 2>/dev/null | grep -q 'secret-$R'"
check "the DNS zone of the other account is the same" [ "$(md5sum "/etc/bind/zones/cp-$V.com.zone" 2>/dev/null)" = "$zone" ]
check "its email address too" [ "$(q "SELECT email FROM users WHERE username='$V'")" = "$V@example.net" ]
check "and mailboxes of others" [ "$(grep -v "@$d|" "$DMS" 2>/dev/null | md5sum)" = "$others" ]
L="/etc/openpanel/ftp/users/$E/users.list"
check "FTP accounts only for its own domain and folder" bash -c "[ ! -f '$L' ] || ! grep -vE '^a@$d\|' '$L' | grep -q ."

echo "A normal backup"
backup "$G"
import "$G"
check "it finishes" bash -c "tail -n 5 '$T/$G.log' | grep -q SUCCESS"
check "with its files" grep -q "hello-$R" "$(data "$G")/public_html/index.html"
check "and the account's password" [ "$(q "SELECT password FROM users WHERE username='$G'")" = "$HASH" ]
c=$(grep -oP '^MYSQL_TYPE=\K.*' "/home/$G/.env" | tr -d '"')
check "the database is there" bash -c "opencli podman '$G' exec '$c' sh -c '\$(command -v mariadb || command -v mysql) -uroot -N -e \"SELECT b FROM ${G}_wp.a\"' </dev/null 2>/dev/null | grep -q 42"
if [ -f "$DMS" ]; then
    check "the mailbox keeps its password" grep -qF "info@$d|{SHA512-CRYPT}$HASH|$(id -u "$G")" "$DMS"
    store=$(grep -E '^email_storage_location=' /etc/openpanel/openadmin/config/admin.ini | cut -d= -f2- | xargs); [[ "$store" == /* ]] || store="/home/$G/mail"
    check "and its messages" [ -n "$(find "${store%/}/$d/info/cur" -type f 2>/dev/null)" ]
else
    skip "mailboxes, the mail server is not set up"
fi
check "the FTP account is there" grep -q "^a@$d|" "/etc/openpanel/ftp/users/$G/users.list"
