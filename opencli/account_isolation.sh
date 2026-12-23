#!/bin/bash
################################################################################
# Account isolation test
#
# One account must not be able to break or take over another one:
#  - a domain and its www name as two domains stopped Caddy for every account
#  - names under another account's subdomain could be added
#  - any local user could change Caddy's configuration or replace the database
#    socket of another account
#  - phpMyAdmin login links worked more than once, forever, and over plain http
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/account_isolation.sh
#   USER_A=someuser USER_B=otheruser bash opencli/account_isolation.sh
#
# Needs two accounts with room for a few domains. The domains it adds are under
# isolation-test-*.com and are deleted at the end (also on Ctrl+C).
################################################################################

A="${USER_A:-testinguser}"
B="${USER_B:-testinguser2}"
SITES=/etc/openpanel/caddy/domains
RUN=$(date +%s)
D="isolation-test-$RUN"

PASS=0; FAIL=0; SKIP=0
FAILED=()
GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[0;33m'; NC='\033[0m'

pass() { echo -e "  ${GREEN}PASS${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}FAIL${NC} $1"; FAIL=$((FAIL+1)); FAILED+=("$1"); }
skip() { echo -e "  ${YELLOW}SKIP${NC} $1"; SKIP=$((SKIP+1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

[ "$(id -u)" = "0" ] || { echo "Run as root on the OpenPanel server."; exit 1; }
command -v opencli >/dev/null || { echo "opencli not found, run this on the OpenPanel server."; exit 1; }
for u in "$A" "$B"; do id "$u" >/dev/null 2>&1 || { echo "User $u does not exist, set USER_A and USER_B."; exit 1; }; done

OUT=""
add() { OUT=$(opencli domains-add "$@" --skip_dns --skip_vhost --skip_containers --skip-sentinel </dev/null 2>&1); }
adds() { add "$@"; }
refuses() { ! add "$@" && ! known "$1" && [ ! -e "$SITES/$1.conf" ]; }
known() { ! opencli domains-whoowns "$1" </dev/null | grep -q 'not found in the database'; }
caddy_ok() { podman exec caddy caddy validate --config /etc/caddy/Caddyfile </dev/null >/dev/null 2>&1; }
as() { local u="$1"; shift; (cd / && sudo -u "$u" "$@") </dev/null; }

cleanup() {
    trap - EXIT INT TERM
    local d
    for d in $(opencli domains-all </dev/null 2>/dev/null | grep -oE "[a-z0-9.-]*$D-[a-z]+\.com" | sort -u); do opencli domains-delete "$d" -y </dev/null >/dev/null 2>&1; done
    rm -f "$SITES"/*"$D"* /etc/openpanel/caddy/mail_domains/*"$D"*
    [ -z "$TOKEN_FILE" ] || rm -f "$TOKEN_FILE"
    echo
    echo "Passed: $PASS  Failed: $FAIL  Skipped: $SKIP"
    [ "$FAIL" -eq 0 ] || { printf '  - %s\n' "${FAILED[@]}"; exit 1; }
    exit 0
}
trap cleanup EXIT INT TERM

echo "A domain and its www name"
check "Caddy accepts its configuration before the test" caddy_ok
check "domain is added" adds "$D-a.com" "$A"
check "its www name is refused for the same user" refuses "www.$D-a.com" "$A"
check "its www name is refused for another user" refuses "www.$D-a.com" "$B"
check "www name without the domain is added" adds "www.$D-b.com" "$A"
check "the domain is then refused for the same user" refuses "$D-b.com" "$A"
check "the domain is then refused for another user" refuses "$D-b.com" "$B"
check "Caddy still accepts its configuration" caddy_ok

echo "Accounts that have both from an older version"
check "restore can still add both" adds "$D-b.com" "$A" --with-www
check "www is only in its own file" bash -c "! grep -q 'www\.' '$SITES/$D-b.com.conf' && grep -q 'https://www.$D-b.com' '$SITES/www.$D-b.com.conf'"
check "Caddy accepts both" caddy_ok
sed -i "s#^\(https\?://\)$D-b.com {#\1$D-b.com, \1www.$D-b.com {#" "$SITES/$D-b.com.conf"
check "an old pair does break Caddy (the test can tell)" bash -c "! podman exec caddy caddy validate --config /etc/caddy/Caddyfile </dev/null >/dev/null 2>&1"
check "a new domain is refused while the configuration is invalid" refuses "$D-c.com" "$B"
opencli domains-add-bg www-pairs </dev/null >/dev/null
check "the update step fixes it" caddy_ok

echo "A domain Caddy refuses"
printf 'https://%s-d.com {\n  tls internal\n}\n' "$D" > "$SITES/zz-$D.conf"
check "is not added and leaves nothing behind" refuses "$D-d.com" "$A"
rm -f "$SITES/zz-$D.conf"
check "can be added once the conflict is gone" adds "$D-d.com" "$A"

echo "Names under another account's subdomain"
if [ "$(opencli config get permit_subdomain_sharing </dev/null 2>/dev/null)" = "yes" ]; then
    skip "permit_subdomain_sharing is on"
else
    adds "shop.$D-e.com" "$B"
    for n in mail webmail www a.b a.b.c.d.e.f; do
        check "$n.shop is refused" refuses "$n.shop.$D-e.com" "$A"
    done
    check "the owner can add mail.shop" adds "mail.shop.$D-e.com" "$B"
    check "a name next to it is still free" adds "blog.$D-e.com" "$A"
fi
check "Caddy accepts its configuration" caddy_ok

echo "Caddy admin API"
check "port 2019 is closed for accounts" bash -c "! (cd / && sudo -u '$A' curl -s -m 5 -o /dev/null http://127.0.0.1:2019/config/)"
SOCK=/proc/$(podman inspect caddy --format '{{.State.Pid}}')/root/run/caddy-admin.sock
check "root reaches it on the socket" curl -s -f -m 5 -o /dev/null --unix-socket "$SOCK" http://localhost/config/
check "accounts can't open the socket" bash -c "! (cd / && sudo -u '$A' curl -s -m 5 -o /dev/null --unix-socket '$SOCK' http://localhost/config/)"
check "caddy reload works" bash -c "podman exec caddy caddy reload --config /etc/caddy/Caddyfile </dev/null >/dev/null 2>&1"

echo "Sockets folder"
for h in /home/*/sockets; do
    [ -d "$h" ] || continue
    [ $((0$(stat -c %a "$h") & 022)) -eq 0 ] || { fail "$h can be changed by other users ($(stat -c %a "$h"))"; WRITABLE=1; }
done
[ -n "$WRITABLE" ] || pass "no account's sockets folder can be changed by other users"
if as "$A" mv "/home/$B/sockets/redis" "/home/$B/sockets/redis.stolen" 2>/dev/null; then
    mv "/home/$B/sockets/redis.stolen" "/home/$B/sockets/redis"
    fail "another account can replace a service's folder"
else
    pass "another account can't replace a service's folder"
fi

echo "phpMyAdmin"
HOST=$(opencli domain </dev/null)
if curl -sk -m 5 -o /dev/null --resolve "$HOST:2053:127.0.0.1" "https://$HOST:2053/"; then
    if [ -f /etc/csf/csf.conf ]; then
        check "port 8888 is closed when the domain serves phpMyAdmin" bash -c "! grep -E '^TCP6?_IN' /etc/csf/csf.conf | grep -qE '[\",]8888[\",]'"
    else
        skip "port 8888, csf is not installed"
    fi
    URL="https://$HOST:2053/pma.php"
else
    URL="http://127.0.0.1:8888/pma.php"
fi
if [ -S "/home/$A/sockets/mysqld/mysqld.sock" ]; then
    TOKEN_FILE="/home/$A/pma.token"
    code() { curl -sk -m 20 -o /dev/null -w '%{http_code}' --resolve "$HOST:2053:127.0.0.1" "$URL?user=$A&token=$1"; }
    tok() { tr -dc a-f0-9 </dev/urandom | head -c 64; }
    T1=$(tok); T2=$(tok); T3=$(tok); NOW=$(date +%s)
    rm -f "$TOKEN_FILE"
    hash() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
    printf '%s %s\n' "$(hash "$T1")" "$((NOW-5))" "$(hash "$T2")" "$((NOW+60))" "$(hash "$T3")" "$((NOW+60))" > "$TOKEN_FILE"
    chown "$A:$A" "$TOKEN_FILE"; chmod 644 "$TOKEN_FILE"
    check "what's in the file is not a login link" [ "$(code "$(hash "$T3")")" = 403 ]
    check "an expired login link is refused" [ "$(code "$T1")" = 403 ]
    check "a login link works" [ "$(code "$T2")" = 302 ]
    check "it doesn't work again" [ "$(code "$T2")" = 403 ]
    check "one opened in another tab works" [ "$(code "$T3")" = 302 ]
    check "a wrong token is refused" [ "$(code "$(tok)")" = 403 ]
    check "no token shows a message, not a redirect loop" [ "$(code "")" = 403 ]
else
    skip "login links, MySQL of $A is not running"
fi
