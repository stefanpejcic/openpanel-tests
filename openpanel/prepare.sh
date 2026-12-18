#!/bin/bash

# defaults
LICENSE_KEY="enterprise-2a5da40ecd2f60" # ip restricted!
PANEL_USERNAME="testinguser"
PANEL_PASSWORD="testingpassword"
PANEL_EMAIL="test@test.com"

# AUTOSTART SERVICES ON USER-ADD
FILE=/etc/openpanel/docker/compose/1.0/autostart.services
ENV=/etc/openpanel/docker/compose/1.0/.env
PHPV=$(grep -E '^DEFAULT_PHP_VERSION=' "$ENV" | cut -d= -f2- | tr -d '\r"'"'")
PHP_SVC="php-fpm-${PHPV}"

sed -i '/^varnish$/d' "$FILE"
grep -qxF "$PHP_SVC"  "$FILE" || echo "$PHP_SVC"  >> "$FILE"
grep -qxF 'cron'      "$FILE" || echo 'cron'      >> "$FILE"
grep -qxF 'memcached' "$FILE" || echo 'memcached' >> "$FILE"

echo "Services that will auto-start for user:"
cat "$FILE"
echo

# INCREASE LIMITS SO TESTS DONT GET BLOCKED
opencli config update login_ratelimit 100
opencli plan-edit id=2 name="Developer plus" description="A professional plan" emails=500 max_email_quota=2G ftp=100 domains=40 websites=40 disk=50 inodes=1000000 databases=40 cpu=4 ram=6 bandwidth=500 max_hourly_email=6000
# ENABLE ALL FEATURES
for f in basic.txt default.txt; do
  # DOCKER:
  # wget -qO- https://raw.githubusercontent.com/stefanpejcic/openpanel-configuration/refs/heads/main/openadmin/config/features.json | jq -r '.[].name' > "/etc/openpanel/openpanel/features/$f"
  #
  # PODMAN:
  wget -qO- https://raw.githubusercontent.com/stefanpejcic/openpanel-configuration/refs/heads/main/openadmin/config/features.json | jq -r '.[].name' > "/etc/openpanel/openpanel/features/$f"
done

# ENABLE ALL MODULES
sed -i "s/^enabled_modules=.*/enabled_modules=$(paste -sd, /etc/openpanel/openpanel/features/default.txt)/" /etc/openpanel/openpanel/conf/openpanel.config

# ALLOW PASSWORD RESET
opencli config update password_reset yes

# ENABLE API ACCESS (openadmin zzz-api_endpoints and settings_api tests need a token)
grep -qE '^api=on$' /etc/openpanel/openpanel/conf/openpanel.config || opencli config update api on


# ENABLE USER PANEL
if podman container exists openpanel; then
  podman start openpanel >/dev/null 2>&1 || cd /root && podman-compose up -d --force-recreate openpanel
else
  cd /root && podman-compose up -d openpanel
fi

# ENABLE PHPMYADMIN
if podman container exists phpmyadmin; then
  podman start phpmyadmin >/dev/null 2>&1 || cd /root && podman-compose up -d --force-recreate phpmyadmin
else
  cd /root && podman-compose up -d phpmyadmin
fi

# ADD LICENSE KEY
opencli license $LICENSE_KEY

# ENABLE EMAILS
opencli email-server install

# INSTALL ALL LOCALES
opencli locale $(curl -s "https://api.github.com/repos/stefanpejcic/openpanel-translations/contents" | jq -r '.[] | select(.type=="dir") | .name' | tr '\n' ' ')

# DNS
opencli config update ns1 ns1.openpanel.org
opencli config update ns2 ns2.openpanel.org

if podman container exists openpanel_dns; then
  podman start openpanel_dns >/dev/null 2>&1 || cd /root && podman-compose up -d --force-recreate bind9
else
  cd /root && podman-compose up -d bind9
fi

# ENABLE FTP
if podman container exists openadmin_ftp; then
  podman start openadmin_ftp >/dev/null 2>&1 || cd /root && podman-compose up -d --force-recreate openadmin_ftp
else
  cd /root && podman-compose up -d openadmin_ftp
fi

# ENABLE MALWARE SCANNER
if podman container exists clamav; then
  podman start clamav >/dev/null 2>&1 || cd /root && podman-compose up -d --force-recreate clamav
else
  cd /root && podman-compose up -d clamav
fi

csf -r

# RESTART USER-PANEL TO APPLY ALL CHANGES!
podman restart openpanel

# CREATE USER FOR TESTS
opencli user-add "$PANEL_USERNAME" "$PANEL_PASSWORD" "$PANEL_EMAIL" 'Developer plus'

# UPDATE ALL CONTAINER IMAGES BEFORE TESTS
opencli docker-update -y

BASE_URL=$(opencli user-login testinguser | sed -E 's#(https?://[^/]+).*#\1#')

# SSH DESTINATION FOR THE BACKUP RESTORE TESTS: a new random user and folder on this server on every run
# the panel's hostname is used: the account's containers reach the server through container_hosts, the panel through dns
BK_HOST=$(echo "$BASE_URL" | sed -E 's#https?://([^/:]+).*#\1#')
BK_PORT=$(sshd -T 2>/dev/null | awk '$1=="port"{print $2; exit}'); BK_PORT=${BK_PORT:-22}
# the users, folders with their archives and keys from earlier runs go first
for old in $(grep -oE '^opbk[a-z0-9]{8}:' /etc/passwd | tr -d :); do
  pkill -u "$old" 2>/dev/null; userdel -r "$old" 2>/dev/null && echo "BACKUP SSH: removed $old from an earlier run"
done
rm -f /home/$PANEL_USERNAME/docker-data/volumes/${PANEL_USERNAME}_html_data/_data/.backup_*_id_ed25519
BK_USER="opbk$(tr -dc a-z0-9 </dev/urandom | head -c 8)"
BK_HOME="/var/lib/$BK_USER"
BK_PATH="$BK_HOME/backups_$(tr -dc a-z0-9 </dev/urandom | head -c 8)"
# the panel only reads the key from the top of the account's web root, outside every domain's docroot so it's never served
BK_KEY_NAME=".backup_$(tr -dc a-z0-9 </dev/urandom | head -c 8)_id_ed25519"
HTML_DATA="/home/$PANEL_USERNAME/docker-data/volumes/${PANEL_USERNAME}_html_data/_data"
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
  grep -qw "$BK_HOST" /etc/openpanel/docker/container_hosts 2>/dev/null || opencli docker-hosts --apply "$PANEL_USERNAME" >/dev/null 2>&1
  # the same way the backup container will connect: the key from here and from inside a container of the account
  if ! ssh -q -i "$HTML_DATA/$BK_KEY_NAME" -p "$BK_PORT" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$BK_USER@$BK_HOST" true </dev/null; then
    echo "BACKUP SSH: $BK_USER@$BK_HOST:$BK_PORT refused the key"; BK_OK=0
  fi
  # inside the containers the name is what container_hosts says, try that address from the netns of a running container of the account
  BK_ADDR=$(awk -v h="$BK_HOST" '{for(i=2;i<=NF;i++) if($i==h){print $1; exit}}' /etc/openpanel/docker/container_hosts 2>/dev/null)
  BK_UID=$(id -u "$PANEL_USERNAME")
  BK_PID=$(CONTAINER_HOST="unix:///run/user/$BK_UID/podman/podman.sock" podman --remote ps --format '{{.Pid}}' 2>/dev/null | awk '$1>0{print; exit}')
  if [ -z "$BK_ADDR" ]; then
    echo "BACKUP SSH: $BK_HOST is not in /etc/openpanel/docker/container_hosts, the backup container would get the public ip from dns"; BK_OK=0
  elif [ -z "$BK_PID" ]; then
    echo "BACKUP SSH: no running container of $PANEL_USERNAME to test from, $BK_HOST -> $BK_ADDR:$BK_PORT not checked"
  elif ! nsenter --net="/proc/$BK_PID/ns/net" timeout 5 bash -c "</dev/tcp/$BK_ADDR/$BK_PORT" </dev/null 2>/dev/null; then
    echo "BACKUP SSH: $BK_ADDR:$BK_PORT ($BK_HOST) can't be reached from the account's containers"; BK_OK=0
  fi
fi

# CHANGE A RECORD ON CLOUDFLARE TO THIS SERVER (its ip restricted!)
IP=$(curl -s -4 https://ip.openpanel.com) && curl -s -o /dev/null -w "" -X PUT "https://api.cloudflare.com/client/v4/zones/576d997a15f8e381f18b8b39363b4023/dns_records/1a13b4f40e8751e8d848b4a49ba460ed" -H "Authorization: Bearer cfat_NmJr954LPMZYkJ9TTTQS2loWh9tIA2z1NvgpjyRPd4aa4c06" -H "Content-Type: application/json" --data "{\"type\":\"A\",\"name\":\"*.tests.openpanel.org\",\"content\":\"$IP\",\"ttl\":120,\"proxied\":true}" >/dev/null 2>&1

# TEST ACC FOR ADMIN TESTS
opencli admin new stefan stefan

# PRINT INFO for /root/playwright-test/openpanel/.env
echo "BASE_URL=$BASE_URL"
echo "PANEL_USERNAME=$PANEL_USERNAME"
echo "PANEL_PASSWORD=$PANEL_PASSWORD"
if [ "$BK_OK" = 1 ]; then
  echo "BACKUP_SSH_HOST=$BK_HOST"
  echo "BACKUP_SSH_PORT=$BK_PORT"
  echo "BACKUP_SSH_USER=$BK_USER"
  echo "BACKUP_SSH_PATH=$BK_PATH"
  echo "BACKUP_SSH_KEY=/var/www/html/$BK_KEY_NAME"
fi
