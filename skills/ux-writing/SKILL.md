---
name: ux-writing
description: Writing and reviewing interface copy in Figma, including buttons, labels, errors, confirmations, notifications, numbers, dates and currency. Covers English and Indonesian conventions, localization, translation review and resolving conflicts in sync_copy. Read when designing, reviewing, translating or editing product text.
---

# Writing interface text

Interface text is part of the design. People read it to decide what to do next, usually in a hurry. Good copy names things the way users do, says what will happen, and stops.

For text that has to persuade (landing pages, promos, ads), read `copywriting`; its `references/voice.md` helps a team write down one voice for both. For a second language, or a design that will be translated: `references/localization.md`.

## Principles

- **Say what happens.** "Delete key" is better than "Confirm"; "Top up balance" is better than "Continue".
- **Use the user's words**, not internal ones (not a database name or a team's jargon).
- **Use the known outcome.** Say “Card declined” only with a confirmed decline. After a timeout, tell people that the outcome is unknown and how to check it before paying again.
- **Be brief.** Cut words that do not change the meaning, and put the important word first.
- **Be consistent.** One term per concept everywhere: do not switch between "key", "API key" and "token" for the same thing.
- **Use sentence case** for buttons, headings and labels. Title Case and ALL CAPS are harder to read.

## Patterns

### Buttons and links

- Verb plus object: "Create key", "Save changes", "Download invoice".
- The primary button repeats the dialog's intent: a dialog titled "Delete API key?" has a "Delete key" button, not "OK".
- Avoid "Submit", "OK", "Click here" and "Learn more" without context.

### Labels and help

- Labels are short nouns, placed above the field, and stay visible while typing.
- Use helper text for format and limits ("8 characters or more").
- A placeholder is only an example ("name@company.com"), never the label.

### Errors

- Say what happened and how to fix it: "Enter an amount of at least Rp10.000".
- Show the message next to the field, keep what the user typed, and do not blame them ("You entered…").
- No "Oops" or jokes when something failed; no error codes without an explanation.

### Empty states

- Say what will appear here and how to get started: "No API keys yet. Create one to send your first request." plus the action button.
- For a filtered list with no results: name the filter and offer to clear it.

### Confirmations of destructive actions

- Name the object and the consequence: "Delete 'Production key'? Apps using it will stop working immediately."
- The buttons are the action ("Delete key") and a safe way out ("Cancel" or "Keep key").

### Success, progress and notifications

- Success in the past tense, short: "Key created". Add the next step when useful: "Key created. Copy it now; it will not be shown again."
- If loading takes more than about a second, say what is loading: "Loading usage…".

### Numbers, dates and currency

- Units go with numbers: "12.48M tokens", not "12.48M".
- Indonesian formats: "Rp12.500" (no space, dot for thousands, comma for decimals: "Rp1.250,50"); dates "12 Nov 2026"; 24-hour time "14.30".
- English formats: "$1,234.50"; "Nov 12, 2026" (US) or "12 Nov 2026"; follow the product's existing choice.
- Use one format throughout a screen and the product.

## Indonesian copy

- Choose "Anda" or "kamu" and keep it everywhere; do not mix them.
- Do not mix languages within a sentence. Keep established technical terms that users already say ("API key", "token", "endpoint") instead of forcing awkward translations.
- Buttons use the base verb: "Simpan", "Buat key", "Isi saldo", "Hapus".
- Allow labels to grow and paragraphs to wrap. When temporary copies are permitted, try `preview_design` with `longerText: 30` as a stress test. Verify the actual Indonesian strings too.

## Copy that sounds machine-written

Remove these and say the concrete thing instead:

- Inflated adjectives: seamless, powerful, robust, cutting-edge, effortless.
- Hype verbs: unlock, elevate, empower, supercharge, revolutionize.
- Stock openings: "In today's fast-paced world", "Whether you're a … or a …".
- Lists of three by habit, and "not only … but also" constructions.
- Exclamation marks and emoji in product UI; colons in every heading ("Analytics: Your Data, Simplified").
- Vague benefits with no specifics. "Faster responses" is weaker than "Answers in under a second for 95 % of requests" when the number is real. Never invent numbers.

## Reviewing copy in a file

1. Run `find_nodes` with `types: ["TEXT"]`, `fullText: true`, `limit: 500` and `withinNodeId` set to the screen. If `omitted` appears, search smaller subtrees. Text can still be cut after 2,000 characters. Read long visible content with `get_code_context` and `expandInstances: true`. Check hidden states separately.
2. Propose changes as a table:

   | Where | Current | Proposed | Why |
   | --- | --- | --- | --- |
   | `12:40` Dialog / Primary | OK | Delete key | Names the action |

3. For a review, wait for approval before applying. Use `save_checkpoint` before changing existing work. Recheck the ids and wording against the current file.
   - Plain text layers: `update_nodes` with `text`. Fonts are handled for you.
   - Text inside instances: set the component's text property (`props`) or override the layer (`texts`) with `update_nodes` on the instance.
   - For a bulk edit or translation, use `sync_copy`. See `references/localization.md` for the file format, conflict checks and how to avoid updating the wrong frame.
4. Check the result. Longer text can wrap or overflow, so read the `check` field and look at a screenshot.
