#!/usr/bin/env bash
# ./start.sh         use this laptop
# ./start.sh usb     use an Android phone plugged in with USB debugging on
# ./start.sh wifi    use a phone on the same Wi-Fi
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
PORT="${PORT:-8765}"

case "${1:-laptop}" in
  laptop)
    (sleep 1; xdg-open "http://localhost:$PORT" >/dev/null 2>&1 || true) &
    exec python3 server.py --port "$PORT" ;;
  usb)
    adb get-state >/dev/null 2>&1 || { echo "No phone found. Plug it in and allow USB debugging."; exit 1; }
    adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
    echo "On the phone, open http://localhost:$PORT in Chrome."
    exec python3 server.py --port "$PORT" ;;
  wifi)
    exec python3 server.py --port "$PORT" --wifi ;;
  *)
    echo "Usage: ./start.sh [laptop|usb|wifi]"; exit 1 ;;
esac
