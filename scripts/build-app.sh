#!/bin/zsh
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SDK=$(xcrun --show-sdk-path)
APP="$ROOT/dist/PokemonTracker.app"
BIN="$APP/Contents/MacOS"
RES="$APP/Contents/Resources"

rm -rf "$APP"
mkdir -p "$BIN" "$RES"

swiftc \
  -sdk "$SDK" \
  -target arm64-apple-macosx14.0 \
  -parse-as-library \
  -swift-version 5 \
  -module-name PokemonTracker \
  -O \
  -o "$BIN/PokemonTracker" \
  "$ROOT"/Sources/*.swift \
  -framework SwiftUI \
  -framework Charts \
  -framework AppKit \
  -framework WebKit \
  -framework Vision \
  -framework CoreImage \
  -framework CoreML \
  -framework Accelerate \
  -framework AVFoundation \
  -framework CoreBluetooth \
  -framework ImageCaptureCore \
  -framework CoreText \
  -framework UniformTypeIdentifiers

cp "$ROOT/packaging/Info.plist" "$APP/Contents/Info.plist"
if [[ -n "${BUILD_NUMBER:-}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$APP/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString 2.$BUILD_NUMBER" "$APP/Contents/Info.plist"
fi

cp "$ROOT/packaging/EmeraldaEmporium.png" "$RES/EmeraldaEmporium.png"
cp "$ROOT"/packaging/PSA*Slab.png "$RES/"
cp "$ROOT/packaging/FirstEditionStamp.png" "$RES/FirstEditionStamp.png"
cp "$ROOT/packaging/PokemonNames.json" "$RES/PokemonNames.json"
cp "$ROOT/card-index/vectors.json" "$RES/FingerprintVectors.json"

ICONSET="$ROOT/dist/AppIcon.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"
sips -z 1024 1024 "$ROOT/packaging/EmeraldaEmporium.png" --out "$ICONSET/icon_512x512@2x.png" >/dev/null
sips -z 16 16 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_16x16.png" >/dev/null
sips -z 32 32 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_16x16@2x.png" >/dev/null
sips -z 32 32 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_32x32.png" >/dev/null
sips -z 64 64 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_32x32@2x.png" >/dev/null
sips -z 128 128 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_128x128.png" >/dev/null
sips -z 256 256 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
sips -z 256 256 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_256x256.png" >/dev/null
sips -z 512 512 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
sips -z 512 512 "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_512x512.png" >/dev/null
iconutil -c icns "$ICONSET" -o "$RES/AppIcon.icns"
rm -rf "$ICONSET"

codesign --force --sign - "$APP"
echo "Built $APP"
