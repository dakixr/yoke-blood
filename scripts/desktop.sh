#!/usr/bin/env bash
# Build the native macOS bundle. The daemon and provider configuration are shared with the CLI.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(uname -s) == Darwin ]] || { echo "Build Byoke.app on macOS." >&2; exit 1; }
. scripts/env.sh
version=$(sed -n 's/^pub const VERSION: str = "\([^"]*\)".*/\1/p' app/options.blood)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
bundle=build/Byoke.app
mkdir -p "$bundle/Contents/"{MacOS,Resources}
blood build desktop.main -o "$bundle/Contents/MacOS/Byoke"
scripts/app-icon.sh "$bundle/Contents/Resources/Byoke.icns"
cat >"$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Byoke</string>
  <key>CFBundleDisplayName</key><string>Byoke</string>
  <key>CFBundleExecutable</key><string>Byoke</string>
  <key>CFBundleIdentifier</key><string>com.dakixr.byoke</string>
  <key>CFBundleIconFile</key><string>Byoke.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$bundle/Contents/Info.plist"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
if [[ ${1:-} == --install ]]; then
    mkdir -p "$HOME/Applications"
    ditto "$bundle" "$HOME/Applications/Byoke.app"
    codesign --verify --strict "$HOME/Applications/Byoke.app"
    echo "Open with: open ~/Applications/Byoke.app"
fi
