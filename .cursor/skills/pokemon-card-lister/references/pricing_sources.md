# Pricing sources and comp rules

## Preference order
1. **eBay sold/completed** (last 90 days): best signal. Use eBay AU for AUD sellers; eBay US sold is fine converted at live FX.
2. **130point.com / Card Ladder style aggregators**: confirm they show raw (ungraded) sales.
3. **English cards:** TCGplayer market price (condition-aware), PriceCharting (raw/ungraded), Troll & Toad, CoolStuffInc (listed).
4. **Japanese cards:** Yuyu-tei (JPY retail), Snkrdunk, Mercari JP sold, Cardrush, Torecolo, eBay sold for "Japanese" listings.
5. Asking-price listings only if sold data is missing. The script discounts them.

If the user's `run_estimator.py` (Pokellector Selenium) exists, use its TCGplayer / Troll & Toad / eBay values as extra comps, tagged `type: "listed"` (or `sold` only if the source says sold). Do not use its single numbers as the final price.

## What counts as a comp
Same game, **same language**, same set + number, same finish (holo vs reverse vs non-holo), same edition/stamp. Exclude: graded slabs (set `graded: true`), lots/bundles (`lot: true`), proxies/customs, damaged-for-parts (`damaged: true`), wrong language, sealed product, "your choice" multi-card listings.

## Record each comp as
```json
{"price": 18.5, "currency": "USD", "condition": "NM", "date": "2026-11-05",
 "source": "ebay sold", "type": "sold", "shipping": 0, "graded": false, "lot": false, "damaged": false}
```
`condition` = the seller's stated condition mapped to NM/LP/MP/HP/DMG, or null if not stated.

## Conversion and fees
- Fetch live FX first (e.g. USD/AUD, JPY/AUD) and pass as `--fx`.
- Add buyer-paid shipping into the comp price only if the sale was free-shipping on one side and not the other; keep it consistent.
- JPY prices from Japanese retail (Yuyu-tei) are retail asking prices: mark `listed`.
- Default condition multipliers: NM 1.00, LP 0.85, MP 0.70, HP 0.50, DMG 0.30. Override with `--mult '{"LP":0.8}'` for vintage or high-value cards where the gap is larger.

## When to stop and flag
- Fewer than 3 usable comps after filtering: no price, flag "needs manual pricing".
- Prices differ by more than 3x between sources even after filtering: flag "variant check" (often holo vs non-holo or 1st edition).
- Card > ~AUD 150: recommend the user double-check by hand before listing.
