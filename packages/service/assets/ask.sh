#!/bin/sh
# 0v5rvi5w: hold a permission request for the dashboard. Never affects the session.
exec 2>/dev/null
payload=$(cat)
dir="${XDG_STATE_HOME:-$HOME/.local/state}/0v5rvi5w"
out=$(printf '%s' "$payload" | curl -s --connect-timeout 0.5 -m 86400 -w '\n%{http_code}' \
  -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:__PORT__/ask?ppid=$PPID" 2>/dev/null)
rc=$?
if [ "$rc" -eq 7 ]; then
  # Service not running: keep the event for later, as hook.sh does.
  umask 077
  mkdir -p "$dir" 2>/dev/null
  spool="$dir/spool.jsonl"
  # wc and plain date are portable; BSD stat has no -c and BSD date has no %N (macOS).
  size=$(wc -c < "$spool" 2>/dev/null | tr -dc 0-9)
  [ -n "$size" ] || size=0
  [ "$size" -ge 1048576 ] && printf '' > "$spool" 2>/dev/null
  now=$(date +%s%3N)
  case "$now" in ''|*[!0-9]*) now="$(date +%s)000" ;; esac
  printf '{"at":%s,"event":%s}\n' "$now" "$(printf '%s' "$payload" | tr -d '\n')" >> "$spool" 2>/dev/null
elif [ "$rc" -eq 0 ] && [ "$(printf '%s' "$out" | tail -n 1)" = 200 ]; then
  printf '%s' "$out" | sed '$d'
fi
exit 0
