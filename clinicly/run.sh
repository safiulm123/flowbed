#!/usr/bin/env bash
# ./run.sh [--bugs BK01,BL02|all] [--reset] [--now 2026-05-04]
set -euo pipefail
cd "$(dirname "$0")"
reset=0
while [ $# -gt 0 ]; do
  case $1 in
    --bugs) export CLINICLY_BUGS=$2; shift 2 ;;
    --now) export CLINICLY_NOW=$2; shift 2 ;;
    --reset) reset=1; shift ;;
    *) echo "usage: ./run.sh [--bugs BK01,BL02|all] [--reset] [--now YYYY-MM-DD]" >&2; exit 2 ;;
  esac
done
mkdir -p bin
if [ ! -x bin/clinicly ] || [ -n "$(find . -name '*.go' -newer bin/clinicly -o -path ./templates -newer bin/clinicly -o -name bugs.json -newer bin/clinicly | head -1)" ]; then
  go build -o bin/clinicly .
fi
if [ $reset = 1 ]; then exec bin/clinicly reset; fi
port=${PORT:-4301}
if command -v lsof >/dev/null && lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $port is already in use" >&2; exit 1; fi
PORT=$port exec bin/clinicly
