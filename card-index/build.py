"""Builds the shared card index from TCGplayer's catalogue (via TCGCSV, tcgcsv.com).

Every English (category 3) and Japanese (Pokemon Japan) single with a collector number and a picture
is fingerprinted from its TCGplayer picture. Outputs, both raw-deflate compressed:
  card-index.bin.deflate   "EMCI" u32 version u32 count, then count x (u32 productId + 240 fingerprint bytes)
  card-catalog.json.deflate {"version", "built", "cards": [[id, name, set, number, rarity, year, jp, abbr], ...]}
"""
import io
import json
import os
import re
import struct
import sys
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image

import fingerprint as fp

TCGCSV = "https://tcgcsv.com/tcgplayer"
CACHE = os.environ.get("IMAGE_CACHE", "image-cache")
OUT = os.environ.get("OUT_DIR", "out")
LIMIT = int(os.environ.get("LIMIT", "0"))       # for quick test runs

session = requests.Session()
session.headers.update({"User-Agent": "EmeraldaTracker card index (github.com/divinexvq/EmeraldaTrackerREAL)"})


def get(url):
    for attempt in range(5):
        try:
            r = session.get(url, timeout=60)
            if r.status_code == 429:
                time.sleep(20 * (attempt + 1))
                continue
            r.raise_for_status()
            time.sleep(0.12)
            return r.json().get("results", [])
        except requests.RequestException:
            if attempt == 4:
                raise
            time.sleep(3 * (attempt + 1))
    return []


def category(wanted_japan):
    for c in get(f"{TCGCSV}/categories"):
        name = (str(c.get("name", "")) + " " + str(c.get("displayName", ""))).lower()
        if "pokemon" in name and (("japan" in name) == wanted_japan):
            return c["categoryId"]
    raise SystemExit("Pokemon category not found on TCGCSV")


def catalogue():
    cards = []
    for jp in (False, True):
        cat = 85 if jp else 3
        try:
            cat = category(jp)
        except SystemExit:
            pass
        groups = get(f"{TCGCSV}/{cat}/groups")
        print(f"category {cat}: {len(groups)} groups", flush=True)
        for g in groups:
            for p in get(f"{TCGCSV}/{cat}/{g['groupId']}/products"):
                ext = {e.get("name"): e.get("value") for e in (p.get("extendedData") or [])}
                if not ext.get("Number") or not p.get("imageUrl"):
                    continue
                cards.append({
                    "id": int(p["productId"]),
                    "name": display_name(p.get("name") or p.get("cleanName") or "", ext.get("Number", "")),
                    "set": g.get("name", ""),
                    "number": ext.get("Number", ""),
                    "rarity": ext.get("Rarity", ""),
                    "year": (g.get("publishedOn") or "")[:4],
                    "jp": 1 if jp else 0,
                    "abbr": g.get("abbreviation") or "",
                    "image": p["imageUrl"],
                })
            if LIMIT and len(cards) >= LIMIT:
                break
    seen = set()
    unique = [c for c in cards if not (c["id"] in seen or seen.add(c["id"]))]
    return unique[:LIMIT] if LIMIT else unique


def display_name(name, number):
    """TCGplayer names reprints "Charizard ex - 125/197": keep "Charizard ex" (the number is its own field)."""
    name = re.sub(r"\s+", " ", name).strip()
    head = number.split("/")[0].strip().lstrip("0") if number else ""
    m = re.match(r"^(.*?)\s+-\s+([A-Za-z]*\d[\w]*(?:/[\w]+)?)(\s*\(.*\))?$", name)
    if m and head and m.group(2).split("/")[0].lstrip("0").lower() == head.lower():
        return m.group(1) + (m.group(3) or "")
    return name


def picture(card):
    path = os.path.join(CACHE, f"{card['id']}.jpg")
    if not os.path.exists(path):
        url = card["image"].replace("_in_1000x1000", "_200w")
        for attempt in range(3):
            try:
                r = session.get(url, timeout=30)
                if r.status_code in (403, 404):
                    return None
                r.raise_for_status()
                with open(path + ".tmp", "wb") as f:
                    f.write(r.content)
                os.replace(path + ".tmp", path)
                break
            except requests.RequestException:
                time.sleep(2 * (attempt + 1))
        else:
            return None
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
            bg.alpha_composite(im)
            return np.asarray(bg.convert("RGB"))
    except Exception:
        try:
            os.remove(path)
        except OSError:
            pass
        return None


def main():
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    cards = catalogue()
    print(f"{len(cards)} cards in the catalogue", flush=True)
    done = [0]

    def one(card):
        rgb = picture(card)
        done[0] += 1
        if done[0] % 2000 == 0:
            print(f"  {done[0]} of {len(cards)}", flush=True)
        if rgb is None or rgb.shape[0] < 50 or rgb.shape[1] < 40:
            return None
        return card, fp.fingerprint(rgb)

    with ThreadPoolExecutor(24) as pool:
        results = [r for r in pool.map(one, cards) if r]
    print(f"fingerprinted {len(results)} cards", flush=True)

    blob = io.BytesIO()
    blob.write(b"EMCI" + struct.pack("<II", 1, len(results)))
    for card, f in results:
        blob.write(struct.pack("<I", card["id"]) + f.tobytes())
    catalog = {
        "version": 1,
        "built": time.strftime("%Y-%m-%d"),
        "cards": [[c["id"], c["name"], c["set"], c["number"], c["rarity"], c["year"], c["jp"], c["abbr"]] for c, _ in results],
    }

    def deflate(data):
        z = zlib.compressobj(9, zlib.DEFLATED, -15)
        return z.compress(data) + z.flush()

    with open(os.path.join(OUT, "card-index.bin.deflate"), "wb") as f:
        f.write(deflate(blob.getvalue()))
    with open(os.path.join(OUT, "card-catalog.json.deflate"), "wb") as f:
        f.write(deflate(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode()))
    with open(os.path.join(OUT, "card-index.json"), "w") as f:
        json.dump({"version": 1, "built": catalog["built"], "count": len(results),
                   "english": sum(1 for c, _ in results if not c["jp"]), "japanese": sum(1 for c, _ in results if c["jp"])}, f)
    for name in os.listdir(OUT):
        print(name, os.path.getsize(os.path.join(OUT, name)))

    # How many pictures are shared by several products (reprints with identical art)?
    table = np.stack([f for _, f in results])
    _, counts = np.unique(table, axis=0, return_counts=True)
    print(f"{int((counts > 1).sum())} fingerprints are shared by more than one product", flush=True)


if __name__ == "__main__":
    sys.exit(main())
