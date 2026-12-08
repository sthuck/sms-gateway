#!/usr/bin/env bash
# Build the <!-- android-apk --> release-body section content.
#
# Usage:
#   android-apk-release-section.sh <tag> <repo> <apk-name> <content-out>
#
# Fails non-zero if <apk-name> is empty so a blank "Asset: ``" cannot ship.
# Writes markdown that links the asset to its GitHub Release download URL.

set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "Usage: $0 <tag> <repo> <apk-name> <content-out>" >&2
  exit 2
fi

TAG="$1"
REPO="$2"
APK_NAME="$3"
OUT="$4"

if [ -z "$TAG" ] || [ -z "$REPO" ]; then
  echo "FATAL: tag and repo are required" >&2
  exit 1
fi

if [ -z "$APK_NAME" ]; then
  echo "FATAL: APK asset name resolved empty (refusing blank release-body Asset line)" >&2
  exit 1
fi

DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${TAG}/${APK_NAME}"

{
  echo "### Android APK"
  echo
  echo "- Asset: [\`${APK_NAME}\`](${DOWNLOAD_URL})"
  echo "- Install / update: [Obtainium](docs/android/obtainium.md) · [Install](docs/android/install.md)"
} > "$OUT"
