#!/usr/bin/env bash
# ./run.sh [--bugs AL01,PK02|all] [--reset] [--now 2026-09-07] [--selfcheck]
set -euo pipefail
cd "$(dirname "$0")"
mode=serve
while [ $# -gt 0 ]; do
  case $1 in
    --bugs) export STOCKYARD_BUGS=$2; shift 2 ;;
    --now) export STOCKYARD_NOW=$2; shift 2 ;;
    --reset) mode=reset; shift ;;
    --selfcheck) mode=selfcheck; shift ;;
    *) echo "usage: ./run.sh [--bugs AL01,PK02|all] [--reset] [--now YYYY-MM-DD] [--selfcheck]" >&2; exit 2 ;;
  esac
done
jar=lib/sqlite-jdbc-3.47.1.0.jar
if [ ! -f $jar ]; then
  mkdir -p lib && curl -sSfL -o $jar https://repo1.maven.org/maven2/org/xerial/sqlite-jdbc/3.47.1.0/sqlite-jdbc-3.47.1.0.jar
fi
if [ ! -f build/Stockyard.class ] || [ -n "$(find src -newer build/Stockyard.class | head -1)" ]; then
  rm -rf build && javac -d build -cp $jar src/*.java
fi
java_run() { exec java --enable-native-access=ALL-UNNAMED -cp build:$jar Stockyard "$@"; }
case $mode in
  reset) java_run reset ;;
  selfcheck) java_run selfcheck ;;
esac
port=${PORT:-4501}
if command -v lsof >/dev/null && lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $port is already in use" >&2; exit 1; fi
PORT=$port java_run
