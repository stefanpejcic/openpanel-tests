#!/bin/bash
################################################################################
# Fix Permissions on OpenLiteSpeed and Apache
#
# OpenLiteSpeed runs PHP as nobody, which writes through the root group of the container, the account's group on the host:
#  - with the container stopped the files got a group PHP isn't in, and the command reported success
#    https://github.com/stefanpejcic/OpenPanel/issues/1537
#  - FTP users write through the account's group too, so PHP and FTP have to be able to change each other's files
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/fix_permissions.sh
#   TEST_PLAN='Standard plan' bash opencli/fix_permissions.sh
#   OPENCLI=/root/opencli-new bash opencli/fix_permissions.sh     # Fix Permissions from another opencli
#   KEEP=1 bash opencli/fix_permissions.sh                        # leave the accounts, to look at them
#
# Makes two accounts with a random name, each with WordPress and three FTP users, and deletes them at the end
# (also on Ctrl+C). The FTP server is started if it's off and stopped again. No other account is changed.
################################################################################

R=$(tr -dc a-z </dev/urandom | head -c 5)
OLS="pwo$R"; APA="pwh$R"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
OPENCLI="${OPENCLI:-opencli}"
WWW=/var/www/html

PASS=0; FAIL=0; SKIP=0; FAILED=()
GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[0;33m'; NC='\033[0m'
pass() { echo -e "  ${GREEN}PASS${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}FAIL${NC} $1"; FAIL=$((FAIL+1)); FAILED+=("$1"); }
skip() { echo -e "  ${YELLOW}SKIP${NC} $1"; SKIP=$((SKIP+1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
no() { ! "$@"; }
oc() { opencli "$@" </dev/null; }
q() { mariadb -N -s -e "$1" 2>/dev/null || mysql -N -s -e "$1"; }

[ "$(id -u)" = "0" ] || { echo "Run as root on the OpenPanel server."; exit 1; }
command -v opencli >/dev/null || { echo "opencli not found, run this on the OpenPanel server."; exit 1; }
PLAN="${TEST_PLAN:-$(q 'SELECT name FROM plans ORDER BY id LIMIT 1')}"
[ -n "$PLAN" ] || { echo "No plan found, set TEST_PLAN."; exit 1; }

ftp_up() { [ "$(podman inspect openadmin_ftp --format '{{.State.Running}}' 2>/dev/null)" = true ]; }
ftp_up && FTP_WAS=1 || FTP_WAS=""

cleanup() {
    trap - EXIT INT TERM
    local u
    [ -z "$KEEP" ] || { echo "Kept: $OLS $APA $PASSW"; exit; }
    for u in "$OLS" "$APA"; do oc user-delete "$u" -y >/dev/null 2>&1; done
    [ -n "$FTP_WAS" ] || podman stop openadmin_ftp >/dev/null 2>&1
    echo
    echo "Passed: $PASS  Failed: $FAIL  Skipped: $SKIP"
    [ "$FAIL" -eq 0 ] || { printf '  - %s\n' "${FAILED[@]}"; exit 1; }
    exit 0
}
trap cleanup EXIT INT TERM

vol() { echo "/home/$1/docker-data/volumes/$1_html_data/_data"; }
pod() { local u="$1"; shift; CONTAINER_HOST="unix:///run/user/$(id -u "$u")/podman/podman.sock" podman --remote "$@" </dev/null; }
up() { local u="$1"; shift; ( cd "/home/$u" && CONTAINER_HOST="unix:///run/user/$(id -u "$u")/podman/podman.sock" podman-compose up -d --no-deps "$@" </dev/null >/dev/null 2>&1 ); }
env_of() { grep -m1 "^$2=" "/home/$1/.env" | cut -d= -f2- | tr -d '"'; }
http_port() { env_of "$1" HTTP_PORT | grep -oE '[0-9]+:[0-9]+$' | cut -d: -f1; }
fixp() { "$OPENCLI" files-fix_permissions "$@" </dev/null 2>&1; }

# answers with ok when PHP behind the web server could do it
php() {
    local u="$1" d="$1.example.net" i out
    for i in 1 2 3 4 5 6 7 8 9 10; do
        out=$(curl -s -m 20 -H "Host: $d" -G --data-urlencode "do=$2" --data-urlencode "p=$3" "http://127.0.0.1:$(http_port "$u")/pw-probe.php")
        [[ "$out" == probe:* ]] && break
        sleep 2
    done
    [ "$out" = "probe:ok" ] || { echo "    PHP $2 $3: ${out:0:200}"; return 1; }
}
ftp_do() { local user="$1"; shift; curl -sS -m 30 --ftp-skip-pasv-ip -u "$user:$PASSW" "$@" 2>&1; }
ftp_put() { local out; out=$(echo ftp | ftp_do "$1" -T - "ftp://127.0.0.1/$2") || { echo "    FTP $2: ${out:0:200}"; return 1; }; }
ftp_rm() { ftp_do "$1" -Q "-DELE $2" "ftp://127.0.0.1/" >/dev/null; }
gid_of() { stat -c %g "$1"; }

wordpress() {
    local u="$1" c="$2" d="$1.example.net" v db=mariadb i
    v="$(vol "$u")/$d"
    [ "$(env_of "$u" MYSQL_TYPE)" = mysql ] && db=mysql
    up "$u" "$db" "$c" "$3"
    for i in $(seq 60); do pod "$u" exec "$db" sh -c 'mariadb -e "SELECT 1" 2>/dev/null || mysql -e "SELECT 1"' >/dev/null 2>&1 && break; sleep 2; done
    pod "$u" exec "$db" sh -c 'M=$(command -v mariadb || command -v mysql); $M -e "CREATE DATABASE wp; CREATE USER wp@\"%\" IDENTIFIED BY \"wp-pass-1\"; GRANT ALL ON wp.* TO wp@\"%\""' >/dev/null 2>&1
    wp() { pod "$u" exec "$c" php -d memory_limit=-1 -d open_basedir=none -d disable_functions= /usr/local/bin/wp --allow-root --path="$WWW/$d" "$@"; }
    {
        wp core download --force
        wp config create --dbname=wp --dbuser=wp --dbpass=wp-pass-1 --dbhost="$db" --force
        wp config set FS_METHOD direct
        wp core install --url="http://$d" --title=test --admin_user=pw --admin_password="$PASSW" --admin_email=pw@example.net --skip-email
    } >"/tmp/wp-$u.log" 2>&1
    cat > "$v/pw-probe.php" <<'PHP'
<?php
$p = __DIR__ . '/' . ($_GET['p'] ?? ''); $ok = false;
error_reporting(0);
switch ($_GET['do']) {
case 'write': $ok = file_put_contents($p, 'php') !== false; break;
case 'delete': $ok = unlink($p); break;
case 'upload': require __DIR__ . '/wp-load.php'; $r = wp_upload_bits($_GET['p'], null, 'x'); $ok = !$r['error']; break;
case 'mkdir': $ok = mkdir($p); break;
}
echo 'probe:' . ($ok ? 'ok' : 'failed as ' . posix_geteuid() . ':' . posix_getegid());
PHP
    wp core is-installed || { cat "/tmp/wp-$u.log"; rm -f "/tmp/wp-$u.log"; return 1; }
    rm -f "/tmp/wp-$u.log"
}

echo "Two accounts, $OLS on OpenLiteSpeed and $APA on Apache"
account() { oc user-add "$1" "$PASSW" "$1@example.net" "$PLAN" --webserver="$2" --no-sentinel >/dev/null 2>&1; oc domains-add "$1.example.net" "$1" >/dev/null 2>&1; }
# one by one, two at the same time are refused
account "$OLS" openlitespeed; account "$APA" apache
id "$OLS" >/dev/null 2>&1 && id "$APA" >/dev/null 2>&1 || { fail "the accounts could not be made"; exit 1; }
VO="$(vol "$OLS")/$OLS.example.net"; VA="$(vol "$APA")/$APA.example.net"
UO=$(id -u "$OLS"); UA=$(id -u "$APA")
PHPV="php-fpm-$(env_of "$APA" DEFAULT_PHP_VERSION)"

echo "WordPress"
wordpress "$OLS" openlitespeed openlitespeed & WO=$!
wordpress "$APA" "$PHPV" apache & WA=$!
check "installed on OpenLiteSpeed" wait "$WO"
check "installed on Apache" wait "$WA"

site_works() {
    local u="$1" n="$2"
    check "$n: WordPress saves an upload" php "$u" upload "up-$RANDOM.txt"
    check "$n: PHP writes in plugins" php "$u" write "wp-content/plugins/pw-$RANDOM.txt"
    check "$n: PHP changes wp-config.php's folder and an existing file" php "$u" write "readme.html"
}

echo "Fix Permissions with the containers running"
OUT=$(fixp "$OLS"); check "OpenLiteSpeed: reports success" [ $? = 0 ]
site_works "$OLS" OpenLiteSpeed
OUT=$(fixp "$APA"); check "Apache: reports success" [ $? = 0 ]
check "Apache: files have the account's group" [ "$(gid_of "$VA/index.php")" = "$UA" ]
site_works "$APA" Apache

echo "Fix Permissions with the web server stopped (#1537)"
pod "$OLS" stop -t 5 openlitespeed >/dev/null 2>&1
OUT=$(fixp "$OLS"); RC=$?
check "it reports success" [ "$RC" = 0 ]
check "the files keep the account's group" [ "$(gid_of "$VO/index.php")" = "$UO" ]
OUT=$(fixp "$OLS" "$OLS.example.net/wp-content"); RC=$?
check "the same for one folder" [ "$RC/$(gid_of "$VO/wp-content")" = "0/$UO" ]
up "$OLS" openlitespeed
site_works "$OLS" "OpenLiteSpeed after the start"

echo "FTP accounts"
for u in "$OLS" "$APA"; do
    d="$u.example.net"
    oc ftp-add "site@$d" "$PASSW" "$WWW/$d" "$u" >/dev/null 2>&1
    oc ftp-add "shop@$d" "$PASSW" "$WWW/$d/shop" "$u" >/dev/null 2>&1
    oc ftp-add "root@$d" "$PASSW" "$WWW/" "$u" >/dev/null 2>&1
    check "$u has three" [ "$(oc ftp-list "$u" 2>/dev/null | grep -c "@$d")" = 3 ]
done

ftp_works() {
    local u="$1" n="$2" d="$1.example.net" x=$RANDOM
    OUT=$(fixp "$u"); check "$n: Fix Permissions reports success" [ $? = 0 ]
    site_works "$u" "$n"
    check "$n: PHP writes in the FTP folder" php "$u" write "shop/php-$x.txt"
    check "$n: FTP user of the site uploads" ftp_put "site@$d" "wp-content/ftp-$x.txt"
    check "$n: FTP user of the folder uploads" ftp_put "shop@$d" "ftp-$x.txt"
    check "$n: FTP user of all sites uploads" ftp_put "root@$d" "$d/root-$x.txt"
    check "$n: FTP user deletes a file PHP made" ftp_rm "shop@$d" "php-$x.txt"
    ftp_do "shop@$d" --path-as-is -T /etc/hostname "ftp://127.0.0.1/%2e%2e/%2e%2e/out-$x.txt" >/dev/null
    check "$n: FTP user can't leave the folder" [ -z "$(find "$(vol "$u")" -name "out-$x.txt" -not -path '*/shop/*')" ]
    fixp "$u" >/dev/null
    check "$n: PHP changes a file from FTP" php "$u" write "shop/ftp-$x.txt"
    check "$n: FTP user changes a file from PHP" ftp_put "shop@$d" "ftp-$x.txt"
    check "$n: PHP makes a folder" php "$u" mkdir "shop/dir-$x"
    fixp "$u" >/dev/null
    check "$n: FTP user uploads in it" ftp_put "shop@$d" "dir-$x/a.txt"
}
if ftp_up; then
    ftp_works "$OLS" OpenLiteSpeed
    ftp_works "$APA" Apache
    pod "$OLS" stop -t 5 openlitespeed >/dev/null 2>&1
    fixp "$OLS" >/dev/null; up "$OLS" openlitespeed
    check "with the web server stopped PHP keeps the FTP folder" php "$OLS" write "shop/later.txt"
    check "and so does the FTP user" ftp_put "shop@$OLS.example.net" "later-ftp.txt"
else
    skip "FTP uploads, the FTP server could not be started"
fi

echo "Modes"
chmod 200 "$VO/readme.html" "$VO/shop"
fixp "$OLS" >/dev/null
check "files are 664 and folders 775" [ "$(stat -c %a "$VO/readme.html")/$(stat -c %a "$VO/shop" | tail -c 4)" = 664/775 ]
check "nothing in the other account changed its group" [ "$(gid_of "$VA/index.php")" = "$UA" ]
