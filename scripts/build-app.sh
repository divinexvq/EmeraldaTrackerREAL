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
  -framework AVFoundation

cp "$ROOT/packaging/Info.plist" "$APP/Contents/Info.plist"

cp "$ROOT/packaging/EmeraldaEmporium.png" "$RES/EmeraldaEmporium.png"
cp "$ROOT"/packaging/PSA*Slab.png "$RES/"
cp "$ROOT/packaging/FirstEditionStamp.png" "$RES/FirstEditionStamp.png"
cp "$ROOT/packaging/PokemonNames.json" "$RES/PokemonNames.json"
if [[ -d "$ROOT/packaging/PhotoID/CardCLIP.mlmodelc" ]]; then
  cp -R "$ROOT/packaging/PhotoID" "$RES/PhotoID"
else
  echo "Note: packaging/PhotoID is missing, so Photo ID will match by text only. Run scripts/make-photo-id-data.sh to build it."
fi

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
