# Foundations in numbers

Starting points for when the product has no values of its own. Its own always win.

## Type

| | Mobile | Desktop app | Landing page |
| --- | --- | --- | --- |
| Body | 16 | 14–16 | 17–20 |
| Secondary | 13–14 | 13 | 15–16 |
| Smallest | 12 | 12 | 13 |
| Section heading | 18–20 | 18–20 | 32–44 |
| Page title | 24–30 | 24–32 | 48–88 |
| Leading figure | 36–56 | 40–64 | – |

- Neighbouring sizes differ by at least 15%; closer looks like a mistake. Use weight or colour when size must stay.
- Line height: 1.45–1.6 for body, 1.2–1.3 for headings, 1.0–1.1 above 40 px. Letter spacing: −1 to −2.5% above 32 px, 0 for body, never negative at small sizes.
- 45–75 characters per line for reading, up to 90 in tools.
- Two or three weights. Labels lighter than values, not smaller *and* lighter *and* grey.
- Tabular figures, right-aligned, same number of decimals wherever numbers stand under each other.

## Colour

- Work in OKLCH: equal lightness steps look equal, which HSL cannot promise. `make_palette` with format "ramp", or `node scripts/palette.mjs ramp <hex>`.
- Tint the neutrals slightly toward the main colour (chroma 0.005–0.015). Pure grey beside a strong colour looks dirty.
- Contrast: 4.5:1 for text, 3:1 for text from 24 px (or 19 px bold), for icons and for the borders of controls. Placeholder text too.
- Roles, not colour names: background, surface, raised, text, text-muted, border, control border, main, on-main, main-soft, danger, warning, success, each with an on- colour.
- Never by colour alone: status also has a word or an icon.
- Dark mode is a second design, not an inversion: background around 15–20% lightness, higher surfaces lighter, text about 90% white, main colour lighter and less saturated, borders in place of shadows.

## Space

- Scale 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 · 96. Few values, used often.
- Between groups at least 1.5–2× the gap inside them. A heading is nearer to its text than to what comes before.
- Page margins: 16–24 mobile, 24–40 app, 64+ landing. Text columns do not need to fill the page.
- Padding inside a control: horizontal about 2× vertical, because letters have air above and below already.

## Shape and depth

- One radius per role, not per layer: controls, cards, large surfaces. Inner corner close to an outer one: outer radius minus the distance.
- Radius is a voice: 0–2 strict, 4–8 neutral, 12–20 soft, full only for small things.
- One light source; two shadow levels are enough (raised, floating). A border and a shadow together need a reason.
- Icons from one set, one size and one stroke per role; the stroke about as heavy as the text beside it.

## Touch, focus, motion

- Targets 44×44 on touch (the drawn button may be smaller, the target not), 32 high on dense desktop, 8 apart.
- Every control has a visible focus ring with 3:1 contrast against what is around it.
- 120–200 ms for small feedback, 200–350 ms for things that move; ease-out coming in, ease-in going out. Motion explains where something came from or went; otherwise leave it out. Respect reduced motion.

## Text in Indonesian interfaces

Rp1.250.000 · 12,5% · 14.30 WIB · 28 Des 2026 · Sel 15 Des. Sentence case. One form of address, "Anda" or "kamu", everywhere. Buttons are verbs that name the result: "Kirim undangan", not "OK". Indonesian runs 20–30% longer than English; leave room.
