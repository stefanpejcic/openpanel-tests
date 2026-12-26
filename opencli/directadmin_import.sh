#!/bin/bash
################################################################################
# Importing a DirectAdmin backup somebody changed
#
# The backup comes from a customer and the import runs as root, so it checks that
#  - a database dump, mailbox name or IP address can't run a command on the server
#  - links in the backup don't make root read or write files elsewhere
#  - the DNS zone, mailboxes and FTP accounts of another account stay as they are
#  - a normal backup comes in with its password, files, database, mailbox and FTP account
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/directadmin_import.sh
#   IMPORT_BRANCH=podman TEST_PLAN='Standard plan' bash opencli/directadmin_import.sh
#
# Makes three accounts with a random name and deletes them at the end (also on Ctrl+C). No other account is changed.
################################################################################

BRANCH="${IMPORT_BRANCH:-podman}"
R=$(tr -dc a-z </dev/urandom | head -c 5)
V="pwv$R"; E="pwe$R"; G="pwg$R"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
T=$(mktemp -d /root/directadmin-test.XXXXXX)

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

git clone -q --depth 1 --branch "$BRANCH" https://github.com/stefanpejcic/DirectAdmin-to-OpenPanel "$T/import" || { fail "the import script could not be cloned"; exit 1; }

# a small DirectAdmin backup of $1
backup() {
    w="$T/b"; d="da-$1.com"; c="$w/backup/$d"
    rm -rf "$w" "$T/h"; mkdir -p "$c/email" "$w/domains/$d/public_html" "$w/imap/$d/info/Maildir/cur" "$T/h/stuff"
    printf 'username=%s\nusertype=user\ndomain=%s\nemail=pw@example.net\nip=192.0.2.9\nlanguage=en\n' "$1" "$d" > "$w/backup/user.conf"
    echo "hello-$R" > "$w/domains/$d/public_html/index.html"; echo mail > "$w/imap/$d/info/Maildir/cur/1"; echo "home-$R" > "$T/h/stuff/a.txt"
    HASH=$(openssl passwd -6 "$PASSW"); echo "$HASH" > "$w/backup/.shadow"
    echo php1_select=1 > "$c/domain.conf"
    printf '$TTL 14400\n@ IN SOA ns1.x. a.x. ( 1 2 3 4 5 )\npw IN A 192.0.2.9\n' > "$c/$d.db"
    echo "info:$HASH" > "$c/email/passwd"
    echo "a@$d=passwd=$HASH&path=/home/$1/domains/$d/public_html&type=domain" > "$c/ftp.passwd"
    printf 'CREATE TABLE a (b INT);\nINSERT INTO a VALUES (42);\n' > "$w/backup/${1}_wp.sql"
    printf 'accesshosts=0=localhost\n%s_wp=select_priv=Y&passwd=%%2A6BB4837EB74329105EE4568DDA7DC67ED2CA2AD9\n' "$1" > "$w/backup/${1}_wp.conf"
}
# with quotes, the way OpenAdmin sends them
import() {
    tar -C "$T/h" -czf "$w/backup/home.tar.gz" .
    tar -C "$w" -czf "$T/user.admin.$1.tar.gz" backup domains imap
    bash "$T/import/cp-import.sh" --backup-location="'$T/user.admin.$1.tar.gz'" --plan-name="'$PLAN'" > "$T/$1.log" 2>&1 </dev/null
}
data() { echo "/home/$1/docker-data/volumes/$1_html_data/_data"; }
DMS=/usr/local/mail/openmail/docker-data/dms/config/postfix-accounts.cf

oc user-add "$V" "$PASSW" "$V@example.net" "$PLAN" >/dev/null 2>&1
id "$V" >/dev/null 2>&1 || { fail "the account could not be made"; exit 1; }
oc domains-add "da-$V.com" "$V" >/dev/null 2>&1

echo "A changed backup"
mkdir "$T/ran" "$T/out"; echo "secret-$R" > "$T/secret"; chmod 600 "$T/secret"
backup "$E"
printf '\\! touch %s\nsystem touch %s\n' "$T/ran/dump" "$T/ran/dump2" >> "$w/backup/${E}_wp.sql"
sed -i "s|^ip=.*|ip=1/e touch $T/ran/ip #|" "$w/backup/user.conf"
printf 'info/e touch %s #:%s\n.*:%s\n' "$T/ran/mail" "$HASH" "$HASH" >> "$c/email/passwd"
printf 'b@%s=passwd=%s&path=/home/%s&type=domain\nc@da-%s.com=passwd=%s&path=/home/%s/x&type=domain\n' "$d" "$HASH" "$V" "$V" "$HASH" "$E" >> "$c/ftp.passwd"
printf '$TTL 60\n@ IN A 192.0.2.66\n' > "$c/da-$V.com.db"
# the home folder has the same path as the link
ln -s "$T/out" "$w/domains/link"; mkdir -p "$T/h/domains/link"; echo x > "$T/h/domains/link/planted"
ln -s "$T/out" "$T/h/directadmin-autoresponders"; mkdir -p "$c/email/reply"; echo x > "$c/email/reply/r.msg"
ln -s "$T/secret" "$c/domain.key"
others=$(grep -v "@$d|" "$DMS" 2>/dev/null | md5sum); zone=$(md5sum "/etc/bind/zones/da-$V.com.zone" 2>/dev/null)
import "$E"
check "nothing in it is run on the server" [ -z "$(ls "$T/ran")" ]
check "root isn't led to write elsewhere" [ -z "$(ls "$T/out")" ]
check "or to open a private file" [ "$(stat -c '%a %U' "$T/secret")" = "600 root" ]
check "links outside domains/ are removed" grep -q "Removed 1 link" "$T/$E.log"
check "the DNS zone of the other account is the same" [ "$(md5sum "/etc/bind/zones/da-$V.com.zone" 2>/dev/null)" = "$zone" ]
check "and mailboxes of others" [ "$(grep -v "@$d|" "$DMS" 2>/dev/null | md5sum)" = "$others" ]
L="/etc/openpanel/ftp/users/$E/users.list"
check "FTP accounts only for its own domain and folder" bash -c "[ ! -f '$L' ] || ! grep -vE '^a@$d\|' '$L' | grep -q ."

echo "A normal backup"
backup "$G"
import "$G"
check "it finishes" bash -c "tail -n 5 '$T/$G.log' | grep -q SUCCESS"
check "with its files" grep -q "hello-$R" "$(data "$G")/domains/$d/public_html/index.html"
check "and the rest of the home folder" grep -q "home-$R" "$(data "$G")/stuff/a.txt"
check "the account's password" [ "$(q "SELECT password FROM users WHERE username='$G'")" = "$HASH" ]
db=$(grep -oP '^MYSQL_TYPE=\K.*' "/home/$G/.env" | tr -d '"')
check "the database with its user and password" bash -c "opencli podman '$G' exec '$db' sh -c '\$(command -v mariadb || command -v mysql) -u${G}_wp -p123456 -h127.0.0.1 -N -e \"SELECT b FROM ${G}_wp.a\"' </dev/null 2>/dev/null | grep -q 42"
check "the DNS record is in the zone" grep -q "^pw\.$d" "/etc/bind/zones/$d.zone"
if [ -f "$DMS" ]; then
    check "the mailbox keeps its password" grep -qF "info@$d|{SHA512-CRYPT}$HASH|$(id -u "$G")" "$DMS"
else
    skip "mailboxes, the mail server is not set up"
fi
check "the FTP account is there" grep -q "^a@$d|" "/etc/openpanel/ftp/users/$G/users.list"
check "nothing is left in /tmp" [ -z "$(ls -d /tmp/directadmin_import_* 2>/dev/null)" ]
