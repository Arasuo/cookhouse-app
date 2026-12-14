#!/usr/bin/env bash
set -e
unset CDPATH
cd "$(dirname "$0")"
if [[ ! -t 0 || ! -t 2 ]]; then exec /bin/bash ./cookhouse-desktop "$@"; fi

# Finder may close Terminal immediately on exit. Leave startup errors visible.
/bin/bash ./cookhouse-desktop "$@" || {
  status=$?
  if [[ "$status" -lt 128 ]]; then
    read -r -p "Press Return to close this window." || true
  fi
  exit "$status"
}
