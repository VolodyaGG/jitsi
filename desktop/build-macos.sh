#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output="${1:-$project/dist}"
target="${CARGO_TARGET_DIR:-$project/src-tauri/target}"

if [[ "$(uname -s)" != Darwin ]]; then
  printf '%s\n' 'Build this prototype on macOS.' >&2
  exit 1
fi

mkdir -p "$output"
output="$(cd "$output" && pwd)"
destination="$output/Jitsi Companion.app"
if [[ -e "$destination" ]]; then
  printf 'Choose an empty output directory. Already exists: %s\n' "$destination" >&2
  exit 1
fi

mkdir -p "$target"
target="$(cd "$target" && pwd)"
cargo build --locked --manifest-path "$project/src-tauri/Cargo.toml" --target-dir "$target"

staging="$(mktemp -d "$output/.packaging.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
bundle="$staging/Jitsi Companion.app"
contents="$bundle/Contents"
install -d "$contents/MacOS" "$contents/Resources"
install -m 0644 "$project/src-tauri/icons/icon.icns" "$contents/Resources/icon.icns"
install -m 0755 "$target/debug/jitsi-companion" "$contents/MacOS/jitsi-companion"
python3 - "$project/src-tauri" "$contents/Info.plist" <<'PY'
import json
import plistlib
import sys
from pathlib import Path

source, destination = map(Path, sys.argv[1:])
config = json.loads((source / "tauri.conf.json").read_text())
with (source / "Info.plist").open("rb") as file:
    info = plistlib.load(file)
info.update(
    CFBundleExecutable="jitsi-companion",
    CFBundleIconFile="icon.icns",
    CFBundleName=config["productName"],
    CFBundleDisplayName=config["productName"],
    CFBundleIdentifier=config["identifier"],
    CFBundlePackageType="APPL",
    CFBundleInfoDictionaryVersion="6.0",
    CFBundleShortVersionString=config["version"],
    CFBundleVersion=config["version"],
    LSMinimumSystemVersion=config["bundle"]["macOS"]["minimumSystemVersion"],
    NSHighResolutionCapable=True,
)
with destination.open("wb") as file:
    plistlib.dump(info, file)
PY
if [[ -n "${JITSI_ADBLOCK_RESOURCES:-}" ]]; then
  test -f "$JITSI_ADBLOCK_RESOURCES/manifest.json"
  mkdir -p "$contents/Resources"
  python3 "$project/import-adblock.py" "$JITSI_ADBLOCK_RESOURCES" \
    "$project/src-tauri/src/gowo-blocklist.json" "$contents/Resources/AdBlock-WebKit.json"
  install -m 0644 "$JITSI_ADBLOCK_RESOURCES/COPYING" "$contents/Resources/AdBlock-COPYING"
  install -m 0644 "$JITSI_ADBLOCK_RESOURCES/LICENSE-THIRD-PARTY" "$contents/Resources/AdBlock-LICENSE-THIRD-PARTY"
fi
codesign --sign - "$bundle"
codesign --verify --strict "$bundle"
mv "$bundle" "$destination"
printf '%s\n' "$destination"
