#!/bin/zsh
# Rebuilds the Photo ID card library and model in packaging/PhotoID.
# Run again after new sets come out, then rebuild the app with scripts/build-app.sh.
set -euo pipefail

ROOT="${0:A:h:h}"
VENV="${PHOTO_ID_CACHE:-$HOME/Library/Caches/PokemonTrackerPhotoID}/venv"

if ! command -v uv >/dev/null; then
  echo "This needs uv (https://docs.astral.sh/uv/). Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh"
  exit 1
fi
[[ -d "$VENV" ]] || uv venv -q -p 3.11 "$VENV"
VIRTUAL_ENV="$VENV" uv pip install -q pandas pyarrow numpy "torch==2.5.1" "transformers<4.50" pillow "coremltools==8.1"

"$VENV/bin/python" "$ROOT/scripts/photo-id/make_card_data.py" "$@"
if [[ " $* " != *" --skip-model "* ]]; then
  swift "$ROOT/scripts/photo-id/compile_model.swift" "$ROOT/packaging/PhotoID"
  rm -rf "$ROOT/packaging/PhotoID/CardCLIP.mlpackage"
fi
du -sh "$ROOT/packaging/PhotoID"/*
