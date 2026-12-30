#!/usr/bin/env bash
#
# WhatshIT on Proxmox
# ====================
# Creates an LXC container, puts Node 22 and WhatshIT in it (from your GitHub repository) and starts the
# service. Run this on the Proxmox host itself, as root.
#
#   bash whatshit-lxc.sh            new installation
#   bash whatshit-lxc.sh update     update an existing installation to the newest version
#   bash whatshit-lxc.sh auto       let an existing installation update itself every night
#
# You can skip every question by setting the value beforehand, for example
#   WI_CTID=120 WI_RAM=1024 bash whatshit-lxc.sh
# See the "Settings" heading below for all names. With WI_YES=1 no questions are asked.

set -Eeuo pipefail

# ----------------------------------------------------------------------------------------------
# Settings
# ----------------------------------------------------------------------------------------------
REPO="${WI_REPO:-onneau/WhatshIT}"      # GitHub repository (owner/name)
BRANCH="${WI_BRANCH:-main}"              # branch that gets installed
API="${WI_API:-https://api.github.com}"
APP_PORT="${WI_PORT:-8686}"
TMDB_API="${WI_TMDB_API:-https://api.themoviedb.org/3}"

# You can set everything below beforehand as an environment variable; otherwise the script asks for it.
WI_CTID="${WI_CTID:-}"                   # container ID (default: the next free one)
WI_NAME="${WI_NAME:-}"                   # hostname (default: whatshit)
WI_CORES="${WI_CORES:-}"                 # processor cores (default: 1)
WI_RAM="${WI_RAM:-}"                     # memory in MB (default: 512)
WI_DISK="${WI_DISK:-}"                   # disk space in GB (default: 8)
WI_BRIDGE="${WI_BRIDGE:-}"               # network bridge (default: vmbr0)
WI_IP="${WI_IP:-}"                       # "dhcp" or a fixed address such as 192.168.2.60/24
WI_GW="${WI_GW:-}"                       # gateway, only for a fixed address
WI_STORAGE="${WI_STORAGE:-}"             # storage for the container
WI_TEMPLATE_STORAGE="${WI_TEMPLATE_STORAGE:-}"
WI_DEBIAN="${WI_DEBIAN:-}"               # 12 or 13 (default: 13 from Proxmox 9, otherwise 12)
WI_GH_TOKEN="${WI_GH_TOKEN:-}"           # GitHub token with read access (empty if the repo is public)
WI_TMDB_KEY="${WI_TMDB_KEY:-}"
WI_USER_NAME="${WI_USER_NAME:-}"         # name of the first user in WhatshIT
WI_PLEX_URL="${WI_PLEX_URL:-}"; WI_PLEX_TOKEN="${WI_PLEX_TOKEN:-}"
WI_JELLYFIN_URL="${WI_JELLYFIN_URL:-}"; WI_JELLYFIN_KEY="${WI_JELLYFIN_KEY:-}"; WI_JELLYFIN_USER="${WI_JELLYFIN_USER:-}"
WI_RADARR_URL="${WI_RADARR_URL:-}"; WI_RADARR_KEY="${WI_RADARR_KEY:-}"
WI_SONARR_URL="${WI_SONARR_URL:-}"; WI_SONARR_KEY="${WI_SONARR_KEY:-}"
WI_YES="${WI_YES:-}"                     # 1 = ask no questions, use the defaults
WI_SKIP_CHECKS="${WI_SKIP_CHECKS:-}"     # 1 = no checks on TMDB, Plex, Jellyfin, Radarr and Sonarr

# ----------------------------------------------------------------------------------------------
# Helper functions
# ----------------------------------------------------------------------------------------------
if [[ -t 1 ]]; then
  C_B=$'\e[1m'; C_G=$'\e[32m'; C_Y=$'\e[33m'; C_R=$'\e[31m'; C_N=$'\e[0m'
else
  C_B=''; C_G=''; C_Y=''; C_R=''; C_N=''
fi
step() { printf '\n%s==> %s%s\n' "$C_B" "$*" "$C_N"; }
ok()   { printf '%s✓%s %s\n' "$C_G" "$C_N" "$*"; }
warn() { printf '%s!%s %s\n' "$C_Y" "$C_N" "$*" >&2; }
die()  { printf '%sError:%s %s\n' "$C_R" "$C_N" "$*" >&2; exit 1; }

# If the script is started through a pipe (curl ... | bash), input comes from the keyboard.
if [[ ! -t 0 ]] && { : </dev/tty; } 2>/dev/null; then
  exec </dev/tty
fi

# What the user calls this script themselves, for the tips at the end.
if [[ -f ${0:-} ]]; then SELF=$(basename "$0"); else SELF=whatshit-lxc.sh; fi

# ask VARIABLE "question" "default": leaves an already set value alone, otherwise asks.
ask() {
  local var=$1 q=$2 def=${3:-} ans=''
  if [[ -n ${!var:-} ]]; then return 0; fi
  if [[ $WI_YES == 1 ]]; then printf -v "$var" '%s' "$def"; return 0; fi
  if [[ -n $def ]]; then
    read -r -p "$q [$def]: " ans || true
    ans=${ans:-$def}
  else
    read -r -p "$q: " ans || true
  fi
  ans=${ans#"${ans%%[![:space:]]*}"}; ans=${ans%"${ans##*[![:space:]]}"}   # strip spaces
  printf -v "$var" '%s' "$ans"
}

# Like ask, but without showing the input on screen (for keys and tokens).
ask_secret() {
  local var=$1 q=$2 ans=''
  if [[ -n ${!var:-} ]] || [[ $WI_YES == 1 ]]; then return 0; fi
  read -r -s -p "$q: " ans || true
  printf '\n'
  ans=${ans#"${ans%%[![:space:]]*}"}; ans=${ans%"${ans##*[![:space:]]}"}
  printf -v "$var" '%s' "$ans"
}

# Turns "192.168.2.10:32400" into an address with http:// in front and without a slash at the end.
clean_url() {
  local u=$1
  [[ -z $u ]] && return 0
  [[ $u == *"://"* ]] || u="http://$u"
  while [[ $u == */ ]]; do u=${u%/}; done
  printf '%s' "$u"
}

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$@" 2>/dev/null || true; }

# A check that only warns, so that a temporarily switched-off server does not stop the installation.
probe() {
  local name=$1 want=$2; shift 2
  [[ $WI_SKIP_CHECKS == 1 ]] && return 0
  local code; code=$(http_code "$@")
  if [[ $code == "$want" ]]; then
    ok "$name reachable"
  elif [[ $code == 401 || $code == 403 ]]; then
    warn "$name is reachable, but the key or token is not accepted (HTTP $code). You can change it later."
  else
    warn "$name is not reachable from this Proxmox host (HTTP ${code:-000}). Check the address; you can change it later."
  fi
}

curl_gh() {
  local a=(-sS --max-time 30 -H 'Accept: application/vnd.github+json')
  if [[ -n $WI_GH_TOKEN ]]; then a+=(-H "Authorization: Bearer $WI_GH_TOKEN"); fi
  curl "${a[@]}" "$@"
}

repo_status() {
  local a=(-s -o /dev/null -w '%{http_code}' --max-time 20 -H 'Accept: application/vnd.github+json')
  if [[ -n $WI_GH_TOKEN ]]; then a+=(-H "Authorization: Bearer $WI_GH_TOKEN"); fi
  curl "${a[@]}" "$API/repos/$REPO" 2>/dev/null || true
}

TMP=''
CREATED=0
FINISHED=0
on_exit() {
  local rc=$?
  [[ -n $TMP ]] && rm -rf "$TMP"
  if [[ $rc -ne 0 && $CREATED -eq 1 && $FINISHED -eq 0 ]]; then
    printf '\n%sThe installation failed.%s Container %s is half finished.\n' "$C_R" "$C_N" "$WI_CTID" >&2
    local del=Y
    if [[ $WI_YES != 1 ]]; then read -r -p "Remove container $WI_CTID so you can start over? [Y/n]: " del || del=Y; fi
    if [[ ${del:-Y} != [nN]* ]]; then
      pct stop "$WI_CTID" >/dev/null 2>&1 || true
      pct destroy "$WI_CTID" --purge >/dev/null 2>&1 || true
      printf 'Container %s has been removed.\n' "$WI_CTID" >&2
    else
      printf 'Container %s is still there. Take a look inside with: pct enter %s\n' "$WI_CTID" "$WI_CTID" >&2
    fi
  fi
  return "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT TERM

check_host() {
  [[ $EUID -eq 0 ]] || die "Run this script as root on the Proxmox host."
  local c
  for c in pct pveam pvesm pvesh curl; do
    command -v "$c" >/dev/null 2>&1 || die "'$c' not found. This script must run on the Proxmox host itself, not in a container or VM."
  done
}

# ----------------------------------------------------------------------------------------------
# The two scripts that end up in the container
# ----------------------------------------------------------------------------------------------
write_payloads() {
  # --- whatshit-update: fetches the newest version and swaps it in safely ---------------------
  cat > "$TMP/update.sh" <<'WI_UPDATE_EOF'
#!/usr/bin/env bash
# whatshit-update [--force]
# Fetches the newest WhatshIT from GitHub, first keeps a copy of the database and then restarts.
# If the new version does not start, the script puts the previous version and the database back.
set -Eeuo pipefail

APP_DIR=${WI_APP_DIR:-/opt/whatshit}
CONF_DIR=${WI_CONF_DIR:-/etc/whatshit}
DATA_DIR=${WI_DATA_DIR:-/var/lib/whatshit}
SYSTEMCTL=${WI_SYSTEMCTL:-systemctl}
SERVICE_USER=${WI_SERVICE_USER:-whatshit}

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

FORCE=0; FIRST=0
for a in "$@"; do
  case $a in
    --force) FORCE=1 ;;
    --install) FIRST=1 ;;   # only for the installation script: no service and no database yet
    *) die "Unknown option: $a" ;;
  esac
done

REPO=onneau/WhatshIT; BRANCH=main; API=https://api.github.com
# shellcheck disable=SC1091
[[ -f $CONF_DIR/update.conf ]] && . "$CONF_DIR/update.conf"
TOKEN=''
[[ -r $CONF_DIR/github-token ]] && TOKEN=$(tr -d '[:space:]' < "$CONF_DIR/github-token")

PORT=8686
if [[ -r $CONF_DIR/whatshit.env ]]; then
  p=$(awk -F= '$1=="PORT" {print $2}' "$CONF_DIR/whatshit.env" | tail -n1 | tr -d '[:space:]')
  [[ -n $p ]] && PORT=$p
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

auth=()
[[ -n $TOKEN ]] && auth=(-H "Authorization: Bearer $TOKEN")

echo "Fetching the newest version from GitHub ($REPO, $BRANCH)..."
code=$(curl -sS --retry 3 --max-time 120 "${auth[@]}" -H 'Accept: application/vnd.github+json' \
  -L -o "$work/app.tgz" -w '%{http_code}' "$API/repos/$REPO/tarball/$BRANCH" || true)
if [[ $code != 200 ]]; then
  case $code in
    401|403|404) die "GitHub refuses the download (HTTP $code). Is the token in $CONF_DIR/github-token right and does it have read access to $REPO?" ;;
    *) die "Downloading failed (HTTP ${code:-000}). Check the container's internet connection." ;;
  esac
fi

top=$(tar -tzf "$work/app.tgz" | sed -n '1p')
top=${top%%/*}
[[ -n $top ]] || die "The downloaded file is not a valid archive."
new_id=${top##*-}     # GitHub puts the full commit ID after the folder name
short=${new_id:0:7}

mkdir "$work/new"
tar -xzf "$work/app.tgz" -C "$work/new" --strip-components=1
for f in server.js package.json public/index.html src/config.js; do
  [[ -f $work/new/$f ]] || die "The download is missing $f; this does not look like WhatshIT."
done
# Only what the server needs. The rest (Android project, tests) does not belong in the container.
rm -rf "$work/new/android" "$work/new/.github" "$work/new/test" "$work/new/proxmox"
chmod -R u=rwX,go=rX "$work/new"
echo "$new_id" > "$work/new/.version"
version=$(cd "$work/new" && node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")

current=''
[[ -f $APP_DIR/.version ]] && current=$(cat "$APP_DIR/.version")
cur_short=${current:0:7}
if [[ $FIRST -eq 0 && $FORCE -eq 0 && $current == "$new_id" ]]; then
  echo "You already have the newest version ($version, $short)."
  exit 0
fi

wait_health() {
  local _
  for _ in $(seq 1 40); do
    curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

if [[ $FIRST -eq 1 ]]; then
  rm -rf "$APP_DIR"
  mkdir -p "$(dirname "$APP_DIR")"
  mv "$work/new" "$APP_DIR"
  echo "WhatshIT $version ($short) is ready in $APP_DIR."
  exit 0
fi

echo "Update to WhatshIT $version ($short), now: ${cur_short:-unknown}"
"$SYSTEMCTL" stop whatshit

# Copy of the database, so a failed update can always be rolled back.
stamp=$(date +%Y%m%d-%H%M%S)
bdir="$DATA_DIR/backup/$stamp"
mkdir -p "$bdir"
shopt -s nullglob
dbfiles=("$DATA_DIR"/whatshit.db*)
shopt -u nullglob
if [[ ${#dbfiles[@]} -gt 0 ]]; then cp -a "${dbfiles[@]}" "$bdir/"; fi
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR/backup" 2>/dev/null || true
# Keep only the last five copies.
# shellcheck disable=SC2012
ls -1dt "$DATA_DIR"/backup/*/ 2>/dev/null | tail -n +6 | xargs -r rm -rf

rm -rf "$APP_DIR.old"
mv "$APP_DIR" "$APP_DIR.old"
mv "$work/new" "$APP_DIR"

"$SYSTEMCTL" start whatshit
if wait_health; then
  rm -rf "$APP_DIR.old"
  echo "Done: WhatshIT $version is running. A copy of your database is in $bdir."
  exit 0
fi

echo "The new version does not start. I am putting the previous version back." >&2
"$SYSTEMCTL" stop whatshit || true
rm -rf "$APP_DIR"
mv "$APP_DIR.old" "$APP_DIR"
rm -f "$DATA_DIR"/whatshit.db*
if [[ ${#dbfiles[@]} -gt 0 ]]; then
  cp -a "$bdir"/whatshit.db* "$DATA_DIR/"
  chown "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"/whatshit.db*
fi
"$SYSTEMCTL" start whatshit || true
if wait_health; then
  echo "The previous version is running again." >&2
else
  echo "Note: the previous version does not respond either. Look in the log." >&2
fi
die "Update failed; the previous version and your database have been restored. See the error with: journalctl -u whatshit -n 50 --no-pager"
WI_UPDATE_EOF

  # --- installation inside the container ---------------------------------------------------------
  cat > "$TMP/install.sh" <<'WI_INSTALL_EOF'
#!/usr/bin/env bash
# Runs inside the new container (started by whatshit-lxc.sh on the Proxmox host).
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive

PORT=${WI_PORT:-8686}
REPO=${WI_REPO:-onneau/WhatshIT}
BRANCH=${WI_BRANCH:-main}
API=${WI_API:-https://api.github.com}
APP_DIR=${WI_APP_DIR:-/opt/whatshit}
CONF_DIR=${WI_CONF_DIR:-/etc/whatshit}
DATA_DIR=${WI_DATA_DIR:-/var/lib/whatshit}
UNIT_DIR=${WI_UNIT_DIR:-/etc/systemd/system}
SYSTEMCTL=${WI_SYSTEMCTL:-systemctl}
UPDATE_BIN=${WI_UPDATE_BIN:-/usr/local/bin/whatshit-update}
ANSWERS=${WI_ANSWERS:-/root/whatshit-answers}
TOKEN_IN=${WI_TOKEN_IN:-/root/whatshit-token}
SERVICE_USER=whatshit

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
step() { printf '\n--> %s\n' "$*"; }

if [[ ${WI_SKIP_PACKAGES:-} != 1 ]]; then
  step "Updating packages"
  apt-get update -qq
  apt-get -y -qq -o Dpkg::Options::=--force-confold upgrade
  apt-get install -y -qq --no-install-recommends curl ca-certificates gnupg nano tar gzip

  step "Installing Node.js 22 (NodeSource)"
  mkdir -p /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs
fi

command -v node >/dev/null 2>&1 || die "Node.js is not installed."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
  || die "Node.js is too old ($(node -v)). WhatshIT needs version 22 or newer."
NODE_NO_WARNINGS=1 node -e 'require("node:sqlite")' \
  || die "This Node.js version ($(node -v)) has no built-in SQLite without an extra switch. Use 22.13 or newer."
NODE_BIN=$(command -v node)

step "User and folders"
id "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
mkdir -p "$CONF_DIR" "$DATA_DIR"
chown "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"
chmod 755 "$CONF_DIR"

if [[ -f $TOKEN_IN ]]; then
  install -m 600 -o root -g root "$TOKEN_IN" "$CONF_DIR/github-token"
  rm -f "$TOKEN_IN"
fi
cat > "$CONF_DIR/update.conf" <<UPDATECONF
REPO=$REPO
BRANCH=$BRANCH
API=$API
UPDATECONF

step "Fetching WhatshIT from GitHub"
WI_APP_DIR=$APP_DIR WI_CONF_DIR=$CONF_DIR WI_DATA_DIR=$DATA_DIR WI_SYSTEMCTL=$SYSTEMCTL "$UPDATE_BIN" --install

step "Writing settings"
if [[ -f $CONF_DIR/whatshit.env ]]; then
  echo "$CONF_DIR/whatshit.env already exists; I am leaving it as it is."
else
  [[ -f $APP_DIR/.env.example ]] || die ".env.example is missing from the download."
  [[ -f $ANSWERS ]] || : > "$ANSWERS"
  envtmp=$(mktemp)
  # Take over .env.example (with all the explanation) and fill in the answers.
  # An answer that is not in .env.example is added at the bottom, so nothing gets lost.
  awk -F= '
    NR == FNR { if ($0 ~ /^[A-Z_]+=/) ans[$1] = substr($0, index($0, "=") + 1); next }
    /^[A-Z_]+=/ && ($1 in ans) { print $1 "=" ans[$1]; used[$1] = 1; next }
    { print }
    END { for (k in ans) if (!(k in used)) print k "=" ans[k] }
  ' "$ANSWERS" "$APP_DIR/.env.example" > "$envtmp"
  {
    printf '\n# --- Set by the installation script ---\n'
    printf 'PORT=%s\n' "$PORT"
    printf 'DATA_DIR=%s\n' "$DATA_DIR"
  } >> "$envtmp"
  install -m 600 -o root -g root "$envtmp" "$CONF_DIR/whatshit.env"
  rm -f "$envtmp"
fi
rm -f "$ANSWERS"

step "Setting up the service"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/whatshit.service" <<UNIT
[Unit]
Description=WhatshIT
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$CONF_DIR/whatshit.env
Environment=NODE_ENV=production
Environment=NODE_NO_WARNINGS=1
ExecStart=$NODE_BIN server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

"$SYSTEMCTL" daemon-reload
"$SYSTEMCTL" enable --now whatshit

step "Waiting for WhatshIT to respond"
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "WhatshIT is running."
    exit 0
  fi
  sleep 1
done
echo "WhatshIT does not respond. Last lines from the log:" >&2
journalctl -u whatshit -n 30 --no-pager >&2 || true
exit 1
WI_INSTALL_EOF
}

# --- whatshit-autoupdate: update Debian, Node and WhatshIT every night --------------------------
write_auto() {
  cat > "$TMP/auto.sh" <<'WI_AUTO_EOF'
#!/usr/bin/env bash
# whatshit-autoupdate: updates Debian, Node and WhatshIT every night (started by whatshit-autoupdate.timer).
# A part that fails does not hold up the rest. Read the report with: journalctl -u whatshit-autoupdate
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive

exec 9>"${WI_LOCK:-/run/whatshit-autoupdate.lock}"
flock -n 9 || { echo "An update is already running."; exit 0; }

PORT=$(sed -n 's/^PORT=//p' "${WI_CONF_DIR:-/etc/whatshit}/whatshit.env" 2>/dev/null | tail -n1 | tr -d '[:space:]')
fails=0
healthy() {
  local _
  for _ in $(seq 1 "${WI_WAIT:-40}"); do
    curl -fsS --max-time 2 "http://127.0.0.1:${PORT:-8686}/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

echo "--> Updating Debian and Node"
apt=(apt-get -y -q -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
before=$(dpkg-query -W 2>/dev/null)
dpkg --configure -a
if "${apt[@]}" update && "${apt[@]}" upgrade; then
  "${apt[@]}" clean
else
  echo "Error: updating Debian did not work." >&2; fails=1
fi
if [[ $(dpkg-query -W 2>/dev/null) != "$before" ]]; then
  echo "Packages were renewed; WhatshIT restarts to use them."
  systemctl restart whatshit
fi

echo "--> Updating WhatshIT"
whatshit-update || fails=1

if healthy; then echo "WhatshIT is running."; else echo "Error: WhatshIT does not answer." >&2; fails=1; fi
exit "$fails"
WI_AUTO_EOF
  cat > "$TMP/auto.service" <<'WI_AUTO_EOF'
[Unit]
Description=Update WhatshIT, Debian and Node
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/whatshit-autoupdate
TimeoutStartSec=45min
WI_AUTO_EOF
  cat > "$TMP/auto.timer" <<'WI_AUTO_EOF'
[Unit]
Description=Update WhatshIT every night

[Timer]
OnCalendar=*-*-* 04:30:00
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
WI_AUTO_EOF
}

# ----------------------------------------------------------------------------------------------
# GitHub access
# ----------------------------------------------------------------------------------------------
setup_github() {
  step "Access to GitHub"
  local code tries=0
  while :; do
    code=$(repo_status)
    if [[ $code == 200 ]]; then
      if [[ -n $WI_GH_TOKEN ]]; then ok "Access to $REPO succeeded"; else ok "$REPO is public, no token needed"; fi
      return 0
    fi
    tries=$((tries + 1))
    case $code in
      000|'') die "GitHub is not reachable from the Proxmox host. Check the internet connection." ;;
      404|401|403)
        if [[ -n $WI_GH_TOKEN ]]; then warn "The token gives no access to $REPO. Create a token with read access (Contents: Read-only) on this repository only."
        else warn "$REPO is private or does not exist. You need a GitHub token with read access."; fi ;;
      *) warn "GitHub gave an unexpected response (HTTP $code)." ;;
    esac
    if [[ $WI_YES == 1 || $tries -ge 3 ]]; then die "No access to $REPO."; fi
    WI_GH_TOKEN=''
    ask_secret WI_GH_TOKEN "GitHub token (paste it here; nothing appears on the screen)"
  done
}

# ----------------------------------------------------------------------------------------------
# New installation
# ----------------------------------------------------------------------------------------------
pick_storage() {  # pick_storage <content> <preferred>
  local list
  list=$(pvesm status --content "$1" 2>/dev/null | awk 'NR > 1 && $3 == "active" {print $1}')
  [[ -n $list ]] || die "No storage found that supports '$1'."
  if grep -qx "$2" <<<"$list"; then printf '%s' "$2"; else head -n1 <<<"$list"; fi
}

storage_list() { pvesm status --content "$1" 2>/dev/null | awk 'NR > 1 && $3 == "active" {print $1}' | paste -sd' ' -; }

is_number() { [[ $1 =~ ^[0-9]+$ ]] && [[ $1 -gt 0 ]]; }

install_mode() {
  check_host
  TMP=$(mktemp -d)
  chmod 700 "$TMP"

  printf '%sInstalling WhatshIT on Proxmox%s\n' "$C_B" "$C_N"
  printf 'I will ask a few questions. Enter picks the value between the brackets.\n'

  # ---- container ----
  step "The container"
  local next
  next=$(pvesh get /cluster/nextid 2>/dev/null | tr -d '"[:space:]') || next=''
  ask WI_CTID "Container ID" "${next:-200}"
  is_number "$WI_CTID" || die "The container ID must be a number."
  pvesh get /cluster/nextid --vmid "$WI_CTID" >/dev/null 2>&1 || die "ID $WI_CTID is already in use."
  ask WI_NAME "Hostname" "whatshit"
  [[ $WI_NAME =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || die "Hostname '$WI_NAME' is invalid. Use lowercase letters, digits and hyphens."
  ask WI_CORES "Processor cores" "1"
  ask WI_RAM "Memory in MB" "512"
  ask WI_DISK "Disk space in GB" "8"
  if ! { is_number "$WI_CORES" && is_number "$WI_RAM" && is_number "$WI_DISK"; }; then
    die "Cores, memory and disk space must be numbers."
  fi
  ask WI_BRIDGE "Network bridge" "vmbr0"

  local net_ip net_gw=''
  ask WI_IP "IP address: 'dhcp', or a fixed address such as 192.168.2.60/24" "dhcp"
  if [[ $WI_IP == dhcp ]]; then
    net_ip=dhcp
  else
    [[ $WI_IP == */* ]] || WI_IP="$WI_IP/24"
    [[ $WI_IP =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$ ]] || die "'$WI_IP' is not a valid address. Example: 192.168.2.60/24"
    net_ip=$WI_IP
    ask WI_GW "Gateway (your router)" "${WI_IP%.*}.1"
    net_gw=$WI_GW
  fi

  local rootdirs tmpldirs
  rootdirs=$(storage_list rootdir); tmpldirs=$(storage_list vztmpl)
  ask WI_STORAGE "Storage for the container (${rootdirs:-none})" "$(pick_storage rootdir local-lvm)"
  grep -qw -- "$WI_STORAGE" <<<"$rootdirs" || die "Storage '$WI_STORAGE' does not exist or cannot hold containers."
  ask WI_TEMPLATE_STORAGE "Storage for templates (${tmpldirs:-none})" "$(pick_storage vztmpl local)"
  grep -qw -- "$WI_TEMPLATE_STORAGE" <<<"$tmpldirs" || die "Storage '$WI_TEMPLATE_STORAGE' does not exist or cannot hold templates."

  # ---- GitHub ----
  if [[ -z $WI_GH_TOKEN && $WI_YES != 1 ]]; then
    step "GitHub"
    printf '%s is a private repository. Create a read-only token at github.com:\n' "$REPO"
    printf '  github.com/settings/personal-access-tokens/new (Fine-grained, not "classic"),\n'
    printf '  Repository access: only this repository, Repository permissions: Contents = Read-only.\n'
    printf 'If the repository is public, leave it empty.\n'
    ask_secret WI_GH_TOKEN "GitHub token (empty = none)"
  fi
  setup_github

  # ---- WhatshIT settings ----
  step "Connections"
  printf 'You may skip everything with Enter for now: WhatshIT walks you through it step by step after the installation.\n'
  local tries=0 code
  while :; do
    ask_secret WI_TMDB_KEY "TMDB key (themoviedb.org > Settings > API; the long 'API Read Access Token' or the short 'API Key')"
    [[ -n $WI_TMDB_KEY ]] || { warn "No TMDB key: WhatshIT asks for it when you open it for the first time."; break; }
    if [[ $WI_SKIP_CHECKS == 1 ]]; then break; fi
    if [[ ${#WI_TMDB_KEY} -gt 60 ]]; then
      code=$(http_code -H "Authorization: Bearer $WI_TMDB_KEY" "$TMDB_API/configuration")
    else
      code=$(http_code "$TMDB_API/configuration?api_key=$WI_TMDB_KEY")
    fi
    if [[ $code == 200 ]]; then ok "TMDB key works"; break; fi
    if [[ $code == 401 ]]; then
      tries=$((tries + 1))
      warn "TMDB says this key is not right."
      if [[ $WI_YES == 1 || $tries -ge 3 ]]; then die "Invalid TMDB key."; fi
      WI_TMDB_KEY=''
      continue
    fi
    warn "I could not check the TMDB key (HTTP ${code:-000}). I am continuing; you can change it later."
    break
  done

  ask WI_USER_NAME "Name of the first user (Enter = WhatshIT picks one itself)" ""
  ask WI_PLEX_URL "Plex address, for example http://192.168.2.10:32400 (Enter = skip)" ""
  WI_PLEX_URL=$(clean_url "$WI_PLEX_URL")
  if [[ -n $WI_PLEX_URL ]]; then
    ask_secret WI_PLEX_TOKEN "Plex token of the server owner"
    probe "Plex" 200 "$WI_PLEX_URL/library/sections" -H "X-Plex-Token: $WI_PLEX_TOKEN"
  fi
  ask WI_JELLYFIN_URL "Jellyfin address, for example http://192.168.2.11:8096 (Enter = skip)" ""
  WI_JELLYFIN_URL=$(clean_url "$WI_JELLYFIN_URL")
  if [[ -n $WI_JELLYFIN_URL ]]; then
    ask_secret WI_JELLYFIN_KEY "Jellyfin API key (Dashboard > API Keys)"
    ask WI_JELLYFIN_USER "Jellyfin username of the first user" ""
    probe "Jellyfin" 200 "$WI_JELLYFIN_URL/Users" -H "X-Emby-Token: $WI_JELLYFIN_KEY"
  fi
  ask WI_RADARR_URL "Radarr address, for example http://192.168.2.10:7878 (Enter = skip)" ""
  WI_RADARR_URL=$(clean_url "$WI_RADARR_URL")
  if [[ -n $WI_RADARR_URL ]]; then
    ask_secret WI_RADARR_KEY "Radarr API key (Settings > General)"
    probe "Radarr" 200 "$WI_RADARR_URL/api/v3/system/status" -H "X-Api-Key: $WI_RADARR_KEY"
  fi
  ask WI_SONARR_URL "Sonarr address, for example http://192.168.2.10:8989 (Enter = skip)" ""
  WI_SONARR_URL=$(clean_url "$WI_SONARR_URL")
  if [[ -n $WI_SONARR_URL ]]; then
    ask_secret WI_SONARR_KEY "Sonarr API key (Settings > General)"
    probe "Sonarr" 200 "$WI_SONARR_URL/api/v3/system/status" -H "X-Api-Key: $WI_SONARR_KEY"
  fi

  # ---- summary ----
  step "This is what I will do"
  printf '  Container    %s (%s), %s core(s), %s MB, %s GB on %s\n' "$WI_CTID" "$WI_NAME" "$WI_CORES" "$WI_RAM" "$WI_DISK" "$WI_STORAGE"
  printf '  Network      %s via %s%s\n' "$net_ip" "$WI_BRIDGE" "${net_gw:+, gateway $net_gw}"
  printf '  Software     Debian + Node 22 + WhatshIT from %s (%s)\n' "$REPO" "$BRANCH"
  printf '  Connections  %s%s%s%s%s\n' "${WI_TMDB_KEY:+TMDB }" "${WI_PLEX_URL:+Plex }" "${WI_JELLYFIN_URL:+Jellyfin }" "${WI_RADARR_URL:+Radarr }" "${WI_SONARR_URL:+Sonarr}"
  if [[ $WI_YES != 1 ]]; then
    local go=Y
    read -r -p "Continue? [Y/n]: " go || go=n
    [[ ${go:-Y} != [nN]* ]] || { echo "Stopped, nothing has been changed."; FINISHED=1; return 0; }
  fi

  # ---- template ----
  step "Template for Debian"
  local major want template vol arch
  major=$(pveversion 2>/dev/null | sed -n 's|^pve-manager/\([0-9]*\).*|\1|p' | head -n1 || true)
  want=${WI_DEBIAN:-$([[ ${major:-0} -ge 9 ]] && echo 13 || echo 12)}
  pveam update >/dev/null 2>&1 || warn "The list of templates could not be updated; I am using what there is."
  # Only templates for this host's processor (amd64); the list also contains arm64.
  arch=${WI_ARCH:-$(dpkg --print-architecture 2>/dev/null || true)}
  arch=${arch:-amd64}
  template=$(pveam available --section system 2>/dev/null | awk '{print $2}' | grep -E "^debian-${want}-standard_.*_${arch}\.tar" | sort -V | tail -n1 || true)
  if [[ -z $template ]]; then
    template=$(pveam list "$WI_TEMPLATE_STORAGE" 2>/dev/null | awk 'NR > 1 {print $1}' | sed 's|.*/||' | grep -E "^debian-${want}-standard_.*_${arch}\.tar" | sort -V | tail -n1 || true)
  fi
  [[ -n $template ]] || die "No Debian $want template found for $arch. Try WI_DEBIAN=12 (or 13)."
  vol="$WI_TEMPLATE_STORAGE:vztmpl/$template"
  local have
  have=$(pveam list "$WI_TEMPLATE_STORAGE" 2>/dev/null | awk '{print $1}' || true)
  if grep -qxF "$vol" <<<"$have"; then
    ok "$template is already there"
  else
    pveam download "$WI_TEMPLATE_STORAGE" "$template"
  fi

  # ---- creating the container ----
  step "Creating container $WI_CTID"
  local net="name=eth0,bridge=$WI_BRIDGE,ip=$net_ip"
  if [[ -n $net_gw ]]; then net+=",gw=$net_gw"; fi
  pct create "$WI_CTID" "$vol" \
    --hostname "$WI_NAME" --ostype debian --unprivileged 1 --features nesting=1 \
    --cores "$WI_CORES" --memory "$WI_RAM" --swap 256 \
    --rootfs "$WI_STORAGE:$WI_DISK" --net0 "$net" \
    --onboot 1 --tags whatshit --timezone host
  CREATED=1
  pct start "$WI_CTID"
  local _
  for _ in $(seq 1 30); do
    pct exec "$WI_CTID" -- true >/dev/null 2>&1 && break
    sleep 1
  done

  step "Waiting for the network in the container"
  pct exec "$WI_CTID" -- bash -c 'for i in $(seq 1 60); do getent hosts deb.debian.org >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1' \
    || die "The container gets no network or no DNS. Check the bridge ($WI_BRIDGE), DHCP or the fixed address, and the firewall."

  # ---- putting the files in the container ----
  step "Installing WhatshIT"
  write_payloads
  local ans="$TMP/answers"
  : > "$ans"
  chmod 600 "$ans"
  add_answer() { [[ -n $2 ]] && printf '%s=%s\n' "$1" "$2" >> "$ans"; return 0; }
  add_answer TMDB_API_KEY "$WI_TMDB_KEY"
  add_answer DEFAULT_USER "$WI_USER_NAME"
  add_answer PLEX_URL "$WI_PLEX_URL"; add_answer PLEX_TOKEN "$WI_PLEX_TOKEN"
  add_answer JELLYFIN_URL "$WI_JELLYFIN_URL"; add_answer JELLYFIN_API_KEY "$WI_JELLYFIN_KEY"; add_answer JELLYFIN_USER "$WI_JELLYFIN_USER"
  add_answer RADARR_URL "$WI_RADARR_URL"; add_answer RADARR_API_KEY "$WI_RADARR_KEY"
  add_answer SONARR_URL "$WI_SONARR_URL"; add_answer SONARR_API_KEY "$WI_SONARR_KEY"

  pct push "$WI_CTID" "$ans" /root/whatshit-answers
  pct push "$WI_CTID" "$TMP/install.sh" /root/whatshit-install.sh
  pct push "$WI_CTID" "$TMP/update.sh" /usr/local/bin/whatshit-update
  local protect=(/root/whatshit-answers)
  if [[ -n $WI_GH_TOKEN ]]; then
    printf '%s\n' "$WI_GH_TOKEN" > "$TMP/token"
    chmod 600 "$TMP/token"
    pct push "$WI_CTID" "$TMP/token" /root/whatshit-token
    protect+=(/root/whatshit-token)
  fi
  pct exec "$WI_CTID" -- chmod 600 "${protect[@]}"
  pct exec "$WI_CTID" -- chmod 755 /root/whatshit-install.sh /usr/local/bin/whatshit-update
  pct exec "$WI_CTID" -- env WI_PORT="$APP_PORT" WI_REPO="$REPO" WI_BRANCH="$BRANCH" WI_API="$API" bash /root/whatshit-install.sh
  pct exec "$WI_CTID" -- rm -f /root/whatshit-install.sh

  FINISHED=1
  local ip
  ip=$(pct exec "$WI_CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)
  ip=${ip:-<ip-of-the-container>}

  step "Done"
  printf '%sWhatshIT is running at  http://%s:%s%s\n\n' "$C_G" "$ip" "$APP_PORT" "$C_N"
  # The code with which you create your account when you open it for the first time.
  local setup
  setup=$(pct exec "$WI_CTID" -- journalctl -u whatshit -n 50 --no-pager 2>/dev/null | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' | tail -n 1 || true)
  [[ -z $setup ]] || printf 'Open that address and create your account with this setup code:  %s\n\n' "$setup"
  cat <<EOF
Good to know (container $WI_CTID):
  Filling in connections   in WhatshIT itself; after you log in it walks you through them step by step
  Settings file            pct enter $WI_CTID    then:    nano /etc/whatshit/whatshit.env
                           and restart with:  systemctl restart whatshit
  Updating                 bash $SELF update
  Log                      pct exec $WI_CTID -- journalctl -u whatshit -n 50 --no-pager
  Your data                /var/lib/whatshit (in the container). You make a backup of the whole container
                           in Proxmox with Backup, or: vzdump $WI_CTID

Tips:
  - Make sure the container always keeps the same address: reserve the address in your router (DHCP reservation)
    or choose a fixed IP address during installation. Otherwise the address in the Android app stops working one day.
  - Do not open the port directly to the internet. Use WhatshIT at home, through your VPN, or behind a
    reverse proxy with https (see "Safely over the internet" in the handbook).
  - If Plex or Jellyfin are at an address that your phone sees differently, also fill in the address "for your phone"
    under Settings, Connections.
EOF
}

# ----------------------------------------------------------------------------------------------
# Updating
# ----------------------------------------------------------------------------------------------
# Finds the container with WhatshIT (or asks for it) and makes sure that it runs.
find_container() {
  if [[ -z $WI_CTID ]]; then
    local found=() id cfg
    for id in $(pct list 2>/dev/null | awk 'NR > 1 {print $1}'); do
      cfg=$(pct config "$id" 2>/dev/null || true)
      if grep -qE '^tags:.*(^|[ ;,:])whatshit($|[ ;,])' <<<"$cfg"; then found+=("$id"); fi
    done
    if [[ ${#found[@]} -eq 1 ]]; then
      WI_CTID=${found[0]}
      ok "Found WhatshIT in container $WI_CTID"
    else
      [[ ${#found[@]} -gt 1 ]] && printf 'Containers with WhatshIT: %s\n' "${found[*]}"
      ask WI_CTID "Which container has WhatshIT" ""
    fi
  fi
  is_number "$WI_CTID" || die "Not a valid container ID."
  pct config "$WI_CTID" >/dev/null 2>&1 || die "Container $WI_CTID does not exist."
  local st
  st=$(pct status "$WI_CTID" 2>/dev/null || true)
  if [[ $st != *running* ]]; then
    pct start "$WI_CTID"
    sleep 5
  fi
}

update_mode() {
  check_host
  TMP=$(mktemp -d)
  chmod 700 "$TMP"
  local force=()
  local a
  for a in "$@"; do
    case $a in
      --force) force=(--force) ;;
      *) die "Unknown option: $a" ;;
    esac
  done

  find_container

  step "Updating"
  write_payloads
  # Also update the update script itself in the container, so improvements in it come along.
  pct push "$WI_CTID" "$TMP/update.sh" /usr/local/bin/whatshit-update
  pct exec "$WI_CTID" -- chmod 755 /usr/local/bin/whatshit-update
  pct exec "$WI_CTID" -- whatshit-update "${force[@]}"
  FINISHED=1
}

# auto = update by itself every night, auto off = turn that off again
auto_mode() {
  check_host
  TMP=$(mktemp -d)
  chmod 700 "$TMP"
  find_container
  case "${1:-}" in
    on | '')
      write_payloads
      write_auto
      pct push "$WI_CTID" "$TMP/update.sh" /usr/local/bin/whatshit-update
      pct push "$WI_CTID" "$TMP/auto.sh" /usr/local/bin/whatshit-autoupdate
      pct push "$WI_CTID" "$TMP/auto.service" /etc/systemd/system/whatshit-autoupdate.service
      pct push "$WI_CTID" "$TMP/auto.timer" /etc/systemd/system/whatshit-autoupdate.timer
      pct exec "$WI_CTID" -- chmod 755 /usr/local/bin/whatshit-update /usr/local/bin/whatshit-autoupdate
      pct exec "$WI_CTID" -- systemctl daemon-reload
      pct exec "$WI_CTID" -- systemctl enable --now whatshit-autoupdate.timer
      ok "Container $WI_CTID updates itself every night around half past four" ;;
    off)
      pct exec "$WI_CTID" -- systemctl disable --now whatshit-autoupdate.timer
      ok "Updating automatically is off" ;;
    *) die "Choose on or off." ;;
  esac
  FINISHED=1
}

usage() {
  cat <<EOF
Usage:
  bash $SELF            new installation of WhatshIT in an LXC container
  bash $SELF update     update WhatshIT in the existing container (--force = reinstall)
  bash $SELF auto       let the container update itself every night (auto off = turn that off again)
EOF
}

case "${1:-install}" in
  install) install_mode ;;
  update) shift; update_mode "$@" ;;
  auto) shift; auto_mode "$@" ;;
  -h|--help|help) usage ;;
  *) usage; exit 1 ;;
esac
