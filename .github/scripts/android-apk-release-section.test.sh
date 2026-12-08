#!/usr/bin/env bash
# Local harness for android-apk-release-section.sh (+ upsert --local smoke).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="$ROOT/.github/scripts/android-apk-release-section.sh"
UPSERT="$ROOT/.github/scripts/upsert-release-section.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Empty APK name must fail closed.
if "$BUILD" "v0.2.4" "sthuck/sms-gateway" "" "$TMP/empty.md" 2>"$TMP/empty.err"; then
  fail "expected non-zero exit for empty apk-name"
fi
grep -q "APK asset name resolved empty" "$TMP/empty.err" || fail "missing empty-name error message"

# Valid name produces a download link with the real filename.
"$BUILD" "v0.2.4" "sthuck/sms-gateway" "sms-gateway-0.2.4-prod-release.apk" "$TMP/ok.md"
grep -F 'sms-gateway-0.2.4-prod-release.apk' "$TMP/ok.md" >/dev/null || fail "missing apk name"
grep -F '](https://github.com/sthuck/sms-gateway/releases/download/v0.2.4/sms-gateway-0.2.4-prod-release.apk)' \
  "$TMP/ok.md" >/dev/null || fail "missing download link"

# Upsert --local keeps the linked asset line (no blank backticks).
printf '' >"$TMP/body.in"
"$UPSERT" --local android-apk "$TMP/ok.md" "$TMP/body.in" "$TMP/body.out"
grep -F 'Asset: [`sms-gateway-0.2.4-prod-release.apk`](https://github.com/sthuck/sms-gateway/releases/download/v0.2.4/sms-gateway-0.2.4-prod-release.apk)' \
  "$TMP/body.out" >/dev/null || fail "upserted body missing linked asset"
if grep -F 'Asset: ``' "$TMP/body.out" >/dev/null; then
  fail "upserted body still has blank Asset backticks"
fi

echo "ok: android-apk-release-section tests passed"
