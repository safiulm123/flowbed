#!/usr/bin/env bash
# ./run.sh [--bugs EN01,QZ02|all] [--reset] [--now 2026-03-10]
set -euo pipefail
cd "$(dirname "$0")"
reset=0
while [ $# -gt 0 ]; do
  case $1 in
    --bugs) export COURSEWAY_BUGS=$2; shift 2 ;;
    --now) export COURSEWAY_NOW=$2; shift 2 ;;
    --reset) reset=1; shift ;;
    *) echo "usage: ./run.sh [--bugs EN01,QZ02|all] [--reset] [--now YYYY-MM-DD]" >&2; exit 2 ;;
  esac
done
if [ ! -x .venv/bin/python ]; then python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt; fi
if [ $reset = 1 ]; then .venv/bin/python app/db.py; exit 0; fi
port=${PORT:-4201}
if command -v lsof >/dev/null && lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $port is already in use" >&2; exit 1; fi
cd app && PORT=$port exec ../.venv/bin/python app.py
