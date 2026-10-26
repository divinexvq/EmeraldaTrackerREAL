"""Builds the Photo ID card library used by the app.

Based on cardexx (https://github.com/LMilazzo/cardexx, public domain): every official card image is
turned into a CLIP ViT-B/16 embedding, and a photo is matched by finding the closest embedding.

Outputs, in packaging/PhotoID/:
  CardIndex.json      one entry per card (name, number, set, code, HP, ...), same order as the embeddings
  CardEmbeddings.f16  float16 little-endian, 512 values per card, L2-normalised
  CardCLIP.mlpackage  the CLIP image encoder as a Core ML model (compiled later by compile_model.swift)

cardexx's embeddings are reused for the cards it covers. Cards from newer sets are downloaded from the
pokemon-tcg-data image links and embedded here with the same model, so the two always agree.
"""

import io
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "packaging" / "PhotoID"
CACHE = Path(os.environ.get("PHOTO_ID_CACHE", Path.home() / "Library" / "Caches" / "PokemonTrackerPhotoID"))
MODEL = "openai/clip-vit-base-patch16"
CARDEXX_EMBEDDINGS = "https://media.githubusercontent.com/media/LMilazzo/cardexx/main/API/pk-card-match-api/FULL_MASTER_SET_b16.parquet"
CARD_DATA_REPO = "https://github.com/PokemonTCG/pokemon-tcg-data"


def fetch(url, timeout=60):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 PokemonTracker"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def card_data():
    repo = CACHE / "pokemon-tcg-data"
    if (repo / ".git").exists():
        os.system(f"git -C '{repo}' pull --quiet --ff-only")
    else:
        os.system(f"git clone --quiet --depth 1 {CARD_DATA_REPO} '{repo}'")
    sets = {s["id"]: s for s in json.loads((repo / "sets" / "en.json").read_text())}
    cards = []
    for path in sorted((repo / "cards" / "en").glob("*.json")):
        cards.extend(json.loads(path.read_text()))
    return sets, cards


def cardexx_embeddings():
    path = CACHE / "FULL_MASTER_SET_b16.parquet"
    if not path.exists():
        print("Downloading cardexx embeddings…")
        path.write_bytes(fetch(CARDEXX_EMBEDDINGS, timeout=300))
    frame = pd.read_parquet(path, columns=["id", "embedding"])
    return {row.id: np.asarray(row.embedding, dtype=np.float32) for row in frame.itertuples()}


def entry(card, card_set):
    return {
        "id": card["id"],
        "name": card["name"],
        "number": card.get("number", ""),
        "setID": card_set["id"],
        "set": card_set["name"],
        "series": card_set.get("series", ""),
        "code": card_set.get("ptcgoCode", ""),
        "total": card_set.get("printedTotal") or card_set.get("total") or 0,
        "year": int(card_set.get("releaseDate", "0")[:4] or 0),
        "rarity": card.get("rarity", ""),
        "supertype": card.get("supertype", ""),
        "subtypes": card.get("subtypes", []),
        "hp": card.get("hp", ""),
        "artist": card.get("artist", ""),
        "image": card.get("images", {}).get("small", ""),
        "large": card.get("images", {}).get("large", ""),
    }


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    sets, cards = card_data()
    known = cardexx_embeddings()
    model = CLIPModel.from_pretrained(MODEL).eval()
    processor = CLIPProcessor.from_pretrained(MODEL)

    def embed(image):
        with torch.no_grad():
            features = model.get_image_features(**processor(images=image, return_tensors="pt"))[0].numpy()
        return features / np.linalg.norm(features)

    missing = [c for c in cards if c["id"] not in known and c.get("images", {}).get("small")]
    print(f"{len(cards)} cards, {len(cards) - len(missing)} from cardexx, {len(missing)} to embed")

    def download(card):
        try:
            return card["id"], Image.open(io.BytesIO(fetch(card["images"]["small"]))).convert("RGB")
        except Exception as error:
            print("  skipped", card["id"], error)
            return card["id"], None

    with ThreadPoolExecutor(max_workers=6) as pool:
        for done, (card_id, image) in enumerate(pool.map(download, missing), 1):
            if image is not None:
                known[card_id] = embed(image)
            if done % 100 == 0:
                print(f"  embedded {done}/{len(missing)}")

    entries, vectors = [], []
    for card in cards:
        vector = known.get(card["id"])
        card_set = sets.get(card["id"].rsplit("-", 1)[0]) or sets.get(card.get("set", {}).get("id", ""))
        if vector is None or card_set is None:
            continue
        entries.append(entry(card, card_set))
        vectors.append(vector)
    matrix = np.vstack(vectors).astype("<f2")
    (OUT / "CardIndex.json").write_text(json.dumps(entries, ensure_ascii=False, separators=(",", ":")))
    (OUT / "CardEmbeddings.f16").write_bytes(matrix.tobytes())
    print(f"Wrote {len(entries)} cards")

    if "--skip-model" not in sys.argv:
        export_model(model, known, entries)


def export_model(model, known, entries):
    import coremltools as ct
    from coremltools.optimize.coreml import OpLinearQuantizerConfig, OptimizationConfig, linear_quantize_weights

    class ImageEncoder(torch.nn.Module):
        def __init__(self, clip):
            super().__init__()
            self.clip = clip
            self.register_buffer("mean", torch.tensor([0.48145466, 0.4578275, 0.40821073]).view(1, 3, 1, 1))
            self.register_buffer("std", torch.tensor([0.26862954, 0.26130258, 0.27577711]).view(1, 3, 1, 1))

        def forward(self, pixels):
            x = (pixels / 255.0 - self.mean) / self.std
            features = self.clip.get_image_features(pixel_values=x)
            return features / features.norm(dim=-1, keepdim=True)

    traced = torch.jit.trace(ImageEncoder(model).eval(), torch.rand(1, 3, 224, 224) * 255)
    full = ct.convert(
        traced,
        inputs=[ct.ImageType(name="image", shape=(1, 3, 224, 224), color_layout=ct.colorlayout.RGB)],
        outputs=[ct.TensorType(name="embedding")],
        compute_precision=ct.precision.FLOAT16,
        minimum_deployment_target=ct.target.macOS14,
    )
    small = linear_quantize_weights(full, OptimizationConfig(global_config=OpLinearQuantizerConfig(mode="linear_symmetric")))

    def centre_crop(image):
        width, height = image.size
        scale = 224 / min(width, height)
        image = image.resize((round(width * scale), round(height * scale)), Image.BICUBIC)
        width, height = image.size
        left, top = (width - 224) // 2, (height - 224) // 2
        return image.crop((left, top, left + 224, top + 224))

    samples = [e for e in entries if e["id"] in ("base1-4", "sv3pt5-25", "swsh7-215", "cel25c-4_A")]
    images = [centre_crop(Image.open(io.BytesIO(fetch(e["image"]))).convert("RGB")) for e in samples]

    def agreement(ml):
        return min(float(np.asarray(ml.predict({"image": img})["embedding"]).reshape(-1) @ known[e["id"]]) for e, img in zip(samples, images))

    chosen, label = (small, "8-bit") if agreement(small) >= 0.98 else (full, "16-bit")
    print(f"Core ML check: 16-bit {agreement(full):.4f}, 8-bit {agreement(small):.4f}; saving {label}")
    chosen.short_description = f"CLIP ViT-B/16 image encoder ({MODEL}), L2-normalised 512-value embedding"
    target = OUT / "CardCLIP.mlpackage"
    if target.exists():
        os.system(f"rm -rf '{target}'")
    chosen.save(str(target))


if __name__ == "__main__":
    main()
