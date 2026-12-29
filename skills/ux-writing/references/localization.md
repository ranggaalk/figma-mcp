# Text in more than one language

A design is ready for a second language when nobody has to redraw it. Most of that is decided in the first language.

## While designing

- **Let text push.** Hug or fill with wrapping, no fixed heights, buttons as wide as their label. Two buttons side by side need a rule for when they stack.
- **Expect growth, most of all in short words.** In IBM's examples cited by W3C, very short English labels can grow to several times their length in other European languages. If temporary copies are allowed, try `preview_design` with `longerText: 30` for a page and 100 for buttons or table headers. Test a real locale for scripts without case, since the tool skips those strings.
- **Fewer characters is not less room**: Chinese and Japanese characters are wider and need taller lines. Give those scripts a line height of 1.6 or more, and never capitals, italics or letter spacing for emphasis.
- **No text in pictures**, and no meaning that hangs on a word's shape, a pun or a flag. Languages are not countries: write "Bahasa Indonesia", not a flag.
- **Fonts**. `list_fonts` lists families, weights and styles. Verify glyph coverage, shaping, diacritics and line height by inspecting actual strings in the intended renderer. Include mixed scripts, numbers and identifiers.

## While writing

- Whole sentences, never pieces put together in code: "You have {count} new messages", not "You have" + 3 + "new messages". Word order differs.
- **Plural**: ask for all forms of the target language. Indonesian has one ("3 pesan"), English two, Arabic six.
- Name placeholders so a translator understands them: `{shop name}`, not `{0}`.
- The same English word can need two translations: "Order" the noun and "Order" the verb are two texts.
- No idioms, sports pictures or wordplay in the interface. In marketing, do not translate a headline: write it again from the same message (`copywriting`).
- Leave names, codes and product terms as they are, and list them.

## Formats

| | Indonesia | United States | Germany |
| --- | --- | --- | --- |
| Number | 1.234,5 | 1,234.5 | 1.234,5 |
| Money | Rp15.000 | $1,234.50 | 1.234,50 € |
| Date | 12 Nov 2026 | Nov 12, 2026 | 12. Nov. 2026 |
| Time | 14.30 | 2:30 PM | 14:30 |
| Week starts in calendars | Sunday | Sunday | Monday |

- 03/04/2026 is two different days: write the month as a word.
- Say the time zone when people sit in several: "14.30 WIB". Indonesia has three (WIB, Wita, WIT).
- Names: one field for the full name. Many people in Indonesia have a single name, so never require a last name.
- Phone, address and postcode fields follow the country; sort lists by the rules of the language.

## Right to left

Arabic, Hebrew, Persian and Urdu mirror the whole layout: the reading side, the order of steps, back arrows, progress. Not mirrored: numbers, phone numbers, logos, play buttons, clocks, charts over time by house rule. Say in the handoff which icons turn. Use "start" and "end" in names and notes, not "left" and "right".

## With these tools

For a review without file output, stay with `find_nodes` and `get_code_context`. For approved file exchange, use `sync_copy`. Keep one export per source frame and language. Use a fresh path in the authorised project or an absolute path.

```json
{"action":"export","nodeId":"12:40","path":"copy/returns-id.json"}
```

1. Check the returned `frame.id` and `texts` count. Only visible, nonblank strings are included. Track `hiddenTextsLeftOut` and obtain other states separately. Keep the source export as a baseline. `overwrite: true` can destroy someone else's draft.
2. Give each string a purpose, screen context, constraints and protected terms. Remove sensitive examples from material shared for review. Preserve `id`, `layer` and `original`. In CSV keep the leading `#` on ids. Edit only `text`. Check the placeholder names and counts, currency, units, line breaks and plural branches against the source.
3. Match each returned id and original to the baseline, reject duplicates and check current membership in the source frame. In-place apply resolves each row by id across the file. A top-level `nodeId` alone cannot confine those writes. Dropping `original` removes the conflict check. Stop on unexpected ids.

For an approved duplicate, use `save_checkpoint` first on existing work, then pass this to `sync_copy`. Check that a sibling copy fits the parent. In auto layout a duplicate can move other children.

```json
{"action":"apply","nodeId":"12:40","path":"copy/returns-id.json","copyName":"Returns (ID)"}
```

4. Use `copy.id` for verification. A duplicate can exist even if individual strings failed. Compare `changed` and `unchanged` with `notEdited`, `emptyInFile`, `conflicts` and `failed` when present. The change list may have `changesOmitted`. An empty edit to a previously nonblank string is skipped. If nothing qualifies, the call fails before creating a copy.
5. For a conflict, compare `inFigma` with `inFile` and the baseline. Get the intended wording for that row. Re-export the actual target to a fresh file and merge only outstanding changes. Leave off `copyName` for corrections to that copy after checking every id. Never resolve a single dispute with a blanket `force: true`.
6. Inspect mixed styling and emphasis. Replacing characters can flatten text runs. Run `check_design` and `export_node` on the result. Compare each amount with its label and inspect narrow layouts, truncation and bidirectional text. Report source id, copy id, counts, unresolved rows and native-language review status. Machine output remains a draft.

## Adapting is more than words

Check for the country: what people pay with, which channel they use (WhatsApp, email, phone), what the law requires on the page, holidays, forms of address, examples and photos that look like home, and colours or signs with another meaning. Ask someone from there when it matters; do not guess.
