#!/usr/bin/env bash
# Idempotently upsert a marker-delimited section in a GitHub Release body.
#
# Usage (live):
#   upsert-release-section.sh <tag> <marker-name> <content-file>
#
# Usage (local / tests — no gh):
#   upsert-release-section.sh --local <marker-name> <content-file> <body-in> <body-out>
#
# Usage (local retry loop against a file-backed "remote"):
#   upsert-release-section.sh --local-remote <marker-name> <content-file> <remote-body-file>
#
# Markers are <!-- <marker-name> --> … <!-- /<marker-name> -->.
# Content is read from a file so arbitrary body text never needs shell escaping.
#
# Live / --local-remote mode: read → upsert → write → sleep → re-read → verify
# that (1) our section content is exact and (2) every other marker section that
# was present in the pre-write body is still present with the same content.
# On failure, retry with jitter (bounded). Exits non-zero if still failing so a
# lost section turns the job red.

set -euo pipefail

# Known release-body markers used by the release workflows. Used only to
# discover "other" sections that must survive an upsert.
KNOWN_MARKERS=(ghcr-image ghcr-chart android-apk)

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

# Verify: own section exact + every other marker section from BODY_IN still
# present with identical inner content in BODY_AFTER.
verify_upsert() {
  local marker="$1"
  local content_file="$2"
  local body_before="$3"
  local body_after="$4"

  python3 - "$marker" "$content_file" "$body_before" "$body_after" "${KNOWN_MARKERS[@]}" <<'PY'
import pathlib
import re
import sys

marker = sys.argv[1]
content_file = sys.argv[2]
body_before_path = sys.argv[3]
body_after_path = sys.argv[4]
known = sys.argv[5:]

content = pathlib.Path(content_file).read_text(encoding="utf-8").rstrip("\n")
before = pathlib.Path(body_before_path).read_text(encoding="utf-8")
after = pathlib.Path(body_after_path).read_text(encoding="utf-8")

def section_re(name: str) -> re.Pattern[str]:
    start = re.escape(f"<!-- {name} -->")
    end = re.escape(f"<!-- /{name} -->")
    return re.compile(start + r"(.*?)" + end, re.DOTALL)

own = section_re(marker).search(after)
if not own or own.group(1).strip() != content:
    sys.stderr.write(f"verify failed: own section <!-- {marker} --> missing or content mismatch\n")
    sys.exit(1)

for name in known:
    if name == marker:
        continue
    m_before = section_re(name).search(before)
    if not m_before:
        continue
    m_after = section_re(name).search(after)
    if not m_after:
        sys.stderr.write(
            f"verify failed: pre-existing section <!-- {name} --> missing after write\n"
        )
        sys.exit(1)
    if m_before.group(1) != m_after.group(1):
        sys.stderr.write(
            f"verify failed: pre-existing section <!-- {name} --> content changed\n"
        )
        sys.exit(1)

sys.exit(0)
PY
}

sleep_jitter() {
  local base="${1:-2}"
  # base + 0..base seconds of jitter (python for portability).
  python3 - "$base" <<'PY'
import random
import sys
import time

base = float(sys.argv[1])
time.sleep(base + random.uniform(0, base))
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

# File-backed remote for local race / retry tests (no gh).
if [ "${1:-}" = "--local-remote" ]; then
  if [ "$#" -ne 4 ]; then
    echo "Usage: $0 --local-remote <marker-name> <content-file> <remote-body-file>" >&2
    exit 2
  fi
  MARKER="$2"
  CONTENT_FILE="$3"
  REMOTE="$4"
  MAX_ATTEMPTS="${UPSERT_MAX_ATTEMPTS:-5}"
  SLEEP_SECS="${UPSERT_RETRY_SLEEP_SECS:-0}"

  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  BODY_IN="$TMP_DIR/body.in"
  BODY_OUT="$TMP_DIR/body.out"
  VERIFY="$TMP_DIR/body.verify"

  # Optional hook: run after first read, before first write (tests inject races).
  # UPSERT_RACE_HOOK is a shell command/script path.
  race_hook_done=0

  attempt=1
  while [ "$attempt" -le "$MAX_ATTEMPTS" ]; do
    cp "$REMOTE" "$BODY_IN"

    if [ -n "${UPSERT_RACE_HOOK:-}" ] && [ "$race_hook_done" -eq 0 ]; then
      # shellcheck disable=SC2090
      eval "$UPSERT_RACE_HOOK"
      race_hook_done=1
    fi

    upsert_section "$MARKER" "$CONTENT_FILE" "$BODY_IN" "$BODY_OUT"
    cp "$BODY_OUT" "$REMOTE"

    if [ "$SLEEP_SECS" != "0" ]; then
      sleep_jitter "$SLEEP_SECS"
    fi
    # Optional post-write clobber hook (second half of a race).
    if [ -n "${UPSERT_POST_WRITE_HOOK:-}" ] && [ "$attempt" -eq 1 ]; then
      eval "$UPSERT_POST_WRITE_HOOK"
    fi
    cp "$REMOTE" "$VERIFY"

    if verify_upsert "$MARKER" "$CONTENT_FILE" "$BODY_IN" "$VERIFY"; then
      echo "Upserted <!-- ${MARKER} --> on local remote (attempt $attempt)"
      exit 0
    fi
    echo "Local remote verify failed for marker ${MARKER} (attempt $attempt); retrying" >&2
    if [ "$SLEEP_SECS" != "0" ]; then
      sleep_jitter "$SLEEP_SECS"
    fi
    attempt=$((attempt + 1))
  done

  echo "Failed to upsert <!-- ${MARKER} --> on local remote after $MAX_ATTEMPTS attempts" >&2
  exit 1
fi

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <tag> <marker-name> <content-file>" >&2
  echo "   or: $0 --local <marker-name> <content-file> <body-in> <body-out>" >&2
  echo "   or: $0 --local-remote <marker-name> <content-file> <remote-body-file>" >&2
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
  gh release view "$TAG" "${REPO_ARGS[@]}" --json body -q .body >"$BODY_IN" || {
    echo "Failed to read release body for $TAG (attempt $attempt)" >&2
    sleep_jitter "$SLEEP_SECS"
    attempt=$((attempt + 1))
    continue
  }

  upsert_section "$MARKER" "$CONTENT_FILE" "$BODY_IN" "$BODY_OUT"

  if gh release edit "$TAG" "${REPO_ARGS[@]}" --notes-file "$BODY_OUT"; then
    sleep_jitter "$SLEEP_SECS"
    gh release view "$TAG" "${REPO_ARGS[@]}" --json body -q .body >"$VERIFY" || true
    if verify_upsert "$MARKER" "$CONTENT_FILE" "$BODY_IN" "$VERIFY"; then
      echo "Upserted <!-- ${MARKER} --> on release $TAG (attempt $attempt)"
      exit 0
    fi
    echo "Release body edit did not stick for marker ${MARKER} (attempt $attempt); retrying" >&2
  else
    echo "gh release edit failed for $TAG (attempt $attempt); retrying" >&2
  fi

  sleep_jitter "$SLEEP_SECS"
  attempt=$((attempt + 1))
done

echo "Failed to upsert <!-- ${MARKER} --> on release $TAG after $MAX_ATTEMPTS attempts" >&2
exit 1
