#!/usr/bin/env bash
# ./run.sh [--bugs AV01,CO01|all] [--reset] [--now 2026-07-14]
set -euo pipefail
cd "$(dirname "$0")"
reset=0
while [ $# -gt 0 ]; do
  case $1 in
    --bugs) export STAYHAVEN_BUGS=$2; shift 2 ;;
    --now) export STAYHAVEN_NOW=$2; shift 2 ;;
    --reset) reset=1; shift ;;
    *) echo "usage: ./run.sh [--bugs AV01,CO01|all] [--reset] [--now YYYY-MM-DD]" >&2; exit 2 ;;
  esac
done
bundle config set --local path vendor/bundle >/dev/null
bundle check >/dev/null 2>&1 || bundle install --quiet
if [ $reset = 1 ]; then exec bundle exec ruby app/db.rb; fi
port=${PORT:-4401}
if command -v lsof >/dev/null && lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $port is already in use" >&2; exit 1; fi
PORT=$port APP_ENV=production exec bundle exec ruby app/app.rb
