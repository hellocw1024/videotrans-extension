#!/usr/bin/env bash
# package-cws.sh — Build a clean Chrome Web Store submission ZIP (manifest.json at ZIP root)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(python3 -c 'import json; print(json.load(open("manifest.json", encoding="utf-8"))["version"])')"
OUT_DIR="$ROOT_DIR/dist"
OUT_ZIP="$OUT_DIR/videotrans-cws-v${VERSION}.zip"

mkdir -p "$OUT_DIR"
rm -f "$OUT_ZIP"

zip -r "$OUT_ZIP" \
  manifest.json \
  background.js \
  content.js \
  content.css \
  injected.js \
  popup.html \
  popup.js \
  popup.css \
  offscreen.html \
  offscreen.js \
  tinyasr-engine.js \
  tinyasr-worker.js \
  vendor/tinyasr \
  icons/icon16.png \
  icons/icon48.png \
  icons/icon128.png \
  -x "*.DS_Store"

echo ""
echo "==> CWS package ready: $OUT_ZIP ($(du -h "$OUT_ZIP" | awk '{print $1}'))"
unzip -l "$OUT_ZIP"
