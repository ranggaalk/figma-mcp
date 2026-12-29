# Documentation people use

People come with one of three questions: which one do I use, how do I use it, may I change it? Answer those first; history and philosophy come last, if at all.

## Where it lives

- **The description** of each component (`create_component_set`, with `componentId` for an existing one) and token (`define_tokens`): one to three sentences. For components it is the text everybody meets, in the assets panel and in `get_components`. Start here; without it no page helps. Token descriptions show in Figma and in the exported JSON, not in `get_styles`.
- **A page in the library file** next to the component: examples that are real instances, so they never go out of date.
- **The code side** (Storybook or similar): behaviour, code, tests. Link the two with `prepare_handoff`.

Write a fact in one place and link to it from the others.

## A component page

Same order on every page, so that people learn where to look:

1. **Name, status, one sentence** on what it is for.
2. **Live example**: the default, large.
3. **When to use it, and what to use instead**: name the other component.
4. **Variants**, each with its reason. "Secondary: beside a primary, for the alternative."
5. **Anatomy** with numbered parts.
6. **States.**
7. **Content**: wording, longest text, examples (see `ux-writing`).
8. **Behaviour**: small screens, keyboard, focus, screen reader.
9. **Do and do not**: two to four pairs of pictures, each with the reason under it.
10. **Properties**: name, type, default, name in code.
11. **Changes**: version, date, what, what to do.

A small component needs 1–4 and 11. An empty heading is worse than none.

**Status words**, the same everywhere: *Draft* (may change without notice), *Ready*, *Deprecated* (what replaces it, until when).

## Foundation pages

| Page | Shows |
| --- | --- |
| Colour | Each semantic token on its real background with its contrast, per mode; which pairs belong together. Primitives at the end, marked "not in screens" |
| Type | Each style with a real sentence, its use, size and line height |
| Space and shape | The scale, and the rule for choosing: inside a group, between groups, around the page |
| Icons | Size, stroke, where they come from, how to ask for a new one |
| Layout | Widths, columns, breakpoints, margins |
| Words | Voice, terms, formats (`copywriting`, `references/voice.md`) |

## Rules that help

A rule has a reason and an edge.

| Weak | Useful |
| --- | --- |
| Use buttons consistently | One primary button per view. If two actions are equally important, both are secondary |
| Keep labels short | Up to three words, starting with a verb. Longer: use a link in the text |
| Use the danger colour with care | Only for what cannot be undone. Leaving a page is not dangerous |

Examples use content from the product: a real order, a long name, an empty list. Nobody can judge "Label" and "Lorem ipsum".

## Building the pages

1. Read what exists: `get_components`, `get_styles`, and one finished page, whose layout you copy.
2. Take facts from the file, not from memory: properties and variants from `get_components`, contrast from `make_palette` with `pairs`. What you cannot find is an open question, not a guess.
3. Build one page with `build_design`, using the system's own tokens and styles, with components as instances. Show it to the user before making the other twenty.
4. For many pages alike, make the page header, the "do" card and the "do not" card into components first.
5. `check_design` on each page. Then ask: can someone new choose the right component within a minute?

## Upkeep

- A change to a component and to its page are one piece of work.
- Look through all pages a few times a year. A page that is wrong costs more trust than one that is missing.
- Questions that come up twice in chat belong on the page.
- Agents read this too: clear names and complete descriptions are what lets them pick the right component.
