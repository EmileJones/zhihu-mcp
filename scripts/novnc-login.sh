#!/usr/bin/env bash
set -euo pipefail

export DISPLAY=:99
desktop_pids=()
login_pid=

cleanup() {
  if [[ -n "$login_pid" ]]; then
    kill "$login_pid" 2>/dev/null || true
    wait "$login_pid" 2>/dev/null || true
  fi
  for pid in "${desktop_pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait "${desktop_pids[@]}" 2>/dev/null || true
}

wait_until_ready() {
  local name=$1 pid=$2
  shift 2
  for (( attempt = 0; attempt < 100; attempt++ )); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 0.1
  done
  printf '%s failed to start.\n' "$name" >&2
  return 1
}

port_open() {
  : >"/dev/tcp/127.0.0.1/$1"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

Xvfb "$DISPLAY" -screen 0 1280x900x24 -nolisten tcp &
desktop_pids+=("$!")
wait_until_ready Xvfb "$!" xdpyinfo -display "$DISPLAY"

x11vnc -display "$DISPLAY" -localhost -rfbport 5900 -forever -nopw -quiet &
desktop_pids+=("$!")
wait_until_ready x11vnc "$!" port_open 5900

websockify --web /usr/share/novnc 6080 127.0.0.1:5900 &
desktop_pids+=("$!")
wait_until_ready websockify "$!" port_open 6080

printf '%s\n' 'noVNC is ready at http://127.0.0.1:6080/vnc.html'
node /app/dist/index.js login --browser &
login_pid=$!

status=0
wait -n -p exited_pid "$login_pid" "${desktop_pids[@]}" || status=$?
if [[ "${exited_pid:-}" == "$login_pid" ]]; then
  login_pid=
  exit "$status"
fi
printf '%s\n' 'The noVNC desktop stopped before login completed.' >&2
exit 1
