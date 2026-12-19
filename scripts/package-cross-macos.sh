#!/usr/bin/env bash
# Build a drag-to-Applications image from a freshly built Cross.app.
set -euo pipefail
release=${1:?Usage: package-cross-macos.sh CARGO_RELEASE_DIRECTORY OUTPUT_DIRECTORY}
app="$release/bundle/macos/Cross.app"
output=${2:?Missing output directory}
version=$(node -p 'require("./native/cross/src-tauri/tauri.conf.json").version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
revision=$(git rev-parse HEAD)
grep -Fxq "cargo:rustc-env=WORKBENCH_GIT_COMMIT=$(git rev-parse --short=8 HEAD)" "$release"/build/cross-files-*/output || {
  echo "Cross build metadata does not match HEAD. Rebuild the app before packaging." >&2
  exit 1
}
filename="Cross-$version-macos-arm64-${revision:0:8}.dmg"
mkdir -p "$output"
work=$(mktemp -d)
mount="$work/mount"
mounted=false
cleanup() {
  if "$mounted"; then
    hdiutil detach "$mount" -quiet || { echo "Could not detach $mount" >&2; return 1; }
  fi
  rm -rf "$work"
}
trap cleanup EXIT

mkdir "$work/image" "$mount"
ditto "$app" "$work/image/Cross.app"
ln -s /Applications "$work/image/Applications"
codesign --force --sign - "$work/image/Cross.app"
hdiutil create -quiet -volname Cross -srcfolder "$work/image" -fs HFS+ -format UDZO "$work/$filename"
hdiutil verify -quiet "$work/$filename"
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mount" "$work/$filename"
mounted=true
bundle="$mount/Cross.app"
info="$bundle/Contents/Info.plist"
test "$(readlink "$mount/Applications")" = /Applications
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info")" = com.ninerings.fileworkbench
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")" = "$version"
test "$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$info")" = 11.0
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info")" = cross-files
test "$(lipo -archs "$bundle/Contents/MacOS/cross-files")" = arm64
helper="$bundle/Contents/Helpers/Cross Capture.app"
helper_info="$helper/Contents/Info.plist"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$helper_info")" = com.ninerings.cross.capture
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$helper_info")" = cross-capture
test "$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$helper_info")" = 11.0
test "$(lipo -archs "$helper/Contents/MacOS/cross-capture")" = arm64
codesign --verify --deep --strict "$helper"
codesign --verify --deep --strict "$bundle"
hdiutil detach "$mount" -quiet
mounted=false
mv "$work/$filename" "$output/"
(cd "$output" && shasum -a 256 "$filename" > "$filename.sha256" && shasum -a 256 -c "$filename.sha256")
