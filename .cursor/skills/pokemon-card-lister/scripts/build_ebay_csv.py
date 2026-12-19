#!/usr/bin/env python3
"""
Build an eBay bulk-upload CSV (Seller Hub "Upload" / File Exchange style) from cards.csv.

Usage:
  python build_ebay_csv.py cards.csv --out ebay_listings.csv \
      [--site Australia --country AU --currency AUD] \
      [--image-base-url https://host/cards/] [--template ebay_template.csv] \
      [--category 183454] [--shipping-profile NAME --return-profile NAME --payment-profile NAME]

cards.csv columns (see references/ebay_listing_fields.md): sku, name, set, set_code, language,
card_number, rarity, holo, edition, condition, condition_note, list_price, quantity,
front_image, back_image, year, illustrator, type, hp, stage, features, graded, grader, grade,
cert_number, market_price, price_confidence, price_sources, comps_used, outliers_dropped,
identification_confidence, flags.

--template: an eBay-downloaded CSV template. Its info rows are preserved and its real header
names are filled. Without it, a best-known default layout is used. Verify it before
mass-uploading, because eBay changes columns and descriptor IDs.
"""
import argparse
import csv
import os
import re
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from set_codes import get_set, JP_RARITY
except Exception:  # pragma: no cover
    get_set, JP_RARITY = None, {}

# eBay "Card Condition" descriptor values for ungraded cards (verify with a live template)
COND_DESC = {"NM": "400010", "LP": "400011", "MP": "400012", "HP": "400013", "DMG": "400013"}
COND_LABEL = {"NM": "Near Mint", "LP": "Lightly Played", "MP": "Moderately Played",
              "HP": "Heavily Played", "DMG": "Heavily Played"}
FINISH_MAP = {"holo": "Holo", "reverse": "Reverse Holo", "reverse holo": "Reverse Holo",
              "non-holo": "Non-Holo", "nonholo": "Non-Holo", "none": "Non-Holo", "": "Non-Holo",
              "foil": "Holo", "yes": "Holo", "no": "Non-Holo"}

DEFAULT_COLUMNS = [
    "*Action(SiteID={site}|Country={country}|Currency={currency}|Version=1193|CC=UTF-8)",
    "Custom label (SKU)", "*Category", "*Title", "*ConditionID",
    "CD:Card Condition - (ID: 40001)",
    "*C:Game", "*C:Set", "*C:Character", "C:Card Name", "C:Card Number", "C:Finish",
    "C:Rarity", "C:Features", "*C:Language", "C:Type", "C:Year Manufactured", "C:Manufacturer",
    "C:Card Size", "C:Illustrator", "C:HP", "C:Stage", "C:Graded",
    "C:Professional Grader", "C:Grade", "C:Certification Number",
    "PicURL", "*Description", "*Format", "Duration", "*StartPrice", "*Quantity",
    "ShippingProfileName", "ReturnProfileName", "PaymentProfileName",
]


def norm_header(h):
    h = h.strip().lstrip("*")
    h = re.sub(r"\(.*?\)\s*$", "", h)          # trailing "(SiteID=...)" or "(ID: 40001)"
    h = re.sub(r"\s*-\s*$", "", h.strip())
    h = re.sub(r"^(c|cd):", "", h.strip(), flags=re.I)
    return re.sub(r"\s+", " ", h).strip().lower()


def finish_of(row):
    f = (row.get("finish") or row.get("holo") or "").strip().lower()
    return FINISH_MAP.get(f, row.get("finish") or row.get("holo") or "Non-Holo")


def title_for(row, lang):
    cond = COND_LABEL.get((row.get("condition") or "").upper(), "")
    graded = (row.get("graded") or "").lower() in ("yes", "true", "1")
    if graded:
        cond = f"{row.get('grader', '')} {row.get('grade', '')}".strip()
    parts = [  # (text, priority) - lower priority number is dropped last
        ("Pokémon", 1), (row.get("name", ""), 1),
        (row.get("card_number", ""), 2),
        (row.get("set_en") or row.get("set", ""), 2),
        ("Japanese" if lang == "Japanese" else "", 2),
        (row.get("rarity", ""), 3), (finish_of(row) if finish_of(row) != "Non-Holo" else "", 3),
        ((row.get("edition") or "").replace("Unlimited", "").strip(), 3),
        (cond, 3), ("TCG", 5),
    ]
    parts = [(t, p) for t, p in parts if t]
    while len(" ".join(t for t, _ in parts)) > 80 and any(p >= 3 for _, p in parts):
        worst = max(p for _, p in parts)
        for i in range(len(parts) - 1, -1, -1):
            if parts[i][1] == worst:
                parts.pop(i)
                break
    title = " ".join(t for t, _ in parts)
    return title[:80].rstrip()


def description_for(row, lang, set_en):
    cond = (row.get("condition") or "").upper()
    lines = [f"{row.get('name', '')} - {set_en} {row.get('card_number', '')}".strip(" -"),
             f"Language: {lang}", f"Finish: {finish_of(row)}"]
    if row.get("rarity"):
        lines.append(f"Rarity: {row['rarity']}")
    if row.get("edition"):
        lines.append(f"Edition: {row['edition']}")
    graded = (row.get("graded") or "").lower() in ("yes", "true", "1")
    if graded:
        lines.append(f"Graded: {row.get('grader', '')} {row.get('grade', '')} (cert {row.get('cert_number', '')})")
    else:
        lines.append(f"Condition: {COND_LABEL.get(cond, cond)}")
        if row.get("condition_note"):
            lines.append(f"Notes: {row['condition_note']}")
        if cond == "DMG":
            lines.append("This card has noticeable damage. See photos.")
    lines.append("The photos show the actual card you will receive (front and back).")
    lines.append("Ships in a penny sleeve and top loader, or rigid mailer protection.")
    return "<br>".join(l.replace("<", "&lt;") for l in lines)


def pic_urls(row, base):
    names = [row.get("front_image", ""), row.get("back_image", "")]
    names = [n for n in names if n]
    if not names:
        return ""
    if base:
        return "|".join(base.rstrip("/") + "/" + urllib.parse.quote(os.path.basename(n)) for n in names)
    return "|".join(os.path.basename(n) for n in names)


def build_values(row, a):
    lang = "Japanese" if (row.get("language", "").strip().upper()[:2] in ("JP", "JA")
                          or row.get("language", "").lower() == "japanese") else (("English" if (row.get("language") or "").strip().upper() in ("", "EN") else row.get("language")))
    set_en = row.get("set") or ""
    if get_set:
        r = get_set(row.get("set_code") or row.get("set") or "", "JP" if lang == "Japanese" else "EN")
        if r:
            set_en = r["name_en"] if r["language"] == "JP" else (row.get("set") or r["name_en"])
    row = {**row, "set_en": set_en}
    rarity = row.get("rarity", "")
    if lang == "Japanese" and rarity in JP_RARITY:
        rarity = JP_RARITY[rarity]
    row["rarity"] = rarity
    graded = (row.get("graded") or "").lower() in ("yes", "true", "1")
    cond = (row.get("condition") or "NM").upper()
    price = row.get("list_price") or ""
    values = {
        "action": "Add", "custom label": row.get("sku", ""), "custom label (sku)": row.get("sku", ""), "category": a.category,
        "title": title_for(row, lang),
        "conditionid": "2750" if graded else "4000",
        "card condition": "" if graded else COND_DESC.get(cond, "400010"),
        "game": "Pokémon TCG", "set": set_en, "character": row.get("name", ""),
        "card name": row.get("name", ""), "card number": row.get("card_number", ""),
        "finish": finish_of(row), "rarity": rarity, "features": row.get("features", ""),
        "language": lang, "type": row.get("type", ""), "year manufactured": row.get("year", ""),
        "manufacturer": "The Pokémon Company", "card size": "Standard",
        "illustrator": row.get("illustrator", ""), "hp": row.get("hp", ""),
        "stage": row.get("stage", ""), "graded": "Yes" if graded else "No",
        "professional grader": row.get("grader", "") if graded else "",
        "grade": row.get("grade", "") if graded else "",
        "certification number": row.get("cert_number", "") if graded else "",
        "picurl": pic_urls(row, a.image_base_url),
        "description": description_for(row, lang, set_en),
        "format": "FixedPrice", "duration": "GTC", "startprice": price,
        "quantity": row.get("quantity") or "1",
        "shippingprofilename": a.shipping_profile, "returnprofilename": a.return_profile,
        "paymentprofilename": a.payment_profile,
    }
    return values


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cards")
    ap.add_argument("--out", default="ebay_listings.csv")
    ap.add_argument("--site", default="Australia")
    ap.add_argument("--country", default="AU")
    ap.add_argument("--currency", default="AUD")
    ap.add_argument("--category", default="183454", help="CCG Individual Cards")
    ap.add_argument("--image-base-url", default="")
    ap.add_argument("--template", default="")
    ap.add_argument("--shipping-profile", default="")
    ap.add_argument("--return-profile", default="")
    ap.add_argument("--payment-profile", default="")
    ap.add_argument("--allow-blank-price", action="store_true",
                    help="include rows without a price (default: skip and report them)")
    a = ap.parse_args()

    rows = list(csv.DictReader(open(a.cards, newline="", encoding="utf-8-sig")))
    preface, header = [], None
    if a.template:
        with open(a.template, newline="", encoding="utf-8-sig") as f:
            for r in csv.reader(f):
                if header is None and r and r[0].lstrip().startswith("*Action"):
                    header = r
                    break
                preface.append(r)
        if header is None:
            sys.exit("Template has no header row starting with '*Action'.")
    else:
        header = [c.format(site=a.site, country=a.country, currency=a.currency) for c in DEFAULT_COLUMNS]

    keys = [norm_header(h) for h in header]
    for k in ("title", "startprice", "picurl"):
        if k not in keys:
            print(f"WARNING: template has no '{k}' column.", file=sys.stderr)

    skipped, written, total, review = [], 0, 0.0, []
    with open(a.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        for r in preface:
            w.writerow(r)
        w.writerow(header)
        for row in rows:
            if not row.get("list_price") and not a.allow_blank_price:
                skipped.append((row.get("sku"), row.get("name"), "no list_price"))
                continue
            vals = build_values(row, a)
            w.writerow([vals.get(k, "") for k in keys])
            written += 1
            try:
                total += float(vals["startprice"] or 0) * int(vals["quantity"])
            except ValueError:
                pass
            if len(vals["title"]) > 80:
                print(f"WARNING: title >80 chars for {row.get('sku')}", file=sys.stderr)

    base = os.path.splitext(a.out)[0]
    with open(os.path.join(os.path.dirname(a.out) or ".", "images_to_upload.txt"), "w") as f:
        for row in rows:
            f.write(f"{row.get('sku')}\t{row.get('front_image', '')}\t{row.get('back_image', '')}\n")
    rv_cols = ["sku", "name", "set", "set_code", "language", "card_number", "condition",
               "condition_note", "list_price", "market_price", "price_confidence", "comps_used",
               "outliers_dropped", "price_sources", "identification_confidence", "flags"]
    with open(os.path.join(os.path.dirname(a.out) or ".", "listing_review.csv"), "w", newline="",
              encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(rv_cols)
        for row in rows:
            w.writerow([row.get(c, "") for c in rv_cols])

    print(f"Wrote {written} listings -> {a.out} (total list value {a.currency} {total:,.2f})")
    if skipped:
        print("Skipped (no price): " + "; ".join(f"{s[0]} {s[1]}" for s in skipped))
    if not a.template:
        print("NOTE: default column layout used (no --template). Validate against a downloaded "
              "eBay template before bulk uploading.")
    if not a.image_base_url:
        print("NOTE: PicURL holds file names, not URLs. Host the photos and re-run with "
              "--image-base-url, or attach photos in Seller Hub.")


if __name__ == "__main__":
    main()
