#!/bin/bash
################################################################################
# Importing a CyberPanel backup somebody changed
#
# The backup comes from a customer and the import runs as root, so it checks that
#  - a database dump, name or password can't run a command on the server
#  - links in the backup don't make root read or write files elsewhere
#  - a username that is a path is refused
#  - a backup in the format CyberPanel makes comes in with its files, database and certificate
#
# Run as root ON the OpenPanel server, not on the playwright server:
#   bash opencli/cyberpanel_import.sh
#   IMPORT_BRANCH=podman TEST_PLAN='Standard plan' bash opencli/cyberpanel_import.sh
#
# Makes three accounts with a random name and deletes them at the end (also on Ctrl+C). No other account is changed.
################################################################################

BRANCH="${IMPORT_BRANCH:-podman}"
R=$(tr -dc a-z </dev/urandom | head -c 5)
V="pwv$R"; E="pwe$R"; G="pwg$R"
PASSW="Pw-$(tr -dc A-Za-z0-9 </dev/urandom | head -c 14)!7"
T=$(mktemp -d /root/cyberpanel-test.XXXXXX)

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

git clone -q --depth 1 --branch "$BRANCH" https://github.com/stefanpejcic/CyberPanel-to-OpenPanel "$T/import" || { fail "the import script could not be cloned"; exit 1; }

# a small CyberPanel backup of user $1, public_html/ in it is the whole home folder
backup() {
    w="$T/b"; d="cyb-$E.com"; [ "$1" = "$G" ] && d="cyb-$G.com"
    rm -rf "$w"; mkdir -p "$w/public_html/public_html" "$w/public_html/shop"
    echo "hello-$R" > "$w/public_html/public_html/index.html"; echo shop > "$w/public_html/shop/index.html"
    printf 'CREATE TABLE a (b INT);\nINSERT INTO a VALUES (42);\n' > "$w/pw${R}_wp.sql"
    cat > "$w/meta.xml" <<XML
<?xml version="1.0" ?>
<metaFile>
  <BackupWholeDir>1</BackupWholeDir>
  <masterDomain>$d</masterDomain>
  <phpSelection>PHP 8.3</phpSelection>
  <externalApp>$1</externalApp>
  <userName>admin</userName>
  <email>pw@example.net</email>
  <ChildDomains>
    <domain>
      <domain>shop.$d</domain>
      <phpSelection>PHP 8.3</phpSelection>
      <path>/home/$d/shop</path>
    </domain>
  </ChildDomains>
  <Databases>
    <database>
      <dbName>pw${R}_wp</dbName>
      <databaseUsers>
        <dbUser>pw${R}_wp</dbUser>
        <dbHost>localhost</dbHost>
        <password>*6BB4837EB74329105EE4568DDA7DC67ED2CA2AD9</password>
      </databaseUsers>
    </database>
  </Databases>
</metaFile>
XML
}
# with quotes, the way OpenAdmin sends them
import() {
    tar -C "$T/b" -czf "$T/backup-$1.tar.gz" .
    bash "$T/import/cp-import.sh" --backup-location="'$T/backup-$1.tar.gz'" --plan-name="'$PLAN'" > "$T/$1.log" 2>&1 </dev/null
}
data() { echo "/home/$1/docker-data/volumes/$1_html_data/_data"; }

oc user-add "$V" "$PASSW" "$V@example.net" "$PLAN" >/dev/null 2>&1
id "$V" >/dev/null 2>&1 || { fail "the account could not be made"; exit 1; }
oc domains-add "cyb-$V.com" "$V" >/dev/null 2>&1

echo "A changed backup"
mkdir "$T/ran"; echo keep > "$T/target"; echo "secret-$R" > "$T/secret"; chmod 600 "$T/secret"
backup "$E"
printf '\\! touch %s\nsystem touch %s\n' "$T/ran/dump" "$T/ran/dump2" >> "$w/pw${R}_wp.sql"
sed -i "s|shop\.$d|cyb-$V.com|" "$w/meta.xml"
ln -s "$T/secret" "$w/$d.privkey.pem"; ln -s "$T/secret" "$w/x.sql"
ln -s "$T/target" "$w/public_html/.cyberpanel-import-ssl-$d.key"; ln -s "$T/secret" "$w/public_html/private"
import "$E"
check "nothing in it is run on the server" [ -z "$(ls "$T/ran")" ]
check "root isn't led to write elsewhere" [ "$(cat "$T/target")" = keep ]
check "or to open a private file" [ "$(stat -c '%a %U' "$T/secret")" = "600 root" ]
check "links outside the website's files are removed" grep -q "Removed 2 link" "$T/$E.log"
check "the domain of the other account stays theirs" bash -c "opencli domains-whoowns 'cyb-$V.com' | grep -qw '$V'"

owner=$(stat -c '%U %a' /home / /etc | md5sum)
for name in .. ../../etc -x ''; do
    backup "$G"; sed -i "s|<externalApp>.*</externalApp>|<externalApp>$name</externalApp>|; s|<userName>.*</userName>|<userName>$name</userName>|" "$w/meta.xml"
    import bad
    check "username '$name' is refused" grep -q "FATAL ERROR: Username" "$T/bad.log"
done
backup "$G"; rm -rf "$w/public_html"; ln -s /etc "$w/public_html"; import bad
check "public_html that is a link is refused" grep -q "FATAL ERROR: There is no public_html" "$T/bad.log"
check "and the server's folders keep their owner" [ "$(stat -c '%U %a' /home / /etc | md5sum)" = "$owner" ]

echo "A normal backup"
backup "$G"
printf '[req]\ndistinguished_name=dn\nx509_extensions=v3\n[dn]\n[v3]\nbasicConstraints=CA:TRUE\n' > "$T/o.cnf"
openssl req -config "$T/o.cnf" -x509 -newkey rsa:2048 -nodes -keyout "$T/ca.key" -out "$T/ca.pem" -days 9 -subj "/CN=pw-$R" 2>/dev/null
openssl req -config "$T/o.cnf" -newkey rsa:2048 -nodes -keyout "$w/$d.privkey.pem" -out "$T/r.csr" -subj "/CN=$d" 2>/dev/null
openssl x509 -req -in "$T/r.csr" -CA "$T/ca.pem" -CAkey "$T/ca.key" -CAcreateserial -out "$w/$d.cert.pem" -days 9 2>/dev/null
import "$G"
check "it finishes" bash -c "tail -n 5 '$T/$G.log' | grep -q SUCCESS"
check "under the system user of the website, not its owner admin" id "$G"
check "with its files" grep -q "hello-$R" "$(data "$G")/public_html/index.html"
check "that belong to the account" [ "$(stat -c %U "$(data "$G")/public_html/index.html")" = "$G" ]
check "the domain is there" bash -c "opencli domains-whoowns '$d' | grep -qw '$G'"
check "and the addon domain with its folder" bash -c "opencli domains-docroot 'shop.$d' | grep -q /var/www/html/shop"
c=$(grep -oP '^MYSQL_TYPE=\K.*' "/home/$G/.env" | tr -d '"')
check "the database is there" bash -c "opencli podman '$G' exec '$c' sh -c '\$(command -v mariadb || command -v mysql) -uroot -N -e \"SELECT b FROM pw${R}_wp.a\"' </dev/null 2>/dev/null | grep -q 42"
check "with its user and password" bash -c "opencli podman '$G' exec '$c' sh -c '\$(command -v mariadb || command -v mysql) -upw${R}_wp -p123456 -h127.0.0.1 -N -e \"SELECT b FROM pw${R}_wp.a\"' </dev/null 2>/dev/null | grep -q 42"
check "the certificate is installed" grep -q "Installed 1 custom" "$T/$G.log"
check "nothing is left in /tmp" [ -z "$(ls -d /tmp/cyberpanel_import_* 2>/dev/null)" ]
