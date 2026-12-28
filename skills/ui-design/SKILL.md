---
name: ui-design
description: Design, redesign, tidy up or review user interfaces with a designer's judgement, such as app screens, dashboards, forms, landing pages, mobile apps and components, in Figma or in code (HTML, React, Tailwind, SwiftUI). Use it whenever someone asks to make, build, mock up, restyle or improve something people will look at and use, or says a screen looks generic, plain, messy or AI-made, even when they never say 'design'. Also for Indonesian requests such as desain, bikin tampilan, buatkan halaman, landing page atau dashboard, percantik, rapikan, kurang menarik, biar tidak kelihatan buatan AI. Read it before the first frame or line of CSS. Not for backend work, slide decks, documents or a single chart in a report.
---

# UI design

Building goes fast; what goes wrong is what was decided too fast or not at all: a page without an idea of its own, one width that works, a tidy layout where nothing leads.

Talk to the user in their language. Paths to `references/` and `scripts/` are relative to this skill's folder.

## 1. Which job is it?

| Job | Sounds like | May change | Read |
| --- | --- | --- | --- |
| **New** | "buatkan halaman…" | everything the brief leaves open | `references/direction.md` |
| **Rework** | "looks AI-made / boring", "percantik", "kurang bagus" | composition, hierarchy, sizes, surfaces | `references/rework.md` |
| **Tidy** | "rapikan", and the composition is sound | spacing, corners, alignment, type details | `references/rework.md`, craft passes |
| **Extend** | a new screen in an existing product | only what the product has no answer for | its own screens and tokens |
| **Review** | "gimana menurutmu" | nothing; report | `references/critique.md` |

Tell rework from tidy by looking, not by the verb: perfect spacing on a weak composition is still the same template.

In every job but New these stay: information, data, actions and the brand (logo, colour, typeface). If the brand is the problem, say so; do not change it on the quiet.

## 2. Get the facts

- **The five-second sentence**: "After five seconds [who] knows ___, and then does ___."
- **What exists**: tokens, components, neighbouring screens, the code's stack. Look before asking.
- **Only true facts.** No promises, choices or qualities the client did not state. A figure you work out needs parts that are all given and one way to read them. If a fact is missing, say so or lead people to ask.
- **The content, ranked**, before any layout: believable names, amounts and dates, one very long value, one zero. The ranking is the hierarchy.

Ask only what changes the direction and cannot be found or assumed.

## 3. An idea first, then the style

For Extend, the product's look is the direction. For Rework and Tidy, the idea is what leads and how the data is drawn, inside the brand.

In blind comparisons craft was level, and the design with an idea from its subject won: courts drawn as courts in a booking app, showing the floor, then the players who split the cost, then the tick when paid; six sewing machines joined by one red thread for a course of six called Red Thread. Designs that only avoided clichés were tidy and cool, and mostly lost.

The picture need not be a drawing. An app for watching AI agents work fell flat with small illustrations of each job; it convinced once the real report, table and letter were on the screen, with a cursor where the agent was.

1. **Collect** the subject's objects, places, tools and movements, the meaning of the name, the facts in the brief.
2. **Find one picture, object or arrangement that tells two or three of those facts without words.** Write down five; keep the one that needs least explaining and could not serve another business. The obvious one may be right.
3. **Show the real thing if it can be shown**: the document, message, photo or table itself, large enough to read. Draw only what has no picture of its own.
4. **Give it work**: to choose, to explain, to confirm, through the whole page. If it can only decorate, look further.
5. **Compare it with the plain version.** What would an ordinary good screen show at first glance that yours no longer does: a real map, both prices, today's income? Put it back.
6. **Fit the person.** Inviting for what people join or buy, calm for a tool used all day. Speak to newcomers when they are the customers.
7. **Then the style**, taken from the idea: type voice, colour, density. Check it for reflexes: for six unrelated products, twice each, one model chose a yellow or amber accent eleven times out of twelve, and deep navy, teal or green eleven times. If the idea does not ask for what is on the list in `references/direction.md`, change it. If it does, keep it: fit comes before being different.

Tell the user the idea and its reason in two lines. If they asked for options, show two or three ideas first.

## 4. Foundations before screens

Decide once, as tokens. Numbers are in `references/foundations.md`.

- **Type**: one or two families, five or six clear sizes, tabular figures where numbers are compared.
- **Colour**: neutrals, one main colour, state colours, each with a role. The `make_palette` tool of figma-bridge, or `node scripts/palette.mjs theme <hex>`, makes a light and dark set with checked contrast.
- **Accent**: the strongest colour goes to one thing per view and means one thing in the whole product. Over a fifth of the screen it is a surface, and nothing stands out on it.
- **Space**: gaps inside a group are smaller than gaps between groups.
- **Separation**: space, then a line, then a tone, then a box. Use the weakest that works.

## 5. Compose

What each kind of screen must do first, and how it fails: `references/patterns.md`.

- **Something leads**: about 1.5× the next element, with air around it. Equal cards in a row mean nothing was ranked.
- **Emphasis follows the state.** What is free, or needs action, is loudest; a cancelled row is dim as a whole.
- **What people compare looks the same**: two prices, one size.
- **Say things once, together**: income, spent and left as one split bar, not three cards.
- **A card is an object** to open, move or compare. Sections only need a heading and space.
- **Change the pace**: one dense part, one calm part.
- **Shared edges** for headings and columns, also across a side panel.
- **Fluid from the start**: which columns stretch, which keep their width, what drops below.

## 6. Build

In Figma `references/figma.md`, in code `references/web.md`. Get the large shapes right at two widths before any detail.

## 7. Break it on purpose

Try the narrowest and widest width, text 30–40% longer, the largest number, zero items and very many, the other colour mode. Design the state people worry about first (late, lost, taken, declined): what happened, what now, who said so. Then empty, loading, error, invalid, and the end of the flow: paid, sent, confirmed. Times and sums agree from screen to screen.

## 8. Look at it as a stranger

Look at the picture, not the spec, at full size and very small.

1. What did I see first? Is it number 1 in the ranking?
2. Which idea does it tell without words? Could it be another product? Is the name on it?
3. Would the person it is for feel invited?
4. What is there only because pages like this have it? Take it out; the idea is not one of those.
5. Where do two things compete, collide or nearly line up?
6. Drawings at double size: white on white, floating parts, digits past their edge, groups that run together.

Fix the three worst faults, look once more, stop. More in `references/critique.md`. If you could not look, say so; unseen work is not finished.

## 9. Hand over

Short: what and where, the idea and why, what you assumed, worked out or invented, what is not done. For existing screens also what changed and what you left alone.
