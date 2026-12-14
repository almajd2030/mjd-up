#!/bin/bash
# One entry point: provision an admin if the data directory has none, start the server, run both
# suites, stop the server. Everything synthetic, nothing leaves this machine.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ -n "$WISAAL_DATA" ]; then
  DATA="$WISAAL_DATA"; CLEAN=0
else
  DATA="$(mktemp -d)"; CLEAN=1          # a fresh sandbox per run, so old test accounts never leak in
fi
PORT="${PORT:-8791}"
mkdir -p "$DATA"
needs_provision=$(node -e "
const fs=require('fs');
const f='$DATA/db.json';
const db=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{users:{}};
process.stdout.write(Object.values(db.users||{}).some(u=>u.isAdmin)?'no':'yes');
")
if [ "$needs_provision" = "yes" ]; then
  node tools/provision-admin.js --data "$DATA" --phone +201000000099 --name "Admin" --password adminpass123
fi
WISAAL_DATA="$DATA" WISAAL_TLS=0 PORT=$PORT node server/index.js > "$DATA/server.log" 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null; [ "$CLEAN" = "1" ] && rm -rf "$DATA"' EXIT
sleep 1.5
node tests/crypto.js
node tests/bootstrap.js
WISAAL_DATA="$DATA" BASE="http://127.0.0.1:$PORT" node tests/e2e.js
node tests/security.js
