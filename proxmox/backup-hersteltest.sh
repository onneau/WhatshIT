#!/usr/bin/env bash
#
# Restore test for backups on Proxmox
# ====================================
# Really restores the newest backup of every container, starts it, checks that it comes up well and throws the copy away again.
# Your own containers keep running and are not touched. Run this on the Proxmox host itself, as root.
#
#   bash backup-hersteltest.sh              test all containers
#   bash backup-hersteltest.sh 105          only container 105 (more numbers are fine too)
#   bash backup-hersteltest.sh auto         every Sunday morning by itself, with a mail as report
#   bash backup-hersteltest.sh auto off     switch that off again
#
# How it stays safe:
#  - the copy gets a free number from 990 and the name hersteltest-NUMBER; only what has that name is removed again
#  - the copy gets no network, no linked folders of the host (such as your films) and no devices; so it cannot change anything in
#    your real environment and does not get in the way
#  - there is only one copy at a time, and only if there is enough room

set -Eeuo pipefail
export LC_ALL=C

MAX_DAYS="${HT_MAX_DAYS:-8}"           # an older backup counts as failed
WAIT="${HT_WAIT:-180}"                 # a container gets this many seconds to come up
FIRST_ID="${HT_FIRST_ID:-990}"         # the first number that is tried for the copy
STORAGE="${HT_STORAGE:-}"              # storage for the copy (empty = the same as the real container)
CONF_DIR="${HT_CONF_DIR:-/etc/pve/lxc}"
TARGET="${HT_TARGET:-/usr/local/sbin/backup-hersteltest}"
UNITS="${HT_UNITS:-/etc/systemd/system}"
LOCK="${HT_LOCK:-/run/backup-hersteltest.lock}"

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[[ ${HT_NOROOT:-} == 1 || $(id -u) == 0 ]] || die "run this as root on the Proxmox host"
command -v pct >/dev/null || die "pct not found: this belongs on the Proxmox host, not in a container"

if [[ ${1:-} == auto ]]; then
  if [[ ${2:-} == uit || ${2:-} == off ]]; then
    systemctl disable --now backup-hersteltest.timer 2>/dev/null || true
    rm -f "$UNITS/backup-hersteltest.timer" "$UNITS/backup-hersteltest.service" "$TARGET"
    systemctl daemon-reload
    say "The weekly restore test is off."
    exit 0
  fi
  [[ -f $0 ]] || die "save the script as a file first"
  [[ $(readlink -f "$0") == "$(readlink -f "$TARGET")" ]] || install -m 755 "$0" "$TARGET"
  cat > "$UNITS/backup-hersteltest.service" <<UNIT
[Unit]
Description=Restore test of the backups
After=pve-guests.service
[Service]
Type=oneshot
Environment=HT_MAIL=1
ExecStart=$TARGET
Nice=15
IOSchedulingClass=idle
TimeoutStartSec=6h
UNIT
  cat > "$UNITS/backup-hersteltest.timer" <<UNIT
[Unit]
Description=Test the backups every Sunday
[Timer]
OnCalendar=Sun *-*-* 06:00:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now backup-hersteltest.timer
  say "Done. Every Sunday at 06:00 the backups are tested. The report comes by mail and is in: journalctl -u backup-hersteltest"
  exit 0
fi

exec 9>"$LOCK"
flock -n 9 || die "a restore test is already running"

COPY=''     # number of the copy that is there now
WORK=$(mktemp -d)

# Removes the copy, and nothing else: the name has to match.
drop() {
  [[ -n $COPY ]] || return 0
  local id=$COPY cfg
  cfg=$(pct config "$id" 2>/dev/null || true)
  if grep -qx "hostname: hersteltest-$id" <<<"$cfg"; then
    pct stop "$id" >/dev/null 2>&1 || true
    pct destroy "$id" >/dev/null 2>&1 || { say "NOTE: copy $id could not be removed. Do it yourself with: pct destroy $id"; return 0; }
  elif pct status "$id" >/dev/null 2>&1; then
    say "NOTE: container $id was only partly restored and stays. Look at it with: pct config $id"
  fi
  COPY=''
}
trap 'drop; rm -rf "$WORK"' EXIT
trap 'exit 130' INT TERM

# All backups of containers: number, time (yyyymmddhhmmss), size in bytes, name on the storage.
list_backups() {
  local st
  pvesm status --content backup 2>/dev/null | awk 'NR > 1 && $3 == "active" { print $1 }' | while read -r st; do
    pvesm list "$st" --content backup 2>/dev/null | awk 'NR > 1 { print $1, $4 }' || true
  done | while read -r vol size; do
    if [[ $vol =~ vzdump-lxc-([0-9]+)-([0-9]{4})_([0-9]{2})_([0-9]{2})-([0-9]{2})_([0-9]{2})_([0-9]{2})\. ]] \
      || [[ $vol =~ backup/ct/([0-9]+)/([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z ]]; then
      echo "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}${BASH_REMATCH[3]}${BASH_REMATCH[4]}${BASH_REMATCH[5]}${BASH_REMATCH[6]}${BASH_REMATCH[7]} $size $vol"
    fi
  done
}

free_id() {
  local id
  for ((id = FIRST_ID; id < FIRST_ID + 200; id++)); do
    if ! pct status "$id" >/dev/null 2>&1 && ! { command -v qm >/dev/null && qm status "$id" >/dev/null 2>&1; }; then echo "$id"; return 0; fi
  done
  return 1
}

# Takes away everything with which the copy can touch something outside. Links to a folder of the host start with a /.
isolate() {
  local file="$CONF_DIR/$1.conf"
  awk '
    /^\[/ { exit }
    /^(net|dev|unused)[0-9]+:/ { next }
    /^mp[0-9]+: *\// { next }
    /^mp[0-9]+: *volume=\// { next }
    /^lxc[.]/ { next }
    /^(onboot|startup|hookscript|protection):/ { next }
    { print }' "$file" > "$WORK/conf"
  cat "$WORK/conf" > "$file"
  ! grep -Eq '^(net|dev)[0-9]+:|^mp[0-9]+: *(volume=)?/|^lxc[.]' "$file"
}

WHY=''      # why it failed, or a note if it went well
test_one() {
  local id=$1 line stamp size vol days conf store free t0 state failed
  WHY=''
  line=$(awk -v id="$id" '$1 == id' "$WORK/backups" | sort -k2,2n | tail -n 1)
  [[ -n $line ]] || { WHY="there is no backup"; return 1; }
  read -r _ stamp size vol <<< "$line"
  days=$(( ($(date +%s) - $(date -d "${stamp:0:8} ${stamp:8:2}:${stamp:10:2}:${stamp:12:2}" +%s)) / 86400 ))
  ((days <= MAX_DAYS)) || { WHY="the newest backup is $days days old"; return 1; }
  conf=$(pvesm extractconfig "$vol" 2>"$WORK/err") || { WHY="the backup cannot be read: $(tail -n 1 "$WORK/err")"; return 1; }
  store=${STORAGE:-$(sed -n 's/^rootfs: *\(volume=\)\{0,1\}\([^:]*\):.*/\2/p' <<< "$conf" | head -n 1)}
  # Unpacked, a backup is roughly three times as big. pvesm gives the free space in kB.
  free=$(pvesm status --storage "$store" 2>/dev/null | awk 'NR == 2 { print $6 }')
  [[ $free =~ ^[0-9]+$ ]] || { WHY="storage $store cannot be reached"; return 1; }
  ((free * 1024 > size * 3)) || { WHY="not enough room on $store to test"; return 1; }
  COPY=$(free_id) || { COPY=''; WHY="no free number for the copy"; return 1; }
  t0=$SECONDS
  if ! pct restore "$COPY" "$vol" --storage "$store" --hostname "hersteltest-$COPY" --unique 1 --start 0 > "$WORK/log" 2>&1; then
    WHY="restoring failed: $(grep -v '^$' "$WORK/log" | tail -n 1)"; return 1
  fi
  isolate "$COPY" || { WHY="the copy could not be cut loose and was therefore not started"; return 1; }
  pct start "$COPY" > "$WORK/log" 2>&1 || { WHY="starting failed: $(tail -n 1 "$WORK/log")"; return 1; }
  # Wait until everything has started. "degraded" is good enough: without network and linked folders not every service works.
  state=''
  for ((t = 0; t < WAIT; t += 3)); do
    if ! pct exec "$COPY" -- sh -c 'command -v systemctl' >/dev/null 2>&1; then
      if pct exec "$COPY" -- true >/dev/null 2>&1; then state=running; break; fi # no systemd, such as Alpine
    else
      state=$(pct exec "$COPY" -- systemctl is-system-running 2>/dev/null | tail -n 1) || true
      [[ $state == running || $state == degraded ]] && break
    fi
    sleep "${HT_STEP:-3}"
  done
  [[ $state == running || $state == degraded ]] || { WHY="did not come up within $WAIT seconds (${state:-no answer})"; return 1; }
  # If WhatshIT is in it, that has to run too.
  if pct exec "$COPY" -- test -f /etc/systemd/system/whatshit.service >/dev/null 2>&1; then
    for t in 1 2 3 4 5 6 7 8 9 10; do
      if pct exec "$COPY" -- systemctl is-active --quiet whatshit >/dev/null 2>&1; then failed=''; break; fi
      failed=1; sleep "${HT_STEP:-3}"
    done
    [[ -z $failed ]] || { WHY="the container starts, but WhatshIT does not"; return 1; }
  fi
  failed=$(pct exec "$COPY" -- systemctl --failed --no-legend --plain 2>/dev/null | awk '{ print $1 }' | head -n 5 | paste -sd ' ') || true
  WHY="backup of $days days old, tested in $(( (SECONDS - t0 + 59) / 60 )) min${failed:+; not started without network and folders: $failed}"
}

list_backups > "$WORK/backups"
if (($#)); then IDS=("$@"); else mapfile -t IDS < <(pct list | awk 'NR > 1 { print $1 }'); fi
bad=0
report=''
for id in "${IDS[@]}"; do
  [[ $id =~ ^[0-9]+$ ]] || die "unknown command: $id"
  name=$(pct config "$id" 2>/dev/null | sed -n 's/^hostname: //p')
  [[ $name == hersteltest-* ]] && continue
  say "Container $id ${name:+($name) }is being tested ..."
  if test_one "$id"; then line="GOOD      $id ${name}: $WHY"; else line="FAILED    $id ${name}: $WHY"; bad=$((bad + 1)); fi
  drop
  say "$line"
  report+="$line"$'\n'
done
if ((bad)); then title="Backup test: $bad failed"; else title="Backup test: everything can be restored"; fi
say "$title"
if [[ ${HT_MAIL:-} == 1 ]] && command -v sendmail >/dev/null; then
  printf 'To: root\nSubject: %s (%s)\nContent-Type: text/plain; charset=UTF-8\n\n%s\n' "$title" "$(hostname)" "$report" | sendmail root || say "The mail could not be sent."
fi
((bad == 0))
