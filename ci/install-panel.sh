#!/bin/bash
################################################################################
# Turns a clean GitHub runner (or another throwaway Ubuntu server) into an OpenPanel server for the user panel suite:
#  1. removes what the runner image has preinstalled and OpenPanel doesn't allow (Docker, web servers)
#  2. installs the released version with PODMAN_INSTALL.sh
#  3. puts opencli, openadmin and the panel built from the tested branch over it and runs UPDATES/<newer version>/UPDATE.sh
#  4. sets it up for the suite: *.tests.openpanel.org answers from this machine, with certificates from Caddy's own CA
#
# Never run it on a server that's in use. It changes nothing outside this machine: no public DNS, no other server.
#
#   BUILD=<dir with opencli, openadmin, openpanel> SRC=<checkout of OpenPanel> bash ci/install-panel.sh
#   LICENSE_KEY=<key>   optional, without it email, FTP and other Enterprise features can't be tested
################################################################################
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || [ "${THROWAWAY_SERVER:-}" = yes ] || { echo "only for a GitHub runner, or set THROWAWAY_SERVER=yes"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

HOST=panel.tests.openpanel.org
ADMIN=e2eadmin
ADMIN_PASSWORD=$(tr -dc A-Za-z0-9 </dev/urandom | head -c 20)
# answers for the suite's domains, not the server's own address: the containers have that one themselves
LOCAL_IP=192.168.254.53
export HOME=/root COLUMNS=100 DEBIAN_FRONTEND=noninteractive
step() { [ -n "${open:-}" ] && echo "::endgroup::"; open=1; echo "::group::$(date +%T) $*"; }
die() { echo "::endgroup::"; echo "::error title=Panel install::$*"; exit 1; }

step "Remove Docker and web servers"
systemctl disable --now docker docker.socket containerd nginx apache2 mysql postgresql 2>/dev/null
apt-get -qq purge -y 'docker*' 'moby*' containerd 'nginx*' 'apache2*'  >/dev/null 2>&1
rm -rf /usr/lib/nginx /var/lib/docker
# the image sets these for every login, accounts got the runner user's folders and their Podman didn't start; its home template has gigabytes of tools
sed -i '/^XDG_/d' /etc/environment
unset "${!XDG_@}"
find /etc/skel -mindepth 1 -maxdepth 1 ! -name .bashrc ! -name .profile ! -name .bash_logout -exec rm -rf {} +
df -h / ; free -g | head -2; nproc

step "Install OpenPanel"
cd /root || exit 1
bash "$SRC/PODMAN_INSTALL.sh" --domain="$HOST" --selfsigned --skip-firewall --username="$ADMIN" --password="$ADMIN_PASSWORD" </dev/null
[ -x /usr/local/bin/opencli ] && opencli admin list | grep -q "$ADMIN" || { tail -50 /root/openpanel_install.log; die "the installer didn't finish"; }
grep TIMING /root/openpanel_install.log

step "Put this branch over it"
version=$(grep -oP '^VERSION="?\K[^"]+' /root/.env)
image=docker.io/openpanel/openpanel:$version
install -m 755 "$BUILD/opencli" /usr/local/opencli/opencli.new && mv -f /usr/local/opencli/opencli.new /usr/local/opencli/opencli
install -m 755 "$BUILD/openadmin" /usr/local/admin/openadmin-amd64.new && mv -f /usr/local/admin/openadmin-amd64.new /usr/local/admin/openadmin-amd64
mkdir -p "$SRC/openpanel/encoded-amd64" && install -m 755 "$BUILD/openpanel" "$SRC/openpanel/encoded-amd64/openpanel"
podman build -q --build-arg TARGETARCH=amd64 -t "$image" "$SRC/openpanel" || die "the panel image couldn't be built"
systemctl restart openpanel-broker admin
for dir in $(ls "$SRC/UPDATES" | sort -V); do
    [ "$(printf '%s\n%s\n' "$version" "$dir" | sort -V | tail -1)" != "$version" ] || continue
    echo "running UPDATES/$dir/UPDATE.sh"
    bash "$SRC/UPDATES/$dir/UPDATE.sh" </dev/null || echo "::warning::UPDATES/$dir/UPDATE.sh ended with $?"
done

step "Local DNS and certificates"
ip link add e2e type dummy && ip addr add "$LOCAL_IP/32" dev e2e && ip link set e2e up
apt-get -qq install -y dnsmasq-base >/dev/null 2>&1 || die "dnsmasq couldn't be installed"
upstream=$(awk '/^nameserver/ && $2 !~ /^127\./ {print $2; exit}' /etc/resolv.conf)
dnsmasq --no-resolv --no-hosts --bind-interfaces --except-interface=lo --listen-address="$LOCAL_IP" --server="${upstream:-8.8.8.8}" --server=1.1.1.1 --address="/tests.openpanel.org/$LOCAL_IP"
rm -f /etc/resolv.conf; echo "nameserver $LOCAL_IP" > /etc/resolv.conf
[ "$(getent hosts any.tests.openpanel.org | awk '{print $1}')" = "$LOCAL_IP" ] && getent hosts github.com >/dev/null || die "the local DNS doesn't answer"
sed -i '0,/^{/s//{\n    local_certs\n    skip_install_trust/' /etc/openpanel/caddy/Caddyfile
# the file is mounted into the container by itself, a reload would still read the old one
podman restart -t 2 caddy >/dev/null 2>&1

step "Settings and services for the suite"
[ -n "${LICENSE_KEY:-}" ] && { opencli license "$LICENSE_KEY" 2>&1 | sed "s/$LICENSE_KEY/***/g"; } || echo "::warning title=No license::OPENPANEL_LICENSE_KEY isn't set, tests of Enterprise features fail"
opencli config update login_ratelimit 100
opencli config update password_reset yes
opencli config update api on
opencli config update ns1 ns1.openpanel.org
opencli config update ns2 ns2.openpanel.org
opencli domains-ratelimit default 0 0
opencli plan-edit id=2 name="Developer plus" description="A professional plan" emails=500 max_email_quota=2G ftp=100 domains=40 websites=40 disk=50 inodes=1000000 databases=40 cpu=4 ram=6 bandwidth=500 max_hourly_email=6000
[ -n "${LICENSE_KEY:-}" ] && timeout 900 opencli email-server install </dev/null | tail -5
cd /root && podman-compose up -d openpanel caddy bind9 openadmin_ftp phpmyadmin clamav 2>&1 | tail -5
# the baseline sets the shipped settings only on a server it's told is for tests
mkdir -p /root/.e2e-box.lock

step "Check the panel"
for _ in $(seq 1 60); do curl -ksf -o /dev/null --max-time 3 "https://$HOST:2083/login" && break; sleep 3; done
podman ps -a --format '{{.Names}} {{.Status}}'
curl -ks -o /dev/null -w 'panel %{http_code}\n' "https://$HOST:2083/login"
curl -ks -o /dev/null -w 'admin %{http_code}\n' "https://$HOST:2087/login"
curl -ksf -o /dev/null "https://$HOST:2083/login" || { podman logs --tail 40 openpanel; die "the panel doesn't answer on $HOST:2083"; }

# the suite needs both, better to stop here than after half an hour
step "Check an account and a panel restart"
opencli user-add pwci1 "Pw$(openssl rand -hex 8)" pwci1@example.com "Developer plus" </dev/null &
add=$!; uid=
for _ in $(seq 1 40); do
    uid=$(id -u pwci1 2>/dev/null)
    [ -n "$uid" ] && [ -S "/run/user/$uid/podman/podman.sock" ] && break; sleep 1
done
sleep 5
if ! timeout 20 podman --url "unix:///run/user/$uid/podman/podman.sock" info >/dev/null 2>&1; then
    systemctl status "user@$uid" --no-pager -l | head -40
    journalctl "_UID=$uid" --no-pager -n 60
    journalctl -k --no-pager -n 40 | grep -iE 'apparmor|denied|podman|crun' | tail -20
    grep pwci1 /etc/subuid /etc/subgid /etc/passwd; ls -la "/run/user/$uid/podman" "/home/pwci1"
    sysctl kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_userns_clone 2>/dev/null
    timeout 30 runuser -u pwci1 -- env HOME=/home/pwci1 XDG_RUNTIME_DIR="/run/user/$uid" podman info 2>&1 | tail -15
fi
wait $add; opencli user-list
opencli domains-add ci1.tests.openpanel.org pwci1 </dev/null
code=000
for _ in $(seq 1 25); do
    code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 4 https://ci1.tests.openpanel.org/); [ "$code" != 000 ] && [ "$code" -lt 500 ] && break; sleep 2
done
echo "a site of the account answers $code"
if [ "$code" = 000 ] || [ "$code" -ge 500 ]; then
    export CONTAINER_HOST="unix:///run/user/$(id -u pwci1)/podman/podman.sock"
    podman --remote ps -a; podman --remote images | head -20
    cat /tmp/autostart_pwci1.log 2>/dev/null | tail -30
    services=$(cd /home/pwci1 && podman-compose config 2>/dev/null | grep -E '^  (apache|php-fpm-8.5):' | tr -d ' :' | tr '\n' ' ')
    echo "services: $services"
    # shellcheck disable=SC2086
    (cd /home/pwci1 && timeout 200 podman-compose up -d apache php-fpm-8.5 2>&1 | tail -40)
    podman --remote ps -a; for c in $(podman --remote ps -aq); do podman --remote logs --tail 15 "$c"; done
    unset CONTAINER_HOST
    curl -skv --max-time 20 https://ci1.tests.openpanel.org/ 2>&1 | tail -15
    podman logs --tail 15 caddy; ss -ltnp | head -40
    journalctl "_UID=$(id -u pwci1)" --no-pager -n 40
    site_down=1
fi
# the installer pulls images into the shared store in the background, until it's done a stopped root container may not start again
for _ in $(seq 1 180); do pgrep -f 'podman --root /var/lib/containers/shared-storage pull' >/dev/null || { sleep 3; pgrep -f 'podman --root /var/lib/containers/shared-storage pull' >/dev/null || break; }; sleep 3; done
grep -c 'prefetch OK' /root/openpanel_install.log; grep 'prefetch FAIL' /root/openpanel_install.log
for i in 1 2 3; do podman restart openpanel >/dev/null && echo "restart $i ok" || { echo "restart $i failed"; sleep 2; podman start openpanel; }; sleep 5; done
podman restart openpanel || { podman inspect openpanel --format '{{.Image}} {{.State.Status}} {{.GraphDriver}}' ; podman images | head; mount | grep -c overlay; podman start openpanel; }
id pwci1 >/dev/null 2>&1 && opencli user-delete pwci1 -y </dev/null | tail -2 || die "an account can't be made here"
[ -z "${site_down:-}" ] || die "a site of a new account doesn't answer"
for _ in $(seq 1 20); do curl -ksf -o /dev/null --max-time 3 "https://$HOST:2083/login" && break; sleep 3; done
curl -ksf -o /dev/null "https://$HOST:2083/login" || die "the panel doesn't come back after a restart"
echo "::endgroup::"
