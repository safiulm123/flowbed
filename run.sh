#!/usr/bin/env bash
# ./run.sh <php|nextjs|python|all> [--bugs L01,P03|all] [--reset]
set -euo pipefail
cd "$(dirname "$0")"
PHP_PORT=${PHP_PORT:-4101}

usage() { echo "usage: ./run.sh <php|nextjs|python|all> [--bugs L01,P03|all] [--reset]" >&2; exit 2; }
[ $# -ge 1 ] || usage
impl=$1; shift
reset=0
while [ $# -gt 0 ]; do
  case $1 in
    --bugs) [ $# -ge 2 ] || usage; export FLOWBED_BUGS=$2; shift 2 ;;
    --reset) reset=1; shift ;;
    *) usage ;;
  esac
done
case $impl in php|nextjs|python) list=$impl ;; all) list="php nextjs python" ;; *) usage ;; esac

prepare() {
  case $1 in
    python)
      if [ ! -x python/.venv/bin/python ]; then
        py=$(command -v python3.13 || command -v python3.12 || command -v python3.11 || command -v python3)
        "$py" -m venv python/.venv && python/.venv/bin/pip install -q -r python/requirements.txt
      fi ;;
    nextjs)
      [ -d nextjs/node_modules ] || (cd nextjs && npm install --silent)
      [ -f nextjs/.next/BUILD_ID ] || (cd nextjs && npm run build) ;;
  esac
}

reset_one() {
  case $1 in
    php) php php/reset.php ;;
    nextjs) node nextjs/reset.mjs ;;
    python) python/.venv/bin/python python/db.py ;;
  esac
}

serve() {
  case $1 in
    php)
      echo "FlowBed (php) on http://localhost:$PHP_PORT  bugs: ${FLOWBED_BUGS:-none}  truth token: ${FLOWBED_TRUTH_TOKEN:-flowbed-truth}"
      cd php && exec php -S 0.0.0.0:$PHP_PORT -t public public/index.php ;;
    nextjs)
      echo "FlowBed (nextjs) on http://localhost:4102"
      cd nextjs && exec node node_modules/next/dist/bin/next start -p 4102 ;;
    python)
      cd python && PORT=4103 exec .venv/bin/python app.py ;;
  esac
}

for i in $list; do prepare "$i"; done
if [ $reset = 1 ]; then
  for i in $list; do reset_one "$i"; done
  exit 0
fi
# A busy port would silently send the tester to some other app, so refuse to start.
for i in $list; do
  case $i in php) port=$PHP_PORT ;; nextjs) port=4102 ;; python) port=4103 ;; esac
  if command -v lsof >/dev/null && lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port ($i) is already in use:" >&2
    lsof -nP -iTCP:$port -sTCP:LISTEN >&2
    exit 1
  fi
done
if [ "$impl" = all ]; then
  pids=()
  trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT INT TERM
  for i in $list; do ( serve "$i" ) & pids+=($!); done
  wait
else
  serve "$impl"
fi
