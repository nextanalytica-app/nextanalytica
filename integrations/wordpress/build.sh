#!/usr/bin/env bash
# The plugin's zip, as wordpress.org and "Upload Plugin" take it: build.sh [out-dir] (default: this folder).
set -euo pipefail
cd "$(dirname "$0")"
out=$(cd "${1:-.}" && pwd)
rm -f "$out/nextanalytica.zip"
zip -qr "$out/nextanalytica.zip" nextanalytica -x "*.DS_Store"
echo "$out/nextanalytica.zip"
