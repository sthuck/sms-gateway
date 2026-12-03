#!/usr/bin/env bash
# Idempotently upsert a marker-delimited section in a GitHub Release body.
#
# Usage (live):
#   upsert-release-section.sh <tag> <marker-name> <content-file>
#
# Usage (local / tests — no gh):
#   upsert-release-section.sh --local <marker-name> <content-file> <body-in> <body-out>
#
# Markers are <!-- <marker-name> --> … <!-- /<marker-name> -->.
# Content is read from a file so arbitrary body text never needs shell escaping.
# Live mode re-reads the release body before each edit (concurrent workflow safe)
# and retries a few times until the section verifies.

set -euo pipefail

upsert_section() {
  local marker="$1"
  local content_file="$2"
  local body_in="$3"
  local body_out="$4"

  python3 - "$marker" "$content_file" "$body_in" "$body_out" <<'PY'
import pathlib
import re
import sys

marker, content_file, body_in, body_out = sys.argv[1:5]
start = f"<!-- {marker} -->"
end = f"<!-- /{marker} -->"
content = pathlib.Path(content_file).read_text(encoding="utf-8").rstrip("\n")
section = f"{start}\n{content}\n{end}"
body = pathlib.Path(body_in).read_text(encoding="utf-8")

pattern = re.compile(re.escape(start) + r".*?" + re.escape(end), re.DOTALL)
if pattern.search(body):
    new_body = pattern.sub(lambda _m: section, body, count=1)
else:
    if body and not body.endswith("\n"):
        body += "\n"
    if body.strip():
        body += "\n"
    new_body = body + section + "\n"

pathlib.Path(body_out).write_text(new_body, encoding="utf-8")
PY
}

section_present() {
  local marker="$1"
  local body_file="$2"
  python3 - "$marker" "$body_file" <<'PY'
import pathlib
import re
import sys

marker, body_file = sys.argv[1:3]
start = f"<!-- {marker} -->"
end = f"<!-- /{marker} -->"
body = pathlib.Path(body_file).read_text(encoding="utf-8")
pattern = re.compile(re.escape(start) + r".*?" + re.escape(end), re.DOTALL)
sys.exit(0 if pattern.search(body) else 1)
PY
}

if [ "${1:-}" = "--local" ]; then
  if [ "$#" -ne 5 ]; then
    echo "Usage: $0 --local <marker-name> <content-file> <body-in> <body-out>" >&2
    exit 2
  fi
  upsert_section "$2" "$3" "$4" "$5"
  exit 0
fi

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <tag> <marker-name> <content-file>" >&2
  echo "   or: $0 --local <marker-name> <content-file> <body-in> <body-out>" >&2
  exit 2
fi

TAG="$1"
MARKER="$2"
CONTENT_FILE="$3"

if [ -z "${GH_TOKEN:-}" ]; then
  echo "GH_TOKEN is required" >&2
  exit 1
fi
if [ -z "${GITHUB_REPOSITORY:-}" ]; then
  echo "GITHUB_REPOSITORY is required" >&2
  exit 1
fi
if [ ! -f "$CONTENT_FILE" ]; then
  echo "Content file not found: $CONTENT_FILE" >&2
  exit 1
fi

REPO_ARGS=(--repo "$GITHUB_REPOSITORY")
MAX_ATTEMPTS="${UPSERT_MAX_ATTEMPTS:-5}"
SLEEP_SECS="${UPSERT_RETRY_SLEEP_SECS:-2}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
BODY_IN="$TMP_DIR/body.in"
BODY_OUT="$TMP_DIR/body.out"
VERIFY="$TMP_DIR/body.verify"

attempt=1
while [ "$attempt" -le "$MAX_ATTEMPTS" ]; do
  # Empty body → empty string (jq -r prints empty line / null as empty).
  gh release view "$TAG" "${REPO_ARGS[@]}" --json body -q .body >"$BODY_IN" || {
    echo "Failed to read release body for $TAG (attempt $attempt)" >&2
    sleep "$SLEEP_SECS"
    attempt=$((attempt + 1))
    continue
  }

  upsert_section "$MARKER" "$CONTENT_FILE" "$BODY_IN" "$BODY_OUT"

  if gh release edit "$TAG" "${REPO_ARGS[@]}" --notes-file "$BODY_OUT"; then
    # Brief pause then re-read so a concurrent writer that raced our edit is
    # more likely to have landed before we claim success.
    sleep "$SLEEP_SECS"
    gh release view "$TAG" "${REPO_ARGS[@]}" --json body -q .body >"$VERIFY" || true
    if section_present "$MARKER" "$VERIFY" && python3 - "$MARKER" "$CONTENT_FILE" "$VERIFY" <<'PY'
import pathlib
import re
import sys

marker, content_file, body_file = sys.argv[1:4]
start = f"<!-- {marker} -->"
end = f"<!-- /{marker} -->"
content = pathlib.Path(content_file).read_text(encoding="utf-8").rstrip("\n")
body = pathlib.Path(body_file).read_text(encoding="utf-8")
pattern = re.compile(re.escape(start) + r"(.*?)" + re.escape(end), re.DOTALL)
m = pattern.search(body)
sys.exit(0 if m and m.group(1).strip() == content else 1)
PY
    then
      echo "Upserted <!-- ${MARKER} --> on release $TAG (attempt $attempt)"
      exit 0
    fi
    echo "Release body edit did not stick for marker ${MARKER} (attempt $attempt); retrying" >&2
  else
    echo "gh release edit failed for $TAG (attempt $attempt); retrying" >&2
  fi

  sleep "$SLEEP_SECS"
  attempt=$((attempt + 1))
done

echo "Failed to upsert <!-- ${MARKER} --> on release $TAG after $MAX_ATTEMPTS attempts" >&2
exit 1
