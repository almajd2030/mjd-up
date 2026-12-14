#!/usr/bin/env bash
# Build the handoff zip: source, tests and docs, never keys, certificates, runtime data or screenshots.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-/downloads/wisaal-handoff.zip}"
rm -f "$OUT"
zip -r -q "$OUT" . \
  -x 'build/*' 'data/*' 'node_modules/*' 'tests/tmp-*' 'tests/shots/*' \
     '*.pem' '*.key' '*.p12' '*.jks' '*.keystore' '*.apk' '.git/*' \
     'tests/e2e-results.json' 'tests/security-results.json' '*.log'
echo "wrote $OUT ($(du -h "$OUT" | cut -f1), $(unzip -l "$OUT" | tail -1 | awk '{print $2}') files)"
