#!/bin/bash

GITHUB_REPO="stefanpejcic/OpenPanel"

#SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_DIR="${SCRIPT_DIR:-/root/playwright-test}"

# one run at a time: every run reinstalls the same VPS, a second run (cron + manual) wipes the box under the first one
exec 9>"${OS_INSTALL_LOCK:-/var/lock/openpanel-os-install.lock}"
if ! flock -n 9; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] another os_install.sh run is in progress, exiting"
    exit 1
fi

# read shared secrets -- see ../.env.template for the full list
# (GITHUB_TOKEN, SSH_PRIVATE_KEY, VIRTUALIZOR_API, API_KEY, API_HASH,
# VPSID, VPS_IP, TEST_PASS, DOCKER_HUB_TOKEN, DISCORD_WEBHOOK)
SECRETS_FILE="$SCRIPT_DIR/opencli/.env"

if [ -f "$SECRETS_FILE" ]; then
    set -a
    source "$SECRETS_FILE"
    set +a
else
    echo "Warning: $SECRETS_FILE not found"
fi

# read admin logins
ENV_FILE="$SCRIPT_DIR/../openadmin/.env"

if [ -f "$ENV_FILE" ]; then
    set -a
    source "$ENV_FILE"
    set +a
else
    echo "Warning: $ENV_FILE not found"
fi

TEST_ADMIN_USER="${PANEL_USERNAME:-stefan}"
TEST_ADMIN_PASS="${PANEL_PASSWORD:-stefan}"

# a full install takes 10-15 min, past this the install or the box hung
INSTALL_TIMEOUT=2700

declare -A OS_MAP=(
  ["ubuntu-24"]=1108
  ["ubuntu-26"]=1215

  ["debian-12"]=1055
  ["debian-13"]=1188

  ["almalinux-9"]=1200
  ["almalinux-10"]=1176

  ["rocky-10"]=1206

  ["centos-10"]=1179
)

declare -A TEST_RESULTS
declare -A TEST_TIMESTAMPS
declare -A TEST_INSTALL_TIME

#############################################################
# LOGGING SETUP
#############################################################
LOG_DIR="${LOG_DIR:-/root/os-logs}"
RUN_TS="$(date '+%Y%m%d-%H%M%S')"
RUN_DIR="$LOG_DIR/$RUN_TS"
mkdir -p "$RUN_DIR"

MAIN_LOG="$RUN_DIR/main.log"
touch "$MAIN_LOG"

# Also keep a "latest" symlink so you don't have to hunt for the newest run dir
ln -sfn "$RUN_DIR" "$LOG_DIR/latest"

# log <message> -- writes to stdout (so cron mail/journal still gets it if configured)
# AND to the main run log file.
log() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] $1"
  echo "$msg" | tee -a "$MAIN_LOG"
}

# os_log <os> <message> -- per-OS log file, also echoed to main log
os_log() {
  local os="$1"; shift
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
  echo "$msg" >> "$RUN_DIR/${os}.log"
  log "[$os] $*"
}

#############################################################

/usr/sbin/csf -a 185.119.89.4 >>"$MAIN_LOG" 2>&1
/usr/sbin/csf -a "$VPS_IP" >>"$MAIN_LOG" 2>&1

echo "$SSH_PRIVATE_KEY" > "$SSH_PRIVATE_FILE"
chmod 600 "$SSH_PRIVATE_FILE"

send_discord() {
  local resp payload
  payload=$(printf '%s' "$1" | head -c 1900 | jq -Rs '{content: .}')
  resp=$(/usr/bin/curl -s -o /dev/null -w "%{http_code}" -H "Content-Type: application/json" -X POST -d "$payload" "$DISCORD_WEBHOOK")
  log "DISCORD: sent (http $resp)"
}

# format_duration <seconds> -- prints "1h2m3s" / "2m3s" / "3s" depending on magnitude
format_duration() {
  local total_seconds="$1"
  local h=$((total_seconds / 3600))
  local m=$(((total_seconds % 3600) / 60))
  local s=$((total_seconds % 60))
  if [[ $h -gt 0 ]]; then
    printf '%dh%dm%ds' "$h" "$m" "$s"
  elif [[ $m -gt 0 ]]; then
    printf '%dm%ds' "$m" "$s"
  else
    printf '%ds' "$s"
  fi
}

reinstall_os() {
  local os="$1"
  local os_id="${OS_MAP[$os]}"
  if [[ -z "$os_id" ]]; then
    os_log "$os" "ERROR: Unknown OS: $os"
    send_discord "❌ Unknown OS: $os"
    return 1
  fi
  os_log "$os" "Reinstalling VPS with OS: $os (ID: $os_id)"

  local resp
  resp=$(/usr/bin/curl -sk -X POST -d "reinsos=1&newos=$os_id&newpass=$TEST_PASS&conf=$TEST_PASS" -L "$VIRTUALIZOR_API/index.php?act=ostemplate&svs=$VPSID&api=json&apikey=$API_KEY&apipass=$API_HASH")
  local rc=$?
  echo "$resp" >> "$RUN_DIR/${os}.log"

  if [[ $rc -ne 0 ]]; then
    os_log "$os" "ERROR: Failed to trigger reinstall for $os (curl exit $rc)"
    send_discord "❌ [$os] Reinstall failed (curl exit $rc)"
    return 1
  fi
  # Virtualizor answers 200 even when it refuses, e.g. {"Invalid IP access":"<runner ip>"} when the API key doesn't allow this IP
  local api_err
  api_err=$(echo "$resp" | jq -r 'if type == "object" then (.["Invalid IP access"] // empty | "Invalid IP access from \(.)"), (.error // empty | tostring) else empty end' 2>/dev/null | head -1)
  # a silent refusal is still caught by wait_for_ssh_down when the box never goes down
  if [[ -n "$api_err" ]]; then
    os_log "$os" "ERROR: Virtualizor refused the reinstall for $os: $api_err"
    send_discord "❌ [$os] Virtualizor refused the reinstall: $api_err"
    return 1
  fi
  os_log "$os" "Reinstall triggered for $os"
}

wait_for_ssh() {
  local ip="$1"
  local os="$2"
  os_log "$os" "Waiting for SSH on $ip..."
  for i in {1..60}; do
    if /usr/bin/nc -z -w3 "$ip" 22 2>>"$RUN_DIR/${os}.log"; then
      os_log "$os" "SSH is up on $ip (attempt $i)"
      return 0
    fi
    os_log "$os" "SSH not ready yet on $ip, attempt $i/60..."
    sleep 10
  done
  os_log "$os" "ERROR: SSH timeout after 10 minutes on $ip"
  send_discord "❌ [$os] SSH timeout after 10 minutes on $ip"
  return 1
}

# after a reinstall is triggered the box keeps answering on the OLD OS for a bit;
# wait for it to actually go down (reimage started) before waiting for it to come
# back, or we'd start installing on the old OS and get killed mid-reboot
wait_for_ssh_down() {
  local ip="$1"
  local os="$2"
  os_log "$os" "Waiting for $ip to go down (reinstall to start)..."
  for i in {1..60}; do
    if ! /usr/bin/nc -z -w3 "$ip" 22 2>>"$RUN_DIR/${os}.log"; then
      os_log "$os" "$ip is down — reimage in progress"
      return 0
    fi
    sleep 10
  done
  # installing on the old OS would test nothing and report a stale result
  os_log "$os" "ERROR: $ip never went down 10m after reinstall trigger, the reinstall didn't happen"
  send_discord "❌ [$os] $ip never went down after the reinstall trigger"
  return 1
}

update_readme_results() {
  # the table is about the released version
  if [[ "${INSTALL_VERSION:-}" == *-beta ]]; then log "Beta install, README stays as it is"; return 0; fi

  log "Updating README OS table with test results..."

  local api_response
  api_response=$(/usr/bin/curl -s -H "Authorization: token $GITHUB_TOKEN" -H "Accept: application/vnd.github.v3+json" "https://api.github.com/repos/$GITHUB_REPO/contents/README.md")

  local sha
  sha=$(echo "$api_response" | /usr/bin/python3 -c "import sys,json; print(json.load(sys.stdin)['sha'])" 2>>"$MAIN_LOG")

  local current_content
  current_content=$(echo "$api_response" | /usr/bin/python3 -c "
import sys, json, base64
d = json.load(sys.stdin)
print(base64.b64decode(d['content']).decode('utf-8'), end='')
" 2>>"$MAIN_LOG")

  if [[ -z "$sha" ]]; then
    log "ERROR: Could not fetch README from GitHub API. API response: $api_response"
    return 1
  fi

  local results_json="{"
  for os in "${!TEST_RESULTS[@]}"; do
    local install_time_json="null"
    if [[ "${TEST_RESULTS[$os]}" == "pass" && -n "${TEST_INSTALL_TIME[$os]:-}" ]]; then
      install_time_json="\"${TEST_INSTALL_TIME[$os]}\""
    fi
    results_json+="\"$os\": {\"status\": \"${TEST_RESULTS[$os]}\", \"ts\": \"${TEST_TIMESTAMPS[$os]}\", \"install_time\": $install_time_json},"
  done
  results_json="${results_json%,}}"

  local new_content
  new_content=$(/usr/bin/python3 << PYEOF
import re, json, base64, sys

content = """$(echo "$current_content" | sed 's/\\/\\\\/g; s/"""/\\"\\"\\"/g')"""
results = json.loads("""$results_json""")

def update_row(line):
    cells = [c.strip() for c in line.strip().strip('|').split('|')]
    if len(cells) < 5:
        return line

    os_name    = cells[0].strip().lower()
    os_version = cells[1].strip()

    name_map = {
        'ubuntu':     'ubuntu',
        'debian':     'debian',
        'almalinux':  'almalinux',
        'rockylinux': 'rocky',
        'centos':     'centos',
    }
    key_prefix = name_map.get(os_name)
    if not key_prefix:
        return line

    # OS_MAP keys use the major version, the README can show a point release ("AlmaLinux | 9.7" is almalinux-9)
    data = results.get(f"{key_prefix}-{os_version}") or results.get(f"{key_prefix}-{os_version.split('.')[0]}")

    if data is None:
        return line

    badge = '✅ Pass' if data['status'] == 'pass' else '❌ Fail'
    cells[2] = data['ts']
    cells[3] = badge
    if data.get('install_time'):
        cells[4] = data['install_time']
    return '| ' + ' | '.join(cells) + ' |'

def replace_section(m):
    lines = m.group(1).split('\n')
    updated = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith('|') and not stripped.startswith('|---'):
            updated.append(update_row(line))
        else:
            updated.append(line)
    return '<!-- OS_TEST_RESULTS_START -->' + '\n'.join(updated) + '<!-- OS_TEST_RESULTS_END -->'

new = re.sub(
    r'<!-- OS_TEST_RESULTS_START -->(.*?)<!-- OS_TEST_RESULTS_END -->',
    replace_section,
    content,
    flags=re.DOTALL
)
print(new, end='')
PYEOF
)

  if [[ -z "$new_content" ]]; then
    log "ERROR: Python failed to process README content"
    return 1
  fi

  local new_content_b64
  new_content_b64=$(echo "$new_content" | base64 -w 0)

  local commit_message="ci: update OS test results [$(date '+%Y-%m-%d %H:%M UTC')]"

  local put_response
  put_response=$(/usr/bin/curl -s -X PUT \
    -H "Authorization: token $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github.v3+json" \
    "https://api.github.com/repos/$GITHUB_REPO/contents/README.md" \
    -d "{
      \"message\": \"$commit_message\",
      \"content\": \"$new_content_b64\",
      \"sha\": \"$sha\"
    }")
  echo "$put_response" >> "$MAIN_LOG"

  if echo "$put_response" | grep -q '"commit"'; then
    log "README updated successfully on GitHub"
  else
    local err
    err=$(echo "$put_response" | /usr/bin/python3 -c "import sys,json; print(json.load(sys.stdin).get('message','unknown'))" 2>>"$MAIN_LOG")
    log "ERROR: Failed to update README: $err"
    return 1
  fi
}

# install_openpanel <ip> <os> [attempt]
# Runs only the installer over SSH (auto-confirming the reboot prompt, and
# retrying once if the box reboots mid-install and drops the SSH session).
# Admin credentials are set at install time via --username/--password so
# Playwright can log in afterwards (Community edition allows a single admin).
install_openpanel() {
  local ip="$1"
  local os="$2"
  local attempt="${3:-1}"
  local max_attempts=3

  os_log "$os" "Starting OpenPanel installation on $ip (attempt $attempt/$max_attempts)..."

  os_log "$os" "Using admin credentials: user=$TEST_ADMIN_USER pass=$TEST_ADMIN_PASS"

  # its own file written as it runs (uploaded with the logs), a hung or cancelled install still shows how far it got
  local install_file="$RUN_DIR/${os}.install-$attempt.log"
  yes | timeout "$INSTALL_TIMEOUT" /usr/bin/ssh -i "$SSH_PRIVATE_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o LogLevel=ERROR root@"$ip" "bash <(/usr/bin/curl -sSL https://openpanel.org) --skip-firewall --skip-dns-server --skip-requirements --skip-panel-check${INSTALL_VERSION:+ --version=$INSTALL_VERSION} --username=$TEST_ADMIN_USER --password=$TEST_ADMIN_PASS" > "$install_file" 2>&1
  local exit_code=$?
  local install_out
  install_out=$(cat "$install_file" 2>/dev/null)
  {
    echo "----- INSTALL OUTPUT (attempt $attempt): $install_file -----"
    tail -n 30 "$install_file" 2>/dev/null
    echo "----- INSTALL EXIT CODE: $exit_code -----"
  } >> "$RUN_DIR/${os}.log"
  os_log "$os" "Install command exit code: $exit_code"
  # 124 is timeout: the install or the box hung (no ssh banner, no progress), give up on this OS and move on
  if [[ "$exit_code" -eq 124 ]]; then
    os_log "$os" "ERROR: OpenPanel installation on $ip did not finish in $((INSTALL_TIMEOUT / 60)) minutes"
    send_discord "❌ [$os] OpenPanel installation hung, no result after $((INSTALL_TIMEOUT / 60)) minutes"
    return 1
  fi
  # 255 is ssh itself failing, a refused key is not a reboot so retrying won't help
  if [[ "$exit_code" -eq 255 ]] && grep -q "Permission denied" <<<"$install_out"; then
    os_log "$os" "ERROR: SSH key refused by $ip ($(grep -m1 'Permission denied' <<<"$install_out"))"
    send_discord "❌ [$os] SSH key refused, install not started"
    return 1
  fi

  if [[ "$exit_code" -eq 255 ]]; then
    if [[ "$attempt" -ge "$max_attempts" ]]; then
      os_log "$os" "ERROR: SSH lost after reboot but max attempts ($max_attempts) reached"
      send_discord "❌ [$os] Install failed after reboot retry"
      return 1
    fi

    os_log "$os" "SSH connection dropped — likely reboot triggered. Waiting 60s before retrying..."
    send_discord "[$os] Reboot detected during install, waiting for SSH to come back..."
    sleep 60

    wait_for_ssh "$ip" "$os" || return 1

    os_log "$os" "SSH back up — retrying installation (attempt $((attempt + 1))/$max_attempts)..."
    install_openpanel "$ip" "$os" $((attempt + 1))
    return $?
  fi


  if [[ "$exit_code" -ne 0 ]]; then
    os_log "$os" "ERROR: OpenPanel installation failed on $ip (exit $exit_code)"
    send_discord "❌ [$os] OpenPanel installation failed on $ip (exit $exit_code)"
    return 1
  fi

  os_log "$os" "OpenPanel installation finished on $ip"

  /usr/bin/ssh -i "$SSH_PRIVATE_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o LogLevel=ERROR root@"$ip" "touch /etc/openpanel/openadmin/config/quick_start.dismissed" 2>&1

  return 0
}

start_openpanel_container() {
  local ip="$1"
  local os="$2"

  os_log "$os" "Starting openpanel container via podman-compose on $ip..."

  local out
  # podman-compose, which the installer sets up on every OS: Debian 12's podman 4.3 has no `podman compose` subcommand (added in 4.7), so it exited 125 there
  out=$(/usr/bin/ssh -i "$SSH_PRIVATE_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o LogLevel=ERROR root@"$ip" "cd /root && podman-compose up -d openpanel" 2>&1)
  local rc=$?
  {
    echo "----- PODMAN COMPOSE OUTPUT -----"
    echo "$out"
    echo "----- PODMAN COMPOSE EXIT CODE: $rc -----"
  } >> "$RUN_DIR/${os}.log"
  os_log "$os" "podman-compose exit code: $rc"

  if [[ $rc -ne 0 ]]; then
    os_log "$os" "ERROR: podman-compose up -d openpanel failed on $ip"
    send_discord "❌ [$os] podman-compose up -d openpanel failed on $ip"
    return 1
  fi

  os_log "$os" "openpanel container started on $ip"
  return 0
}

# run_openadmin_playwright_tests <ip> <os>
# Waits for OpenAdmin (port 2087) to come up, then runs just the
# 'create user' and 'test autologin' tests from openadmin/tests/aa-users.spec.ts
# against the freshly installed panel.
run_openadmin_playwright_tests() {
  local ip="$1"
  local os="$2"

  local RETRY_INTERVAL=5
  local MAX_WAIT=300
  local elapsed=0
  local status=""
  local ADMIN_URL=""

while true; do
    body=$(/usr/bin/curl -s "http://${ip}:2087/login")
    if echo "$body" | grep -qi "username"; then
      ADMIN_URL="http://${ip}:2087"
      PANEL_URL="http://${ip}:2083"
      os_log "$os" "OpenAdmin login page ready: $ADMIN_URL"
      break
    fi

    body=$(/usr/bin/curl -k -s "https://${ip}:2087/login")
    if echo "$body" | grep -qi "username"; then
      ADMIN_URL="https://${ip}:2087"
      PANEL_URL="https://${ip}:2083"
      os_log "$os" "OpenAdmin login page ready: $ADMIN_URL"
      break
    fi

    os_log "$os" "OpenAdmin not ready yet (elapsed ${elapsed}s)"
    elapsed=$((elapsed + RETRY_INTERVAL))

    if [ "$elapsed" -ge "$MAX_WAIT" ]; then
      os_log "$os" "ERROR: OpenAdmin did not become responsive after ${MAX_WAIT}s"
      send_discord "❌ [$os] OpenAdmin not reachable on port 2087 after ${MAX_WAIT}s"
      return 1
    fi
    sleep "$RETRY_INTERVAL"
done

sleep 90 

  os_log "$os" "Running Playwright tests: aa-users.spec.ts 'create user' + 'test autologin'..."

  local pw_out
  local pw_rc
  pw_out=$(cd "$SCRIPT_DIR" && BASE_URL="$ADMIN_URL" PANEL_USERNAME="$TEST_ADMIN_USER" PANEL_PASSWORD="$TEST_ADMIN_PASS" \
    npx playwright test -c openadmin/playwright.config.ts --project=setup --reporter=line 2>&1 &&
    BASE_URL="$ADMIN_URL" PANEL_USERNAME="$TEST_ADMIN_USER" PANEL_PASSWORD="$TEST_ADMIN_PASS" \
    npx playwright test -c openadmin/playwright.config.ts --project=tests --no-deps openadmin/tests/aa-users.spec.ts --grep "create user|test autologin" --grep-invert "recreate user" --reporter=line 2>&1)
  pw_rc=$?
  {
    echo "----- PLAYWRIGHT OUTPUT -----"
    echo "$pw_out"
    echo "----- PLAYWRIGHT EXIT CODE: $pw_rc -----"
  } >> "$RUN_DIR/${os}.log"
  os_log "$os" "oa Playwright exit code: $pw_rc"

  if [[ $pw_rc -ne 0 ]]; then
      os_log "$os" "ERROR: Playwright openadmin tests failed on $ip"
      local pw_tail
      pw_tail=$(echo "$pw_out" | tail -40)
      send_discord "❌ [$os]  [$os] Playwright admin-user-create tests failed on $ip:\`\`\`$pw_tail\`\`\`"
  fi

  # aa-users.spec deletes its own pwaausers account at the end, the user panel login and quota.sh need one that stays
  local ua_out
  ua_out=$(vps_ssh "$ip" "id testinguser >/dev/null 2>&1 || opencli user-add testinguser testingpassword testinguser@example.com 'Standard plan' --no-sentinel" 2>&1)
  {
    echo "----- USER-ADD testinguser -----"
    echo "$ua_out"
  } >> "$RUN_DIR/${os}.log"
  if ! vps_ssh "$ip" "id testinguser" >/dev/null 2>&1; then
    os_log "$os" "ERROR: could not create testinguser on $ip"
    send_discord "❌ [$os] opencli user-add testinguser failed on $ip:
\`\`\`
$(tail -15 <<<"$ua_out")
\`\`\`"
    return 1
  fi
  os_log "$os" "testinguser created on $ip"

  # the defaults of a new server since 2.2.0, for the log and Discord
  local defaults
  defaults=$(vps_ssh "$ip" 'V=$(grep ^VERSION= /root/.env | cut -d\" -f2); [ "$(printf "%s\n" 2.2.0 "${V%-beta}" | sort -V | head -n1)" = 2.2.0 ] || exit 0
    C=/etc/openpanel/openpanel/conf/openpanel.config; grep -q "^template=graphite" $C || echo "theme is not Graphite"
    for i in $(seq 12); do podman ps --format "{{.Names}}" | grep -qx gavran && break; sleep 10; done
    podman ps --format "{{.Names}}" | grep -qx gavran || echo "gavran is not running"
    podman ps --format "{{.Names}}" | grep -qx phpmyadmin && echo "phpmyadmin is running"
    podman ps --format "{{.Names}} {{.Image}}" | grep gavran >&2' 2>>"$RUN_DIR/${os}.log")
  if [[ -n "$defaults" ]]; then
    os_log "$os" "ERROR: defaults of a new server: $defaults"
    send_discord "❌ [$os] defaults of a new server on $ip: $defaults"
  else
    os_log "$os" "defaults of a new server are right"
  fi

  pw_out=$(cd "$SCRIPT_DIR" && BASE_URL="$PANEL_URL" PANEL_USERNAME="testinguser" PANEL_PASSWORD="testingpassword" \
    npx playwright test -c openpanel/playwright.config.ts --project=login --reporter=line 2>&1 &&
    BASE_URL="$PANEL_URL" PANEL_USERNAME="testinguser" PANEL_PASSWORD="testingpassword" \
    npx playwright test -c openpanel/playwright.config.ts --project=tests --no-deps openpanel/tests/dashboard.spec.ts openpanel/tests/dns_filters.spec.ts --grep "access dashboard|dns zone editor lists" --reporter=line 2>&1)
  pw_rc=$?
  {
    echo "----- PLAYWRIGHT OUTPUT -----"
    echo "$pw_out"
    echo "----- PLAYWRIGHT EXIT CODE: $pw_rc -----"
  } >> "$RUN_DIR/${os}.log"
  os_log "$os" "op Playwright exit code: $pw_rc"

  if [[ $pw_rc -ne 0 ]]; then
      os_log "$os" "ERROR: Playwright user-login tests failed on $ip"
      local pw_tail
      pw_tail=$(echo "$pw_out" | tail -40)
      send_discord "❌ [$os] Playwright user-login tests failed on $ip:
\`\`\`
$pw_tail
\`\`\`"
      return 1
  fi
  
  os_log "$os" "SUCCESS: openadmin create-user + openpanel autologin tests passed on $ip"
  send_discord "✅ [$os] OpenPanel installed — openadmin create-user + openpanel autologin tests passed on $ip ($ADMIN_URL)"
}

vps_ssh() {
  local ip="$1"; shift
  /usr/bin/ssh -i "$SSH_PRIVATE_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o LogLevel=ERROR root@"$ip" "$@"
}

# run_quota_test <ip> <os>
# The installer sets up project quotas (ext4: initramfs hook, xfs: rootflags=) and they only turn on at
# the next boot, so reboot first, then run quota.sh on testinguser (made before the user panel login above):
# plan limits applied, files written by container subuids counted, writes over the limits refused.
run_quota_test() {
  local ip="$1"
  local os="$2"

  os_log "$os" "Rebooting $ip so the project quotas set up by the installer turn on..."
  local boot_before boot_now i
  boot_before=$(vps_ssh "$ip" "cat /proc/sys/kernel/random/boot_id" 2>/dev/null)
  vps_ssh "$ip" "systemctl reboot" >>"$RUN_DIR/${os}.log" 2>&1
  # a VPS can be back between two port checks, a new boot id is what says it rebooted
  for i in {1..60}; do
    sleep 10
    boot_now=$(vps_ssh "$ip" "cat /proc/sys/kernel/random/boot_id" 2>/dev/null)
    [[ -n "$boot_now" && "$boot_now" != "$boot_before" ]] && break
    boot_now=""
  done
  if [[ -z "$boot_now" ]]; then
    os_log "$os" "ERROR: $ip did not come back with a new boot id 10m after the reboot"
    send_discord "❌ [$os] $ip did not come back after the reboot for the quota test"
    return 1
  fi
  os_log "$os" "$ip rebooted (attempt $i)"

  # opencli reads the plan from the panel database, it comes up with the system containers after the boot
  for i in {1..30}; do
    vps_ssh "$ip" "opencli user-quota --update testinguser" >>"$RUN_DIR/${os}.log" 2>&1 && break
    os_log "$os" "opencli user-quota --update testinguser not ready yet, attempt $i/30..."
    sleep 10
  done

  local out rc
  out=$(vps_ssh "$ip" "quotaon -pugPv / 2>/dev/null; grep -E '^(GRUB_CMDLINE_LINUX=)' /etc/default/grub 2>/dev/null; cat /proc/cmdline" 2>&1)
  { echo "----- QUOTA STATE AFTER REBOOT -----"; echo "$out"; } >> "$RUN_DIR/${os}.log"

  if ! /usr/bin/scp -i "$SSH_PRIVATE_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=30 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o LogLevel=ERROR \
      "$SCRIPT_DIR/opencli/quota.sh" root@"$ip":/root/quota.sh >>"$RUN_DIR/${os}.log" 2>&1; then
    os_log "$os" "ERROR: could not copy quota.sh to $ip"
    send_discord "❌ [$os] could not copy quota.sh to $ip"
    return 1
  fi

  os_log "$os" "Running quota.sh for testinguser..."
  out=$(vps_ssh "$ip" "QUOTA_USER=testinguser bash /root/quota.sh" 2>&1)
  rc=$?
  out=$(sed 's/\x1b\[[0-9;]*m//g' <<<"$out")
  {
    echo "----- QUOTA TEST OUTPUT -----"
    echo "$out"
    echo "----- QUOTA TEST EXIT CODE: $rc -----"
  } >> "$RUN_DIR/${os}.log"
  os_log "$os" "quota.sh exit code: $rc ($(grep -m1 'PASS:' <<<"$out" | xargs))"

  if [[ $rc -ne 0 ]]; then
    os_log "$os" "ERROR: disk quota test failed on $ip"
    send_discord "❌ [$os] Disk quota test failed on $ip:
\`\`\`
$(grep -E 'FAIL|PASS:|Project quotas:' <<<"$out" | tail -25)
\`\`\`"
    return 1
  fi

  os_log "$os" "SUCCESS: disk quota test passed on $ip"
  send_discord "✅ [$os] Disk quota test passed after reboot ($(grep -m1 'PASS:' <<<"$out" | xargs))"
}

run_test_cycle() {
  local os="$1"
  os_log "$os" "========================================="
  os_log "$os" "STARTING TEST CYCLE: $os"
  os_log "$os" "========================================="

  TEST_TIMESTAMPS["$os"]=$(date '+%Y-%m-%d %H:%M UTC')

  reinstall_os "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }
  sleep 30
  wait_for_ssh_down "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }
  wait_for_ssh "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }
  # let the fresh OS settle (cloud-init / first boot) before installing
  sleep 30

  local install_start install_end
  install_start=$(date +%s)
  install_openpanel "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }
  install_end=$(date +%s)
  TEST_INSTALL_TIME["$os"]=$(format_duration $((install_end - install_start)))
  os_log "$os" "Install time: ${TEST_INSTALL_TIME[$os]}"
  send_discord "⏱️ [$os] Install time: ${TEST_INSTALL_TIME[$os]}"
  start_openpanel_container "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }


  run_openadmin_playwright_tests "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }

  run_quota_test "$VPS_IP" "$os" || { TEST_RESULTS["$os"]="fail"; update_readme_results; return 1; }

  TEST_RESULTS["$os"]="pass"
  update_readme_results
}

############################################
# Main
############################################
if [[ -n "$1" ]]; then
  if [[ -z "${OS_MAP[$1]}" ]]; then
    echo "ERROR: Unknown OS '$1'. Valid options: ${!OS_MAP[*]}"
    exit 1
  fi
  OS_LIST=("$1")
else
  OS_LIST=("${!OS_MAP[@]}")
fi

SUITE_START_TS=$(date +%s)

log "========================================="
log "VPS OS TEST SUITE STARTED"
log "Testing ${#OS_LIST[@]} operating systems"
log "Logs for this run: $RUN_DIR"
log "========================================="

send_discord "VPS OS test suite started — ${#OS_LIST[@]} OSes (logs: $RUN_DIR)"

FAILED=()
for os in "${OS_LIST[@]}"; do
  if ! run_test_cycle "$os"; then
    FAILED+=("$os")
    log "FAILED: $os added to failure list"
  fi
  log "-----------------------------------------"
done

log "========================================="

TOTAL_DURATION=$(format_duration $(( $(date +%s) - SUITE_START_TS )))

log "Install times per OS:"
for os in "${OS_LIST[@]}"; do
  if [[ -n "${TEST_INSTALL_TIME[$os]:-}" ]]; then
    log "  [$os] ${TEST_INSTALL_TIME[$os]}"
  fi
done
log "Total suite runtime: $TOTAL_DURATION"

if [[ ${#FAILED[@]} -gt 0 ]]; then
  log "COMPLETED WITH FAILURES: ${FAILED[*]}"
  send_discord "Test suite done in $TOTAL_DURATION — failures: ${FAILED[*]} (logs: $RUN_DIR)"
else
  log "ALL TESTS COMPLETED SUCCESSFULLY"
  send_discord "All OS tests passed in $TOTAL_DURATION (logs: $RUN_DIR)"
fi
log "========================================="

# a failed OS must fail the run, otherwise the workflow shows green
[[ ${#FAILED[@]} -eq 0 ]] || exit 1
