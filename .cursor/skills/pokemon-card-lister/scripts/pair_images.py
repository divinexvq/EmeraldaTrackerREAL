#!/usr/bin/env python3
"""
Pair card photos: image 1 = front, image 2 = back of the same card, repeating.

Usage:
    python pair_images.py <dir_or_files...> [--out pairs.json] [--by-time]

Sort order: natural filename order (IMG_2 before IMG_10). --by-time uses EXIF capture time
(needs Pillow), falling back to file modified time.
Output: JSON list of {"index", "sku", "front", "back"}; warnings go to stderr.
"""
import argparse
import json
import os
import re
import sys

EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}


def natural_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", os.path.basename(s))]


def capture_time(path):
    try:
        from PIL import Image
        exif = Image.open(path).getexif()
        # 36867 = DateTimeOriginal (in the Exif IFD), 306 = DateTime
        sub = exif.get_ifd(0x8769) if hasattr(exif, "get_ifd") else {}
        t = sub.get(36867) or exif.get(306)
        if t:
            return (0, str(t), natural_key(path))
    except Exception:
        pass
    return (1, f"{os.path.getmtime(path):020.3f}", natural_key(path))


def collect(inputs):
    files = []
    for p in inputs:
        if os.path.isdir(p):
            for f in os.listdir(p):
                fp = os.path.join(p, f)
                if os.path.isfile(fp) and os.path.splitext(f)[1].lower() in EXTS:
                    files.append(fp)
        elif os.path.isfile(p) and os.path.splitext(p)[1].lower() in EXTS:
            files.append(p)
    return files


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="+")
    ap.add_argument("--out", default="pairs.json")
    ap.add_argument("--by-time", action="store_true")
    ap.add_argument("--sku-prefix", default="PKM")
    a = ap.parse_args()

    files = collect(a.inputs)
    if not files:
        sys.exit("No images found.")
    files.sort(key=capture_time if a.by_time else natural_key)

    pairs = []
    for i in range(0, len(files), 2):
        front = files[i]
        back = files[i + 1] if i + 1 < len(files) else None
        pairs.append({"index": i // 2 + 1,
                      "sku": f"{a.sku_prefix}-{i // 2 + 1:04d}",
                      "front": front, "back": back})

    if len(files) % 2:
        print(f"WARNING: odd number of images ({len(files)}). Last card "
              f"({os.path.basename(files[-1])}) has no back. A front or back is missing "
              f"somewhere, so check the order.", file=sys.stderr)
    names = [os.path.basename(f) for f in files]
    if len(set(names)) != len(names):
        print("WARNING: duplicate file names across folders.", file=sys.stderr)

    with open(a.out, "w") as f:
        json.dump(pairs, f, indent=2)
    print(f"{len(files)} images -> {len(pairs)} card pairs -> {a.out}")


if __name__ == "__main__":
    main()
