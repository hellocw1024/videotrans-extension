#!/usr/bin/env bash
# manage-local-services.sh — 管理 VideoTrans 本机 Index-Translate 2B (8000) 与 NeuTTS (8766) 开机自启后台服务
set -euo pipefail

CMD="${1:-status}"
UID_NUM="$(id -u)"
AGENTS=(
  "com.videotrans.index-translate"
  "com.videotrans.neutts"
)

case "$CMD" in
  status)
    for label in "${AGENTS[@]}"; do
      echo "=== $label ==="
      launchctl print "gui/${UID_NUM}/${label}" 2>/dev/null | grep -E "state =|pid =|last exit code" || echo "not loaded"
    done
    echo "=== Health Checks ==="
    curl -sS --max-time 2 http://127.0.0.1:8000/v1/models >/dev/null 2>&1 && echo "Index-Translate 2B (8000): OK" || echo "Index-Translate 2B (8000): DOWN"
    curl -sS --max-time 2 http://127.0.0.1:8766/health 2>/dev/null && echo "" || echo "NeuTTS (8766): DOWN"
    ;;
  start)
    for label in "${AGENTS[@]}"; do
      plist="$HOME/Library/LaunchAgents/${label}.plist"
      launchctl bootout "gui/${UID_NUM}/${label}" 2>/dev/null || true
      launchctl bootstrap "gui/${UID_NUM}" "$plist"
    done
    echo "Started both VideoTrans local services."
    ;;
  stop)
    for label in "${AGENTS[@]}"; do
      launchctl bootout "gui/${UID_NUM}/${label}" 2>/dev/null || true
    done
    echo "Stopped both VideoTrans local services."
    ;;
  restart)
    "$0" stop
    sleep 1
    "$0" start
    ;;
  *)
    echo "Usage: $0 {status|start|stop|restart}"
    exit 1
    ;;
esac
