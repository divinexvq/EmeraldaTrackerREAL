# Japanese Pokémon cards

## Identify
- **Set code** is printed bottom-left (modern) or beside the number: `SV2a`, `s12a`, `SM11b`, `M2`. Look it up with `set_codes.get_set("SV2a")` → English name + series.
- **Number format**: `045/165`. Secret/alt-art rares exceed the denominator (`201/165`). Don't "correct" them.
- **Rarity marks** (printed): C, U, R, RR, RRR, SR, UR, HR, AR, SAR, SSR, S, CHR, CSR, ACE, TR, PR. `set_codes.JP_RARITY` expands these for the listing.
- Promo codes (`SV-P`, `S-P`, `SM-P`) have no fixed denominator: record the full printed number (`123/SV-P`).
- Vintage (PMCG / neo / e-series) has no printed set code; identify by symbol, back and card text. Check the set symbol/year carefully, since many JP vintage cards have no English twin.
- Newer M-series sets (M3 and later) and anything not in `JP_SETS`: call `resolve_jp_via_tcgdex(name)` or web-search, and tell the user the mapping was added from search.

## Price
- Never price from the English version, as they're different products.
- Use Yuyu-tei / Snkrdunk / Mercari JP / eBay sold "Japanese" comps; convert JPY → listing currency with live FX.
- Japanese cards are usually in better condition out of the pack; mark-downs for whitening are steeper in the buyer's eyes.

## List
- Language item specific must be **Japanese**; title includes "Japanese".
- Set item specific uses the English set name from `JP_SETS` (buyers search in English). Put the Japanese name/code in the description if useful.
- If a card is a character/art variant with no English release, say so in features.
