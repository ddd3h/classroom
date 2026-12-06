#!/bin/bash
# Google Classroom automation driver launcher (legacy / fallback).
# Copies a dedicated Firefox profile into ./ff-profile, then starts driver.js
# (Firefox via puppeteer-core BiDi + HTTP eval server on 127.0.0.1:8765).
#
# Required:
#   FIREFOX_PROFILE=/path/to/firefox/profile
# Optional:
#   FIREFOX_BIN=/path/to/firefox
set -euo pipefail
cd "$(dirname "$0")"

: "${FIREFOX_PROFILE:?FIREFOX_PROFILE を設定してください（例: \"$HOME/Library/Application Support/Firefox/Profiles/xxxx.default-release\"）}"

# Already running and responding? Then reuse it.
if curl -s --max-time 3 -X POST localhost:8765 --data 'return "alive"' | grep -q '"ok": *true'; then
  echo "DRIVER_READY (already running)"
  exit 0
fi

pkill -f "classroom-bot/driver.js" 2>/dev/null || true
sleep 1

# Seed the automation profile only on first run — afterwards it keeps its own
# session so we never depend on the live profile's cookie state again.
if [ ! -d ff-profile ]; then
  rsync -a \
    --exclude cache2 --exclude startupCache --exclude shader-cache \
    --exclude .parentlock --exclude lock \
    "$FIREFOX_PROFILE/" ff-profile/
  # cookies.sqlite may have unflushed WAL while Firefox is running; try a
  # consistent snapshot via the sqlite backup API (fails while Firefox holds
  # its exclusive lock — then the raw rsync copy above is used as-is).
  if sqlite3 "$FIREFOX_PROFILE/cookies.sqlite" ".backup 'ff-profile/cookies.sqlite.bak'" 2>/dev/null; then
    mv ff-profile/cookies.sqlite.bak ff-profile/cookies.sqlite
    rm -f ff-profile/cookies.sqlite-wal ff-profile/cookies.sqlite-shm
  else
    rm -f ff-profile/cookies.sqlite.bak
  fi
fi

[ -d node_modules/puppeteer-core ] || npm install puppeteer-core --no-fund --no-audit

nohup node "$(pwd)/driver.js" > driver.log 2>&1 &

for _ in $(seq 1 30); do
  if grep -q DRIVER_READY driver.log 2>/dev/null; then
    echo "DRIVER_READY"
    exit 0
  fi
  sleep 1
done

echo "FAILED"
tail -20 driver.log
exit 1
