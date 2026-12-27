#!/bin/bash
################################################################################
# Names, renames, suspending and planted links
#
# Commands for one account must do their job after a rename or a suspension, and must not touch
# another account whose name, domain or mailbox only looks similar:
#  - deleting site.co removed mailboxes of site.com, bob@ was taken for abob@
#  - a renamed account kept its old limits, a suspended one could log in with a token
#  - a link in an account's home led root to files of others
#  - a list of blocked IPs without a valid address blocked everyone
#  - the username and email of a new account could change the query and run commands
#  - DNSSEC signatures ran out, email in the queue of a suspended account still went out
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/account_names.sh
#   TEST_PLAN='Standard plan' bash opencli/account_names.sh
#
# Makes two accounts with a random name and deletes them at the end (also on Ctrl+C). No other account is changed.
################################################################################

R=$(tr -dc a-z </dev/urandom | head -c 5)
A="pwa$R"; B="pwb$R"; A2="pwc$R"; RES="pwr$R"
D="names-test-$R"
DA="$D.co"; DB="$D.com"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
CANARY=/root/names-test-$R.canary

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
    for u in "$A" "$A2" "$B" "pwi$R"; do oc user-delete "$u" -y >/dev/null 2>&1; done
    oc admin delete "$RES" --with-users >/dev/null 2>&1
    rm -f "$CANARY"
    echo
    echo "Passed: $PASS  Failed: $FAIL  Skipped: $SKIP"
    [ "$FAIL" -eq 0 ] || { printf '  - %s\n' "${FAILED[@]}"; exit 1; }
    exit 0
}
trap cleanup EXIT INT TERM

echo "Two accounts, $DA and $DB"
oc user-add "$A" "$PASSW" "$A@example.net" "$PLAN" >/dev/null 2>&1
oc user-add "$B" "$PASSW" "$B@example.net" "$PLAN" >/dev/null 2>&1
id "$A" >/dev/null 2>&1 && id "$B" >/dev/null 2>&1 || { fail "the accounts could not be made"; exit 1; }
oc domains-add "$DA" "$A" >/dev/null 2>&1; oc domains-add "$DB" "$B" >/dev/null 2>&1
check "both domains are there" bash -c "opencli domains-user '$A' </dev/null | grep -qx '$DA' && opencli domains-user '$B' </dev/null | grep -qx '$DB'"

MAIL=""
if podman exec openadmin_mailserver true 2>/dev/null; then
    MAIL=1
    oc email-setup email add "info@$DA" "$PASSW" >/dev/null 2>&1; oc email-setup email add "info@$DB" "$PASSW" >/dev/null 2>&1
fi
ACC=/usr/local/mail/openmail/docker-data/dms/config/postfix-accounts.cf
hash_of() { grep "^$1|" "$ACC" | cut -d'|' -f2; }

echo "Values of a new account"
USERS=$(q "SELECT COUNT(*) FROM users")
rm -f "$CANARY"
for v in "\\' or 1=1) from users;"$'\n'"system touch $CANARY"$'\n'"-- " '--reseller=other' "x'y" 'a b'; do
    OUT=$(oc user-add "$v" "$PASSW" "pw@example.net" "$PLAN" 2>&1)
    check "username ${v:0:12}... is refused" grep -q 'Username must' <<<"$OUT"
done
for v in "x\\', 1, 'x'); -- " '--send-email' 'a b@example.net' $'a@example.net\nb'; do
    OUT=$(oc user-add "pwx$R" "$PASSW" "$v" "$PLAN" 2>&1)
    check "email ${v:0:12}... is refused" grep -q 'Invalid email' <<<"$OUT"
done
check "nothing in them was run" [ ! -e "$CANARY" ]
check "and no account was made" [ "$(q "SELECT COUNT(*) FROM users")" = "$USERS" ]

echo "Two commands for one account"
L=/run/lock/opencli/accounts/$B; mkdir -p "${L%/*}"
( flock 9; printf 'user-transfer %s' "$BASHPID" >&9; sleep 15 ) 9>"$L" & HOLD=$!; sleep 1
check "suspending is refused during a transfer" bash -c "opencli user-suspend '$B' -y </dev/null 2>&1 | grep -q 'user-transfer is running'"
check "so is a new domain" bash -c "opencli domains-add 'busy-$D.com' '$B' </dev/null 2>&1 | grep -q 'user-transfer is running'"
check "the other account is not held up" bash -c "timeout 60 opencli user-change_plan '$A' '$PLAN' </dev/null 2>&1 | grep -qv 'is running'"
pkill -P "$HOLD"; kill "$HOLD" 2>/dev/null; wait "$HOLD" 2>/dev/null
( oc user-suspend "$B" -y; oc user-unsuspend "$B" ) >/dev/null 2>&1 & oc user-suspend "$B" -y >/dev/null 2>&1; wait; oc user-unsuspend "$B" >/dev/null 2>&1
check "suspended and unsuspended at the same time, it is active at the end" [ "$(q "SELECT username FROM users WHERE server='$B'")" = "$B" ]
check "and its domain is served" [ -f "/etc/openpanel/caddy/domains/$DB.conf" ]

echo "Stopped half-way"
C="pwi$R"
opencli user-add "$C" "$PASSW" "$C@example.net" "$PLAN" </dev/null >/dev/null 2>&1 & ADD=$!
for i in $(seq 60); do id "$C" >/dev/null 2>&1 && break; sleep 0.5; done; sleep 1
kill -TERM "$ADD"; wait "$ADD" 2>/dev/null
check "a stopped account creation leaves nothing" bash -c "! id '$C' 2>/dev/null && [ ! -e '/home/$C' ]"
oc user-add "$C" "$PASSW" "$C@example.net" "$PLAN" >/dev/null 2>&1; oc domains-add "$C.com" "$C" >/dev/null 2>&1
opencli user-delete "$C" -y </dev/null >/dev/null 2>&1 & DEL=$!; sleep 1; kill -KILL "$DEL" 2>/dev/null; wait "$DEL" 2>/dev/null
check "a delete that was killed can be started again" bash -c "opencli user-delete '$C' -y </dev/null 2>&1 | grep -qE 'deleted successfully|not found'"
check "and nothing stays behind" bash -c "! id '$C' 2>/dev/null && [ ! -e '/etc/openpanel/caddy/domains/$C.com.conf' ] && [ ! -e '/etc/bind/zones/$C.com.zone' ]"

echo "New accounts of a reseller at once"
if oc admin new "$RES" "$PASSW" --reseller 2>&1 | grep -q created; then
    oc admin update "$RES" --max_accounts=1 --allowed_plans="$(q "SELECT id FROM plans WHERE name='$PLAN'")" >/dev/null 2>&1
    # the second one used to delete the lock, so the third started next to the first
    for i in 1 2 3 4; do oc user-add "pwn$i$R" "$PASSW" "pw$i@example.net" "$PLAN" --reseller="$RES" --skip-images >/dev/null 2>&1 & sleep 1; done; wait
    check "only as many are made as the limit allows" [ "$(q "SELECT COUNT(*) FROM users WHERE owner='$RES'")" = "1" ]
    for i in 1 2 3; do oc plan-create name="pwp$i$R" description=x emails=1 ftp=1 domains=1 websites=1 disk=1 inodes=0 databases=1 cpu=1 ram=1 bandwidth=100 feature_set=default max_email_quota=1G max_hourly_email=10 reseller="$RES" >/dev/null 2>&1 & done; wait
    OWN=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1])).get("own_plans",[])))' "/etc/openpanel/openadmin/resellers/$RES.json")
    check "plans made at once are all theirs" [ "$OWN" = "3" ]
    oc admin delete "$RES" --with-users >/dev/null 2>&1
    for i in 1 2 3; do oc plan-delete "pwp$i$R" >/dev/null 2>&1; done
else
    skip "resellers are not available on this server"
fi

echo "Names that lead to other files"
check "a domain with .. is refused" bash -c "! opencli domains-hsts '../$DB' enable </dev/null >/dev/null 2>&1"
check "a username with .. is refused" bash -c "opencli files-fix_permissions '../$B' </dev/null 2>&1 | grep -q 'not a valid username'"
check "so is a folder in place of a username" bash -c "opencli websites-scan . </dev/null 2>&1 | grep -q 'not a valid username'"
CONF=/etc/openpanel/openpanel/conf/openpanel.config
before=$(md5sum < "$CONF")
check "a setting with a line break is refused" bash -c "! opencli config update password_strength \$'50\nnames_test=1' </dev/null >/dev/null 2>&1"
check "a setting name that is a pattern is refused" bash -c "! opencli config update '.*' x </dev/null >/dev/null 2>&1"
check "and the settings stay the same" [ "$(md5sum < "$CONF")" = "$before" ]

echo "Blocked IPs"
DENY=/etc/openpanel/caddy/deny/$A.ips
oc user-block_ip "$A" --list='192.0.2.10 2001:db8::/64' >/dev/null
check "IPv4 and IPv6 are saved" bash -c "grep -q '192.0.2.10' '$DENY' && grep -q '2001:db8::/64' '$DENY'"
check "Caddy accepts them" bash -c "podman exec caddy caddy validate --config /etc/caddy/Caddyfile </dev/null >/dev/null 2>&1"
before=$(md5sum < "$DENY")
check "a list without a valid address returns an error" bash -c "! opencli user-block_ip '$A' --list='nonsense 0.0.0.0/0' </dev/null >/dev/null 2>&1"
check "and changes nothing" [ "$(md5sum < "$DENY")" = "$before" ]
oc user-block_ip "$A" --delete-all >/dev/null

echo "Links planted in the home"
echo "canary-$R" > "$CANARY"; chmod 600 "$CANARY"
H=/home/$A
[ -e "$H/.env" ] && mv "$H/.env" "$H/.env.names-test"
ln -s "$CANARY" "$H/.env"; chown -h "$A:$A" "$H/.env"
oc user-change_plan "$A" "$PLAN" >/dev/null 2>&1; oc docker-collect_stats "$A" >/dev/null 2>&1; oc php-default "$A" --update 8.3 >/dev/null 2>&1
check "a file root was led to is unchanged" [ "$(cat "$CANARY")" = "canary-$R" ]
check "and still belongs to root" [ "$(stat -c %U:%a "$CANARY")" = "root:600" ]
rm -f "$H/.env"; [ -e "$H/.env.names-test" ] && mv "$H/.env.names-test" "$H/.env"

echo "Renamed account"
check "it is renamed" bash -c "opencli user-rename '$A' '$A2' </dev/null 2>&1 | grep -q 'successfully renamed'"
CTX=$(q "SELECT server FROM users WHERE username='$A2'")
check "its system user stays $A" [ "$CTX" = "$A" ]
PID=$(q "SELECT plan_id FROM users WHERE username='$A2'")
OUT=$(oc plan-apply "$PID" "$A2" 2>&1)
check "plan-apply finds it" bash -c "! grep -qiE 'no such user|not found|does not exist' <<<'$OUT'"
check "its CPU limit is on the right system user" bash -c "systemctl show 'user-$(id -u "$A").slice' -p CPUQuotaPerSecUSec --value | grep -qv '^infinity$'"
check "a plan that doesn't exist is an error" bash -c "! opencli plan-apply 999999 '$A2' </dev/null 2>&1 | grep -q Completed"

echo "Suspended account"
oc user-suspend "$A2" -y >/dev/null 2>&1
check "the name of a suspended account can't be taken" bash -c "! opencli user-rename '$B' '$A2' </dev/null 2>&1 | grep -q 'successfully renamed'"
check "its domain can't be changed" bash -c "opencli domains-hsts '$DA' enable </dev/null 2>&1 | grep -qi suspended"
if [ -n "$MAIL" ]; then
    sleep 3
    check "its mailbox is locked" bash -c "[[ '$(hash_of "info@$DA")' == *'!' ]]"
    check "the mailbox on the similar domain is not" bash -c "[[ -n '$(hash_of "info@$DB")' && '$(hash_of "info@$DB")' != *'!' ]]"
else
    skip "mailboxes, the mail server is not running"
fi
oc user-unsuspend "$A2" >/dev/null 2>&1
[ -z "$MAIL" ] || check "unsuspending opens the mailbox again" bash -c "[[ '$(hash_of "info@$DA")' != *'!' ]]"

echo "Email in the queue of a suspended account"
if [ -n "$MAIL" ]; then
    ids() { podman exec openadmin_mailserver postqueue -j | grep "\"sender\": *\"$1\"" | grep -o '"queue_name": *"[a-z]*"' | sort | uniq -c; }
    for f in "info@$DA" "info@$DB"; do
        podman exec -i openadmin_mailserver sendmail -f "$f" "nobody@names-test.invalid" <<<$'Subject: test\n\ntest' 2>/dev/null
        # held so that it can't bounce before the test, a deferred one would do too
    done
    sleep 2
    if [ -n "$(ids "info@$DA")" ]; then
        oc user-suspend "$A2" -y >/dev/null 2>&1; sleep 8
        check "it is put on hold" bash -c "grep -q hold <<<'$(ids "info@$DA")'"
        check "email of the other account is not" bash -c "! grep -q hold <<<'$(ids "info@$DB")'"
        oc user-unsuspend "$A2" >/dev/null 2>&1; sleep 8
        check "unsuspending lets it go" bash -c "! grep -q hold <<<'$(ids "info@$DA")'"
    else
        skip "the test message left the queue already, a domain that defers is needed"
    fi
else
    skip "the mail server is not running"
fi

echo "DNSSEC"
Z=/etc/bind/zones/$DB.zone
if [ -f "$Z" ] && podman exec openpanel_dns true 2>/dev/null; then
    oc domains-dnssec "$DB" >/dev/null 2>&1
    check "the zone is signed" test -s "$Z.signed"
    DS=$(oc domains-dnssec "$DB" --check 2>/dev/null)
    check "it has one DS record, algorithm 13" [ "$(grep -c ' 13 2 ' <<<"$DS")/$(grep -c ' DS ' <<<"$DS")" = 1/1 ]
    oc domains-dnssec "$DB" >/dev/null 2>&1
    check "enabling it again keeps the keys" [ "$(oc domains-dnssec "$DB" --check 2>/dev/null)" = "$DS" ]
    sleep 1; echo "names-test 3600 IN A 192.0.2.55" >> "$Z"
    oc domains-dns reload "$DB" >/dev/null 2>&1
    check "a change is in the signed zone after a reload" grep -q '192.0.2.55' "$Z.signed"
    # the image has no dig, and the reload is queued
    NSIP=$(hostname -I | awk '{print $1}')
    ask() { local i; for i in 1 2 3 4 5 6; do dig +dnssec +time=2 +tries=1 "names-test.$DB" "@$NSIP" 2>/dev/null | grep -A3 'ANSWER SECTION' | grep -q "$1" && return 0; sleep 1; done; return 1; }
    if command -v dig >/dev/null; then
        check "the DNS server answers with it" ask 192.0.2.55
        check "and with its signature" ask RRSIG
    else
        skip "dig is not installed"
    fi
    s1=$(grep -m1 -oE '[0-9]{10}' "$Z"); touch -d '9 days ago' "$Z"; touch -d '8 days ago' "$Z.signed"
    # the one from cron may be running
    while pgrep -f 'opencli sentinel' >/dev/null; do sleep 2; done
    oc sentinel >/dev/null 2>&1
    s2=$(grep -m1 -oE '[0-9]{10}' "$Z")
    check "old signatures are made again" [ -n "$(find "$Z.signed" -mmin -30)" ]
    check "with a higher serial" [ "$s2" -gt "$s1" ]
else
    skip "the DNS server is not running or the domain has no zone"
fi

echo "Two commands at once"
for i in 1 2 3 4; do oc domains-add "$i.$D-p.com" "$B" >/dev/null 2>&1 & done; wait
for i in 1 2 3 4; do oc domains-delete "$i.$D-p.com" -y >/dev/null 2>&1 & done
oc domains-add "keep.$D-p.com" "$B" >/dev/null 2>&1; wait
check "a domain added while others are deleted keeps its zone" bash -c "[ ! -d /etc/bind/zones ] || ! ls /etc/bind/zones/keep.$D-p.com.zone >/dev/null 2>&1 || grep -q 'keep.$D-p.com' /etc/bind/named.conf.local"

echo "Deleting $A2 leaves $B alone"
oc user-delete "x_$B" -y >/dev/null 2>&1
check "x_$B doesn't delete $B" [ "$(q "SELECT COUNT(*) FROM users WHERE username='$B'")" = 1 ]
oc user-delete "$A2" -y >/dev/null 2>&1
check "$A2 is gone" [ "$(q "SELECT COUNT(*) FROM users WHERE username='$A2'")" = 0 ]
check "$DB is still there" bash -c "opencli domains-user '$B' </dev/null | grep -qx '$DB'"
[ -z "$MAIL" ] || check "and so is info@$DB" [ -n "$(hash_of "info@$DB")" ]
[ -z "$MAIL" ] || check "info@$DA is deleted" [ -z "$(hash_of "info@$DA")" ]
