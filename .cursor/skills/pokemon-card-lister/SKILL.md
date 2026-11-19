---
name: pokemon-card-lister
description: Turn a batch of Pokémon TCG card photos (front image immediately followed by its back image) into priced, ready-to-upload eBay listings. Identifies each card (English AND Japanese), grades condition from both sides, finds a market price with condition adjustment and outlier removal, and writes an eBay bulk-upload CSV with TCG item specifics. Use this whenever the user uploads multiple card photos, mentions listing/selling/pricing Pokémon cards, eBay bulk upload, a card inventory, "price these cards", or Japanese Pokémon cards, even if they never say "skill" or "CSV".
---

# Pokémon Card Lister

Photos in → identified cards → condition → market price → eBay upload CSV.

## Defaults (override if the user says otherwise)

- Marketplace: **eBay Australia**, currency **AUD**. Other sites/currencies: pass `--site/--currency` to `build_ebay_csv.py`.
- Photo order: **front, then its back**, repeating (img1 = front, img2 = back of the same card, ...).
- One card per photo. If a photo has several cards, say so and ask the user to crop/split instead of guessing.
- Ungraded raw cards. Slabbed cards: record grader/grade/cert from the label and price against graded comps only.
- Fixed-price (Buy It Now), quantity 1, good-til-cancelled.

## Workflow

Work in `/home/claude/work/` (or the user's working dir). Do the steps in order.

### 1. Pair the photos
```bash
python scripts/pair_images.py /mnt/user-data/uploads --out pairs.json
```
Sorts by natural filename order (use `--by-time` for EXIF capture time), pairs consecutive images, and warns on odd counts. Then **look at every pair** and confirm image 1 really is a front and image 2 a back. A back shows the Poké Ball card back (Japanese backs are the same layout with different print; vintage backs differ). If a "back" is a front, or two fronts appear in a row, the order is broken: tell the user which files and re-pair, don't silently swap.

### 2. Identify each card
Read from the **front**: name, HP, stage/type, card number (`045/165`), set symbol/code, rarity mark, illustrator, finish, language, any "1st Edition"/"Shadowless" stamp. Read from the **back**: confirm orientation/language and look for back-only damage.

- **Japanese cards:** the printed set code beside the number (e.g. `SV2a`, `s12a`, `M2`) is the most reliable key. Read it first, then look it up with `scripts/set_codes.py`. See `references/japanese_cards.md`.
- **English cards:** use set name + number + symbol.
- Resolve with `set_codes.get_set(...)`; confirm by fetching the reference image (`get_image_url`) and comparing art/number. If the lookup misses or the match is ambiguous, web-search `"<name> <number> <set>"` and trust the card's own printing over the search result.
- Record `identification_confidence` (high / medium / low) and why. Never invent a card to fill a gap. Mark it `low` and flag it.

Save as `cards.csv`. The first five columns match the user's existing `run_estimator.py` input (`name,set,card_number,holo,edition`) so the old pipeline still works; extra columns are fine. Full column list: `references/ebay_listing_fields.md` ("cards.csv schema").

### 3. Grade condition (front + back)
Follow `references/condition_grading.md`. Output one of **NM / LP / MP / HP / DMG** plus a one-line note (e.g. "light whitening on back top-left corner, clean surface"). Photos can hide scratches and print lines. If lighting or resolution prevents judging a surface, grade conservatively and set `condition_confidence=low`. Do not suggest grading-company outcomes (PSA 9/10) unless asked.

### 4. Market price (condition-adjusted, outlier-safe)
Read `references/pricing_sources.md`, then for each card:

1. Collect **5-15 comparable sales** with `web_search`/`web_fetch`: sold eBay listings preferred, then TCGplayer/PriceCharting market data for English cards, and Yuyu-tei / Snkrdunk / Mercari JP / sold eBay for Japanese cards. Match language, set, number, finish, edition. Record price, currency, condition, date, source, `sold` vs `listed`, and flags (`graded`, `lot`, `damaged`).
2. Write them to `comps/<sku>.json` as a list of objects.
3. Run:
```bash
python scripts/price_stats.py comps/<sku>.json --target-condition LP --currency AUD --fx JPY=0.0100 --fx USD=1.52
```
   Get live FX rates first (web search); never hardcode them. The script converts currencies, drops graded/lot/damaged comps, normalises each comp to an NM-equivalent, rejects outliers (modified z-score on log prices, MAD-based), takes the median, applies the target condition multiplier, and reports confidence plus a suggested list price.
4. If there are fewer than 3 usable comps, the price stays **blank** and the card is flagged. Do not guess.

Put the results in `cards.csv` (`market_price`, `list_price`, `price_confidence`, `price_sources`, `comps_used`, `outliers_dropped`).

### 5. Review checkpoint
Show the user a compact table: SKU, card, set/number, language, condition, list price, flags. Surface everything flagged (low ID confidence, low price confidence, order problems, possible error/variant cards). Ask only about real blockers. Apply corrections, then proceed.

### 6. Build the eBay CSV
```bash
python scripts/build_ebay_csv.py cards.csv --out ebay_listings.csv \
    --site Australia --country AU --currency AUD \
    --image-base-url https://YOUR-HOST/cards/ \
    [--template path/to/ebay_template.csv]
```
- Writes `ebay_listings.csv` (upload file), `images_to_upload.txt` (every photo in order, per SKU) and `listing_review.csv` (internal, with confidence + sources).
- eBay's CSV cannot embed image files: `PicURL` must be **public URLs**. With `--image-base-url`, the script joins it to each filename (front|back pipe-separated). Without it, the filenames are written and the script warns; tell the user they must host the photos (or add them in Seller Hub after upload).
- **If the user can give an eBay-downloaded category template, pass `--template`.** eBay changes column names/descriptor IDs. The script then fills the user's real headers and preserves its info rows. Without a template it uses the best-known layout and the final message must say it was not validated against a live template.
- Titles are ≤ 80 characters, built by priority (name, number, set, rarity, finish, language, condition) and include "Japanese" for JP cards.

### 7. Deliver
Present `ebay_listings.csv` first, then `listing_review.csv` and `images_to_upload.txt`. Summarise in a few lines: card count, total list value, how many flagged, whether a template was used, what the user must do next (host images, upload in Seller Hub → Reports/Uploads).

## Hard rules

- Never fabricate prices, comps, cert numbers or set codes. Blank + flag beats a guess.
- Japanese and English versions of the "same" card are different products with different prices. Never price one off the other.
- Holo vs reverse holo, 1st edition vs unlimited vs shadowless, and stamped promos change price by multiples. Verify before pricing.
- Sold comps beat asking prices. If only asking prices exist, say so and apply the script's listed-price discount (it is built in).
- The condition on the listing must match what the photos show. Don't inflate.
- Re-run `price_stats.py` rather than doing the maths by hand.

## Files

- `scripts/set_codes.py`: English + Japanese set mapping, lookup, reference image URLs (replaces the old `SET_CODES`).
- `scripts/pair_images.py`, `scripts/price_stats.py`, `scripts/build_ebay_csv.py`
- `references/condition_grading.md`, `references/pricing_sources.md`, `references/ebay_listing_fields.md`, `references/japanese_cards.md`
