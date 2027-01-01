#!/bin/bash
#
# Puts the shared E2E box back into the state the suites expect, run over SSH
# before a suite starts:
#   ssh root@box "PANEL_USERNAME=... PANEL_PASSWORD=... bash -s" < e2e-baseline.sh
#
# The admin suite turns modules off and recreates accounts, so whatever it
# leaves behind must not decide whether the user panel suite passes.
#   - on a locked test box (/root/.e2e-box.lock) what earlier runs left is removed and the settings are the shipped ones,
#     so a spec sees the same server everywhere, not what piled up on this one
#   - every module of the default feature set is enabled (missing ones added, nothing turned off)
#   - the test account is on the "Developer plus" plan, made again from scratch when a password was given,
#     the same for a second account the serial specs run on (SERIAL_USERNAME, default <username>2), printed for .env
#   - the file agent and the mail server start like on a new server (no zones dir yet, nobody ever suspended)
#   - a new random SSH user, folder and key for the backup restore test, printed as BACKUP_SSH_* lines for .env
#   - with backups_v2: the server backs the serial account up every 10 minutes into a folder of its own, and a third account
#     on a plan without databases and emails has one backup, printed as BACKUPS_V2_LIMITED_USERNAME for .env

set -u

CONF=/etc/openpanel/openpanel/conf/openpanel.config
FEATURES=/etc/openpanel/openpanel/features/default.txt
PLAN="Developer plus"
USER_NAME="${PANEL_USERNAME:-testinguser}"
# a second account for the serial specs, same password
SERIAL_NAME="${SERIAL_USERNAME:-${USER_NAME}2}"
restart=0
ZONES=/etc/bind/zones
# moved away at the end of this script, a run killed right then left it there
[ -d "$ZONES.e2e" ] && [ ! -e "$ZONES" ] && mv "$ZONES.e2e" "$ZONES"

# removes what earlier runs left (accounts, plans, feature sets, backups named by the specs) and puts the shipped settings back.
# only on a locked test box, on any other server these could be somebody's settings
clean_box() {
    local OP=/etc/openpanel tmpl name kind f d
    tmpl=$(mktemp -d)

    # users first, a plan or reseller that still has some can't be deleted
    opencli user-list --json 2>/dev/null </dev/null | python3 -c "
import sys, json, re
raw = sys.stdin.read()
for u in json.loads(raw[raw.index('{'):])['data']:
    if re.fullmatch(r'(SUSPENDED_\d+_)?pw[a-z]*\d+', u.get('username', '')): print(u['username'])
" 2>/dev/null | while read -r name; do
        echo "clean: deleting user $name"; opencli user-delete "$name" -y </dev/null >/dev/null 2>&1
    done
    # home folders a killed delete left without their system user
    for d in /home/pw*; do
        name=${d##*/}
        [[ "$name" =~ ^pw[a-z]*[0-9]+$ ]] && ! id "$name" >/dev/null 2>&1 && { echo "clean: removing $d"; rm -rf --one-file-system "$d"; }
    done
    opencli admin list 2>/dev/null </dev/null | cut -d'|' -f1,2 | grep -E '^(pw[a-z0-9]*|tstreseller)[0-9]+\|(user|reseller)$' | while IFS='|' read -r name kind; do
        echo "clean: deleting $kind $name"; opencli admin delete "$name" </dev/null >/dev/null 2>&1; rm -f "$OP/openadmin/resellers/$name.json"
    done
    opencli plan-list --json 2>/dev/null </dev/null | grep -oE '"name": *"pw[a-z]*[0-9]+"' | grep -oE 'pw[a-z]*[0-9]+' | while read -r name; do
        echo "clean: deleting plan $name"; opencli plan-delete "$name" </dev/null >/dev/null 2>&1
    done
    for f in "$OP"/openpanel/features/*.txt; do
        [[ "${f##*/}" =~ ^(pwfs[0-9]+|feature-[a-z0-9]{6,8})\.txt$ ]] && rm -f "$f"
    done
    rm -rf --one-file-system "$OP"/backups/system-pw[0-9]*

    if ! curl -fsSL --max-time 60 https://codeload.github.com/stefanpejcic/openpanel-configuration/tar.gz/refs/heads/main | tar -xz --strip-components=1 -C "$tmpl"; then
        echo "clean: the shipped configuration couldn't be downloaded, settings stay as they are"
        rm -rf "$tmpl"; return
    fi
    # cat keeps the owner and mode of the file on the server
    for f in openpanel/custom_code/{custom.css,custom.js,in_header.html,in_footer.html,welcome.html} openpanel/service/pagespeed.api \
        openpanel/features/{basic,default,dns_only,mysql_only}.txt openadmin/config/notifications.ini php/options.txt \
        bind9/zone_template.txt bind9/zone_template_ipv6.txt docker/compose/2.0/{.env,docker-compose.yml,autostart.services} \
        $(cd "$tmpl" && find nginx/vhosts/1.1 caddy/templates -type f); do
        [ -f "$tmpl/$f" ] && [ -f "$OP/$f" ] && ! cmp -s "$tmpl/$f" "$OP/$f" && { echo "clean: $f"; cat "$tmpl/$f" > "$OP/$f"; }
    done
    sed -i 's/^basic_auth=.*/basic_auth=no/; s/^basic_auth_username=.*/basic_auth_username=/; s/^basic_auth_password=.*/basic_auth_password=/' "$OP/openadmin/config/admin.ini"

    # the usage stats notice is on the dashboard until somebody answers it, the privacy spec does
    rm -f "$OP/openadmin/config/usage_notice_seen"

    # the user suite covers every feature, so the default set has them all; basic stays as shipped
    python3 - "$tmpl/openpanel/conf/openpanel.config" "$CONF" "$FEATURES" <<'PY'
import json, os, re, sys
tmpl, conf, features = sys.argv[1:]
line = re.compile(r'^([a-z][a-z0-9_]*)=(.*)$')
shipped = dict(m.groups() for m in map(line.match, open(tmpl).read().split('\n')) if m)
names = [f['name'] for f in json.load(open('/etc/openpanel/openadmin/config/features.json'))]
plugins = '/etc/openpanel/openpanel/plugins'
names += sorted(d for d in os.listdir(plugins) if os.path.isdir(os.path.join(plugins, d))) if os.path.isdir(plugins) else []
open(features, 'w').write('\n'.join(dict.fromkeys(names)) + '\n')
# empty when shipped means the server's own value (license, name servers, keys), except the ones the specs fill in
filled = {'brand_name', 'logo', 'logo_dark', 'favicon', 'logout_url', 'template', 'ai_name', 'ai_instructions', 'mail_server', 'mail_username',
          'mail_password', 'mail_default_sender'}
own = {'enabled_modules', 'autoupdate', 'autopatch', 'dev_mode'}
# the whole suite logs in from one ip, and the forgot password spec needs the page that's off when shipped
# a GitHub runner can change its ip during a run, the ip check would log everybody out then
suite = {'api': 'on', 'login_ratelimit': '100', 'validate_ip_address_cookie': 'no', 'password_reset': 'yes', 'enabled_modules': '"%s"' % ','.join(dict.fromkeys(names))}
old = open(conf).read()
def value(l):
    m = line.match(l)
    if not m: return l
    k = m[1]
    if k in suite: return '%s=%s' % (k, suite[k])
    if k in shipped and k not in own and (shipped[k] or k in filled) and m[2].strip('"') != shipped[k].strip('"'):
        print('clean: %s back to the shipped value' % k)
        return '%s=%s' % (k, shipped[k])
    return l
new = '\n'.join(map(value, old.split('\n')))
if new != old:
    open(conf, 'w').write(new)
    open('/run/e2e-config-changed', 'w').close()
PY
    [ -e /run/e2e-config-changed ] && { rm -f /run/e2e-config-changed; restart=1; }
    rm -rf "$tmpl"
    systemctl restart admin
    for _ in $(seq 1 30); do curl -ksf --max-time 3 https://127.0.0.1:2087/login >/dev/null && break; sleep 2; done
}
if [ -d /root/.e2e-box.lock ]; then clean_box; fi

# the api specs need the user API and the mongodb specs the mongodb feature, neither is on by default
if [ -f "$CONF" ] && grep -q '^api=off' "$CONF"; then
    new=$(sed 's/^api=off/api=on/' "$CONF") && printf '%s\n' "$new" > "$CONF" && echo "turning on the user API"
    restart=1
fi
if [ -f "$FEATURES" ] && ! grep -qx mongodb "$FEATURES"; then
    echo mongodb >> "$FEATURES" && echo "adding mongodb to the default feature set"
fi
if [ -s "$FEATURES" ] && [ -f "$CONF" ]; then
    current=$(grep -oP '^enabled_modules="?\K[^"]*' "$CONF" | head -1)
    merged="$current"
    while read -r mod; do
        mod=$(echo "$mod" | tr -d '[:space:],')
        [ -z "$mod" ] && continue
        case ",$merged," in
            *",$mod,"*) ;;
            *) merged="${merged:+$merged,}$mod"; echo "enabling module $mod" ;;
        esac
    done < <(tr ',' '\n' < "$FEATURES")
    if [ "$merged" != "$current" ]; then
        sed -i "s|^enabled_modules=.*|enabled_modules=\"$merged\"|" "$CONF"
        restart=1
    fi
fi

# the suite comes from one IP and ran into the per-domain request limit (429 in wp-admin), so the server default is off (0 0).
# the admin spec that checks the limit sets its own on one domain, limits a killed run left on the suite's domains go too
if [ -f /etc/openpanel/caddy/ratelimit.conf ] && ! grep -q '^# default: 0 0$' /etc/openpanel/caddy/ratelimit.conf; then
    echo "turning off the request rate limit for domains"
    opencli domains-ratelimit default 0 0 </dev/null
fi
if grep -qE '^[[:space:]]*import ratelimit_(ip|site) ' /etc/openpanel/caddy/domains/*.conf 2>/dev/null; then
    echo "putting domains with their own request limit back to the default"
    opencli domains-ratelimit --all default </dev/null >/dev/null
fi

# parsed instead of grepped: the grep missed an existing user (#1485: "creating testinguser" -> "already taken"),
# so the plan was never checked. Skips anything printed before the JSON and matches a suspended
# user (SUSPENDED_<ts>_name) too. Prints "<username>\t<suspended 0|1>\t<plan>", nothing when the user doesn't exist
# or the list can't be read
find_user() {
    local who="$1"
    opencli user-list --json 2>/dev/null </dev/null | python3 -c "
import sys, json
raw = sys.stdin.read()
try:
    data = json.loads(raw[raw.index('{'):])['data']
except Exception:
    sys.exit(0)
for u in data:
    name = u.get('username', '')
    if name == '$who' or (name.startswith('SUSPENDED_') and name.endswith('_$who')):
        print('%s\t%d\t%s' % (name, bool(u.get('suspended')), (u.get('package') or {}).get('name', '')))
        break
" 2>/dev/null
}

# reset_account <username> <email>: made again from scratch when a password was given, else unsuspended and moved to the plan
reset_account() {
    local USER_NAME="$1" EMAIL="$2" found user_row name plan
    found=$(find_user "$USER_NAME")
    # right after the deploy step recreates the panel the list came back empty and user-add said "already taken", the system user says the account is there
    for _ in $(seq 1 12); do
        [ -n "$found" ] && break
        id "$USER_NAME" >/dev/null 2>&1 || break
        sleep 5
        found=$(find_user "$USER_NAME")
    done

    # leftovers of earlier runs (databases, domains, apps, crons, backups) make failures hard to tell apart, so with a password the account is made again
    if [ -n "${PANEL_PASSWORD:-}" ] && { [ -n "$found" ] || id "$USER_NAME" >/dev/null 2>&1; }; then
        name="${found%%$'\t'*}"
        echo "deleting ${name:-$USER_NAME}, the suite starts from an empty account"
        opencli user-delete "${name:-$USER_NAME}" -y </dev/null
        found=""
    fi
    user_row="${found#*$'\t'}"
    [ -z "$found" ] && user_row=""

    if [ -n "$user_row" ]; then
        plan="${user_row#*$'\t'}"
        if [ "${user_row%%$'\t'*}" = "1" ]; then
            echo "unsuspending $USER_NAME"
            opencli user-unsuspend "$USER_NAME"
        fi
        if [ "$plan" != "$PLAN" ]; then
            echo "moving $USER_NAME from '$plan' to '$PLAN'"
            opencli user-change_plan "$USER_NAME" "$PLAN"
        fi
    elif [ -n "${PANEL_PASSWORD:-}" ]; then
        echo "creating $USER_NAME on '$PLAN'"
        opencli user-add "$USER_NAME" "$PANEL_PASSWORD" "$EMAIL" "$PLAN" </dev/null
    else
        echo "$USER_NAME doesn't exist and no password was given, the suite's setup has to create it"
    fi
}

reset_account "$USER_NAME" "${PANEL_EMAIL:-$USER_NAME@example.com}"
# the serial specs (tests/serial/) change things account-wide, on their own account they run next to the parallel ones
if [ -n "${PANEL_PASSWORD:-}" ]; then
    reset_account "$SERIAL_NAME" "$SERIAL_NAME@example.com"
fi

# the mail server sets the suspended lists up right when it starts with them there, the first suspend on a running one
# is the case that broke, so start it without the lists unless some account is really suspended
MAILDIR=/usr/local/mail/openmail
SEND_LIST=$MAILDIR/docker-data/dms/config/postfix-send-access.cf
if [ -e "$SEND_LIST" ] && ! grep -q REJECT "$SEND_LIST"; then
    echo "recreating the mailserver without a list of suspended senders"
    rm -f "$SEND_LIST"
    # --force-recreate only restarted it, and a restarted mail server keeps its postfix config
    (
        cd "$MAILDIR" || exit 0
        rc=$(podman ps --format '{{.Names}}' | grep -qx openadmin_roundcube && echo 1)
        podman-compose down roundcube mailserver >/dev/null 2>&1
        podman-compose up -d mailserver >/dev/null 2>&1
        if [ -n "$rc" ]; then podman-compose up -d roundcube >/dev/null 2>&1; fi
    )
    for _ in $(seq 1 60); do
        timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/587; head -c 4 <&3' 2>/dev/null | grep -q 220 && break
        sleep 5
    done
fi

# the suite's domains (SUITE_DOMAINS, SERIAL_DOMAIN from the workflow) are added here instead of one by one in the
# Playwright setup, while the runner installs Playwright; the setup only adds what's still missing
add_domains() {
    local owner="$1"; shift
    local d
    id "$owner" >/dev/null 2>&1 || return 0
    for d in "$@"; do
        [ -f "/etc/openpanel/caddy/domains/$d.conf" ] && continue
        echo "adding $d to $owner"
        opencli domains-add "$d" "$owner" </dev/null >/dev/null 2>&1 || echo "adding $d to $owner failed"
    done
}
if [ -n "${SUITE_DOMAINS:-}" ]; then
    # shellcheck disable=SC2086
    add_domains "$USER_NAME" $SUITE_DOMAINS
    [ -n "${SERIAL_DOMAIN:-}" ] && add_domains "$SERIAL_NAME" "$SERIAL_DOMAIN"
    # php-fpm and the webserver of a new account come up in the background, wait until the first domain answers
    for d in ${SUITE_DOMAINS%% *} ${SERIAL_DOMAIN:-}; do
        for _ in $(seq 1 60); do
            code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$d:443:127.0.0.1" "https://$d/")
            [ "$code" != 000 ] && [ "$code" -lt 500 ] && break
            sleep 3
        done
        echo "$d answers $code"
    done
fi

# the admin suite stops the FTP server and switches IMAP off and back on, a run killed in between
# (job timeout, cancel, daily reset) leaves them off and the ftp, api and webmail specs fail.
# stopping FTP can remove the container too (#1479: openadmin_ftp was gone), so start it when it's missing as well
if [ "$(podman inspect -f '{{.State.Running}}' openadmin_ftp 2>/dev/null)" != "true" ]; then
    echo "starting openadmin_ftp"
    (cd /root && podman-compose up -d openadmin_ftp >/dev/null 2>&1)
fi

# the user panel only checks that the shared phpmyadmin container runs and otherwise shows
# "phpMyAdmin is currently unavailable" (#1485), so bring it up the same way
if [ "$(podman inspect -f '{{.State.Running}}' phpmyadmin 2>/dev/null)" != "true" ]; then
    echo "starting phpmyadmin"
    podman start phpmyadmin >/dev/null 2>&1 || (cd /root && podman-compose up -d phpmyadmin >/dev/null 2>&1)
fi

MAILENV=/usr/local/mail/openmail/mailserver.env
if [ -f "$MAILENV" ] && grep -q '^ENABLE_IMAP=0$' "$MAILENV"; then
    echo "turning IMAP back on (webmail needs it) and recreating the mailserver"
    sed -i 's/^ENABLE_IMAP=0$/ENABLE_IMAP=1/' "$MAILENV"
    (
        cd /usr/local/mail/openmail/ || exit 0
        rc=$(podman ps --format '{{.Names}}' | grep -qx openadmin_roundcube && echo 1)
        podman-compose down roundcube mailserver >/dev/null 2>&1
        podman-compose up -d mailserver >/dev/null 2>&1
        if [ -n "$rc" ]; then podman-compose up -d roundcube >/dev/null 2>&1; fi
    )
    for _ in $(seq 1 60); do
        timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/143; head -c 4 <&3' 2>/dev/null | grep -q OK && break
        sleep 5
    done
fi

# general_settings moves the user panel to 2084 and a custom proxy path, a run that dies before putting them back leaves the whole suite on ERR_CONNECTION_REFUSED
if [ "$(opencli proxy 2>/dev/null)" != "openpanel" ]; then
    echo "putting the /openpanel proxy path back"
    opencli proxy default --no-restart >/dev/null
fi
if [ "$(opencli port 2>/dev/null)" != "2083" ]; then
    echo "moving the user panel back to 2083"
    opencli port default --no-restart >/dev/null
    restart=2
fi

# the admin suite edits the list of PHP options users can change, a run that dies in between leaves one option and
# PHP > Options has nothing else to edit. It's read on every request, no restart
OPTIONS=/etc/openpanel/php/options.txt
if ! grep -qx max_execution_time "$OPTIONS" 2>/dev/null; then
    echo "putting the default PHP options list back"
    cat > "$OPTIONS" <<'OPTS'
allow_url_fopen
date.timezone
disable_functions
display_errors
error_reporting
file_uploads
log_errors
max_execution_time
max_input_time
max_input_vars
memory_limit
open_basedir
output_buffering
post_max_size
short_open_tag
upload_max_filesize
zlib.output_compression
OPTS
fi

if [ "$restart" != 0 ]; then
    echo "restarting openpanel"
    # a port change only applies on recreate, podman restart keeps the old mapping
    if [ "$restart" = 2 ]; then
        (cd /root && podman-compose up -d --force-recreate openpanel >/dev/null 2>&1)
    else
        # while images are pulled to the shared store a restart can fail and leave it stopped
        podman restart openpanel >/dev/null || { sleep 2; podman start openpanel >/dev/null; }
    fi
    for _ in $(seq 1 60); do
        curl -sk -o /dev/null --max-time 3 https://127.0.0.1:2083/login && break
        sleep 2
    done
fi

# SSH DESTINATION FOR THE BACKUP RESTORE TESTS: a new random user and folder on this server on every run,
# the BACKUP_SSH_* lines printed at the end go into the suite's .env
# the backup restore spec is serial, so its key goes into the serial account
BK_ACCOUNT="$USER_NAME"
id "$SERIAL_NAME" >/dev/null 2>&1 && BK_ACCOUNT="$SERIAL_NAME"
BASE_URL=$(opencli user-login "$USER_NAME" 2>/dev/null | sed -E 's#(https?://[^/]+).*#\1#')
# the panel's hostname is used: the account's containers reach the server through container_hosts, the panel through dns
BK_HOST=$(echo "$BASE_URL" | sed -E 's#https?://([^/:]+).*#\1#')
BK_PORT=$(sshd -T 2>/dev/null | awk '$1=="port"{print $2; exit}'); BK_PORT=${BK_PORT:-22}
# the users, folders with their archives and keys from earlier runs go first
for old in $(grep -oE '^opbk[a-z0-9]{8}:' /etc/passwd | tr -d :); do
  pkill -u "$old" 2>/dev/null; userdel -r "$old" 2>/dev/null && echo "BACKUP SSH: removed $old from an earlier run"
done
rm -f /home/$BK_ACCOUNT/docker-data/volumes/${BK_ACCOUNT}_html_data/_data/.backup_*_id_ed25519
BK_USER="opbk$(tr -dc a-z0-9 </dev/urandom | head -c 8)"
BK_HOME="/var/lib/$BK_USER"
BK_PATH="$BK_HOME/backups_$(tr -dc a-z0-9 </dev/urandom | head -c 8)"
# the panel only reads the key from the top of the account's web root, outside every domain's docroot so it's never served
BK_KEY_NAME=".backup_$(tr -dc a-z0-9 </dev/urandom | head -c 8)_id_ed25519"
HTML_DATA="/home/$BK_ACCOUNT/docker-data/volumes/${BK_ACCOUNT}_html_data/_data"
BK_OK=1
if [[ "$BK_HOST" =~ ^[0-9.]+$ ]]; then
  echo "BACKUP SSH: the panel is reached by an ip, the backup tests need a hostname, skipped"; BK_OK=0
elif ! [ -d "$HTML_DATA" ]; then
  echo "BACKUP SSH: $HTML_DATA is missing, skipped"; BK_OK=0
fi
if [ "$BK_OK" = 1 ]; then
  useradd --system --create-home --home-dir "$BK_HOME" --shell /bin/sh "$BK_USER"
  install -d -m 700 -o "$BK_USER" -g "$BK_USER" "$BK_HOME/.ssh"
  install -d -m 755 -o "$BK_USER" -g "$BK_USER" "$BK_PATH"
  ssh-keygen -q -t ed25519 -N '' -C "$BK_USER" -f "$HTML_DATA/$BK_KEY_NAME"
  install -m 600 -o "$BK_USER" -g "$BK_USER" "$HTML_DATA/$BK_KEY_NAME.pub" "$BK_HOME/.ssh/authorized_keys"
  rm -f "$HTML_DATA/$BK_KEY_NAME.pub"
  chown --reference="$HTML_DATA" "$HTML_DATA/$BK_KEY_NAME"
  chmod 600 "$HTML_DATA/$BK_KEY_NAME"
  if sshd -T 2>/dev/null | grep -qiE '^(allowusers|allowgroups) '; then
    echo "BACKUP SSH: sshd has AllowUsers/AllowGroups, add $BK_USER there or the backup tests fail"
  fi
  # the hostname has to be in the hosts file of the account's containers, else they'd look it up in dns and get the public ip, which pasta keeps inside the container
  grep -qw "$BK_HOST" /etc/openpanel/docker/container_hosts 2>/dev/null || opencli docker-hosts --apply "$BK_ACCOUNT" </dev/null >/dev/null 2>&1
  # the same way the backup container will connect: the key from here and from inside a container of the account
  if ! ssh -q -i "$HTML_DATA/$BK_KEY_NAME" -p "$BK_PORT" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$BK_USER@$BK_HOST" true </dev/null; then
    echo "BACKUP SSH: $BK_USER@$BK_HOST:$BK_PORT refused the key"; BK_OK=0
  fi
  # inside the containers the name is what container_hosts says, try that address from the netns of a running container of the account
  BK_ADDR=$(awk -v h="$BK_HOST" '{for(i=2;i<=NF;i++) if($i==h){print $1; exit}}' /etc/openpanel/docker/container_hosts 2>/dev/null)
  BK_UID=$(id -u "$BK_ACCOUNT")
  BK_PID=$(CONTAINER_HOST="unix:///run/user/$BK_UID/podman/podman.sock" podman --remote ps --format '{{.Pid}}' 2>/dev/null | awk '$1>0{print; exit}')
  if [ -z "$BK_ADDR" ]; then
    echo "BACKUP SSH: $BK_HOST is not in /etc/openpanel/docker/container_hosts, the backup container would get the public ip from dns"; BK_OK=0
  elif [ -z "$BK_PID" ]; then
    echo "BACKUP SSH: no running container of $BK_ACCOUNT to test from, $BK_HOST -> $BK_ADDR:$BK_PORT not checked"
  elif ! nsenter --net="/proc/$BK_PID/ns/net" timeout 5 bash -c "</dev/tcp/$BK_ADDR/$BK_PORT" </dev/null 2>/dev/null; then
    echo "BACKUP SSH: $BK_ADDR:$BK_PORT ($BK_HOST) can't be reached from the account's containers"; BK_OK=0
  fi
fi
if [ "$BK_OK" = 1 ]; then
  echo "BACKUP_SSH_HOST=$BK_HOST"
  echo "BACKUP_SSH_PORT=$BK_PORT"
  echo "BACKUP_SSH_USER=$BK_USER"
  echo "BACKUP_SSH_PATH=$BK_PATH"
  echo "BACKUP_SSH_KEY=/var/www/html/$BK_KEY_NAME"
fi

# BACKUPS V2 FOR THE RESTORE TESTS: users can't start a backup, so the server makes them on its own for the serial account.
# A server that already sends its backups somewhere else is left alone, and the serial account has to be a second one,
# the first stays without backups for the spec that checks what it sees then
BK2_FOLDER=/var/openpanel-e2e-backups
BK2_LIMITED=pwlimited1
setup_backups_v2() {
    local conf type token features=/etc/openpanel/openpanel/features ok
    conf=$(opencli backups-config get --json 2>/dev/null </dev/null) || return 0
    type=$(echo "$conf" | python3 -c "
import sys, json
d = json.load(sys.stdin).get('destination') or {}
print('ok' if not d.get('type') or (d.get('values') or {}).get('LOCAL_PATH') == '$BK2_FOLDER' else 'other')" 2>/dev/null)
    if [ "$type" != ok ]; then echo "BACKUPS V2: the server has its own destination, skipped"; return 0; fi
    if [ "$SERIAL_NAME" = "$USER_NAME" ] || ! id "$SERIAL_NAME" >/dev/null 2>&1; then echo "BACKUPS V2: there is no second account, skipped"; return 0; fi
    mkdir -p "$BK2_FOLDER"
    # every minute is due on every run of the cron, that's each 10 minutes
    echo "$conf" | python3 -c "
import sys, json
c = json.load(sys.stdin)
c.update(enabled=True, schedule='* * * * *', skip_if_unchanged=True, destination={'type': 'local', 'values': {'LOCAL_PATH': '$BK2_FOLDER'}},
         include=dict.fromkeys(['files', 'databases', 'emails', 'dns', 'vhosts', 'crons'], True))
c.pop('needs', None)
print(json.dumps(c))" | opencli backups-config set --json || { echo "BACKUPS V2: the settings were not saved, skipped"; return 0; }
    # due backups of the accounts are started by this cron, the update adds it
    grep -qs 'backups-run --due' /etc/cron.d/openpanel || echo "BACKUPS V2: /etc/cron.d/openpanel has no backups-run --due, the restore tests will wait in vain"
    opencli backups-enable --account="$SERIAL_NAME" </dev/null
    opencli backups-run --account="$SERIAL_NAME" --quiet </dev/null || echo "BACKUPS V2: the first backup of $SERIAL_NAME failed"

    [ -n "${PANEL_PASSWORD:-}" ] || return 0
    # a database is backed up first, then the plan that doesn't have them anymore
    grep -vE '^(mysql|postgresql|mongodb|remote_mysql|phpmyadmin|email)' "$FEATURES" > "$features/pwfs1.txt"
    opencli plan-create name="pwlimited1" description="e2e" emails=1 ftp=1 domains=1 websites=1 disk=5 inodes=0 databases=1 cpu=1 ram=1 \
        bandwidth=100 feature_set=pwfs1 max_email_quota=1G max_hourly_email=10 </dev/null >/dev/null 2>&1
    reset_account "$BK2_LIMITED" "$BK2_LIMITED@example.com"
    token=$(LIMITED="$BK2_LIMITED" python3 -c "
import json, os
print(json.dumps({'username': os.environ['LIMITED'], 'password': os.environ['PANEL_PASSWORD']}))" | curl -sk --max-time 60 -H 'Content-Type: application/json' -d @- "$BASE_URL/api/login" | python3 -c "
import sys, json
print(json.load(sys.stdin).get('token', ''))" 2>/dev/null)
    ok=$(printf 'Authorization: Bearer %s' "$token" | curl -sk -o /dev/null -w '%{http_code}' --max-time 300 -H @- -H 'Content-Type: application/json' -d '{"name": "pwbkhidden"}' "$BASE_URL/api/mysql/databases")
    case "$ok" in 20*) ;; *) echo "BACKUPS V2: the database of $BK2_LIMITED was not made ($ok), skipped"; return 0 ;; esac
    opencli backups-enable --account="$BK2_LIMITED" </dev/null
    opencli backups-run --account="$BK2_LIMITED" --quiet </dev/null || { echo "BACKUPS V2: the backup of $BK2_LIMITED failed"; return 0; }
    opencli backups-list --account="$BK2_LIMITED" --json </dev/null | grep -q pwbkhidden || { echo "BACKUPS V2: the backup of $BK2_LIMITED has no database, skipped"; return 0; }
    opencli user-change_plan "$BK2_LIMITED" pwlimited1 </dev/null
    # one backup is enough for it
    opencli backups-pause --account="$BK2_LIMITED" </dev/null
    echo "BACKUPS_V2_LIMITED_USERNAME=$BK2_LIMITED"
}
setup_backups_v2

# the suite sizes its workers by the cores of the server the panel runs on, not the machine running Playwright
echo "E2E_CPUS=$(nproc)"
# the account the serial specs log in to, with PANEL_PASSWORD
id "$SERIAL_NAME" >/dev/null 2>&1 && echo "SERIAL_USERNAME=$SERIAL_NAME"

# the port change above restarts the panel database, logins hung 31 s right after it: wait until it answers three times in a row
ok=0
for _ in $(seq 1 60); do
    if mariadb --defaults-extra-file=/etc/my.cnf --connect-timeout=3 -D panel -N -B -e 'SELECT 1' >/dev/null 2>&1; then ok=$((ok + 1)); else ok=0; fi
    [ "$ok" -ge 3 ] && break
    sleep 2
done
[ "$ok" -ge 3 ] || echo "the panel database doesn't answer, logins will fail"

# a new server has no zones dir until its first domain, after the file agent started. This box always has one, so the
# suite missed that the agent then never sees a zone: start the agent without the dir and put it back after.
# At the end, an idle agent quits after 10 minutes and the next one would find the dir
AGENT_SOCK=/run/openpanel/fs/.system.sock
if [ -S "$AGENT_SOCK" ] && [ -d "$ZONES" ] && [ ! -e "$ZONES.e2e" ]; then
    echo "starting the system file agent without $ZONES"
    trap '[ -d "$ZONES.e2e" ] && [ ! -e "$ZONES" ] && mv "$ZONES.e2e" "$ZONES"' EXIT
    systemctl stop openpanel-fsagent-system.service
    mv "$ZONES" "$ZONES.e2e"
    opencli fs-agent --ping "$AGENT_SOCK" </dev/null >/dev/null || echo "the system file agent doesn't answer"
    mv "$ZONES.e2e" "$ZONES"
    trap - EXIT
fi

echo "baseline ready"
