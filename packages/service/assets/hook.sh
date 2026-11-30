#!/bin/sh
# 0v5rvi5w: forward a Claude Code hook event to the local service. Never affects the session.
exec 2>/dev/null
payload=$(cat)
dir="${XDG_STATE_HOME:-$HOME/.local/state}/0v5rvi5w"
printf '%s' "$payload" | curl -s --fail -o /dev/null -m 0.5 -H 'Content-Type: application/json' \
  --data-binary @- "http://127.0.0.1:__PORT__/hook?ppid=$PPID" 2>/dev/null || {
  umask 077
  mkdir -p "$dir" 2>/dev/null
  spool="$dir/spool.jsonl"
  size=$(stat -c %s "$spool" 2>/dev/null || echo 0)
  # At the cap, drop the old events and keep the newest.
  [ "$size" -ge 1048576 ] && printf '' > "$spool" 2>/dev/null
  printf '{"at":%s,"event":%s}\n' "$(date +%s%3N)" "$(printf '%s' "$payload" | tr -d '\n')" >> "$spool" 2>/dev/null
}
exit 0
