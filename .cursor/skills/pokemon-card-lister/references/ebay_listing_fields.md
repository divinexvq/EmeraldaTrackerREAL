# cards.csv schema and eBay field mapping

## cards.csv (what steps 2-4 produce; step 6 consumes)
| column | notes |
|---|---|
| name, set, card_number, holo, edition | first five match `run_estimator.py` input |
| sku | from pairs.json (`PKM-0001`) |
| language | `EN` or `JP` |
| set_code | Japanese printed code (`SV2a`) or pokemontcg.io code; optional |
| rarity | as printed (`SAR`, `RR`, `Rare Holo`); JP marks are expanded |
| condition | NM / LP / MP / HP / DMG |
| condition_note | one factual line |
| list_price, market_price | in the listing currency |
| quantity | default 1 |
| front_image, back_image | file names from pairs.json |
| year, illustrator, type, hp, stage, features | item specifics (features e.g. "Full Art, Secret Rare") |
| graded, grader, grade, cert_number | only for slabs |
| price_confidence, price_sources, comps_used, outliers_dropped, identification_confidence, flags | internal; go to `listing_review.csv` |

## eBay item specifics the script fills
Game, Set, Character, Card Name, Card Number, Finish (Holo / Reverse Holo / Non-Holo), Rarity, Features, Language, Type, Year Manufactured, Manufacturer, Card Size, Illustrator, HP, Stage, Graded, Professional Grader, Grade, Certification Number.
Plus: Category 183454 (CCG Individual Cards), ConditionID 4000 (ungraded) or 2750 (graded), Card Condition descriptor IDs 400010 NM / 400011 LP / 400012 MP / 400013 HP, Format FixedPrice, Duration GTC.

## Known uncertainty
Descriptor IDs, column names and required specifics change over time and differ by site. **Prefer `--template`** with a file downloaded from Seller Hub (Listings → Upload → create template for the category). The script matches columns by name (ignoring `*`, `C:`, `CD:` and ID suffixes) and leaves unknown columns blank. Tell the user whether the output was validated against a template.

## Images
`PicURL` takes public URLs separated by `|` (front first, then back). The CSV can't carry files. Without `--image-base-url` the column holds file names only.

## Titles
≤ 80 chars. Priority: Pokémon + name; number; set; "Japanese"; rarity, finish, edition, condition; "TCG" is dropped first.
