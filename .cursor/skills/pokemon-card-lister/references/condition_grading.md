# Condition grading from front + back photos

Grade the **worst** of the four factors. Inspect the back as carefully as the front: whitening shows first on dark blue backs (Western) and on edges/corners of Japanese backs.

| Grade | eBay label | What you see |
|---|---|---|
| NM | Near Mint or Better | Sharp corners, clean edges, at most 1-2 tiny edge specks, no creases/scratches/indents |
| LP | Lightly Played (Excellent) | Light whitening on a few edges/corners, tiny surface scuffs only visible at an angle, no creases |
| MP | Moderately Played (Very Good) | Obvious edge whitening all round, light scratches, minor dents, slight bend with no crease break |
| HP | Heavily Played (Poor) | Heavy whitening, creases, surface wear, small tears or stains, but intact |
| DMG | Damaged | Tears, water damage, major creases, writing, holes, peeling. eBay has no "damaged" descriptor, so list as HP and state the damage in the description |

## Checklist per card
1. Corners (4 front, 4 back): rounding, whitening, layering.
2. Edges (front and back): chipping, whitening length.
3. Surface: scratches, print lines, scuffs, dents, stains, holo wear. Tilt/glare can hide defects.
4. Centering: note extreme off-centre in `condition_note`; it affects collector value, not the NM/LP class.
5. Back-only damage, bends or creases caught by reflections.

## Rules
- Photos hide defects. When unsure between two grades, take the lower one and set `condition_confidence=low`.
- If glare, blur or crop blocks a surface or corner, say what couldn't be assessed in the note.
- Vintage (WotC / PMCG / neo / e-series): holo scratches and edge wear are common, so be strict.
- `condition_note` is one short factual line, used verbatim in the listing description.
