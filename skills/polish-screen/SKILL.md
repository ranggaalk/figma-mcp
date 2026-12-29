---
name: polish-screen
description: Make a finished or existing Figma screen look crafted instead of generic or AI-made, without changing what it says. Work on a copy, measure with check_design, fix in five passes (spacing, corners, alignment and icons, type, content), then compare with the original once. Read when asked to polish, refine or clean up a screen.
---

# Polishing a screen

Small faults make a screen look generic: uneven gaps, corners that do not fit, text that just misses a line. Repair those and leave the rest alone. If the composition itself is the template (equal cards, boxes in boxes, nothing leads), these passes are not enough: read `ui-design` and its file `references/rework.md` first.

If the screen follows the file's design system, fix only what departs from it. "No change needed" is a valid result.

## 1. Copy the screen

A screen you just built needs no copy: go to 2.

1. Confirm the file with `get_status`. Use the supplied id or resolve the intended frame once with `get_selection` or `find_nodes`. Read it with `get_node`. In a shared file follow `design-direction`, `references/shared-files.md`.
2. If the design is not yours, call `save_checkpoint`.
3. Copy it with `edit_layers`, to x = the original's x + width + 100:
   `{"operations":[{"action":"copy","nodeId":"1:2","x":1540,"y":0,"name":"Dashboard (polished)"}]}`
   Use `done[0].copies[0]` for all further calls. If that spot is taken, leave out x and y on the page. Check the parent before copying inside a section or frame. In auto layout another child can move existing ones.
4. Change only the copy. Main components, variables and styles are shared: report what should change there.

If the user wants it in place, still copy, name the copy "(before)", polish the original, and delete that copy after step 5. Skip it only where a copy would move its neighbours, as in auto layout: then capture the original with `export_node` and record text and actions before editing. In a review only, report proposed changes and skip all writes.

## 2. Measure

- `check_design` with `maxIssues: 200` on the frame you polish: read `issues`, and `measured`, the values the screen uses. Trust these over a screenshot.
- `get_styles` for the file's tokens.

Take values from the tokens first, then from what the screen repeats most, then from the numbers below.

For edits, run `fix_design` with the target `nodeId`, `dryRun: true` and only the permitted `rules`. Check the proposed changes against the brief before applying the same scope with `dryRun: false`.

## 3. Five passes

Do each pass for the whole screen, in one `update_nodes` call if possible.

1. **Spacing** (`padding-eaten`, `grouping`, `sibling-mismatch`, `unlinked-number`). Gaps with the same job are equal. The gap between groups is at least 1.5× the gap inside them, and a heading has more space above it than below. If one `gap` does both, build an empty frame there (`build_design` with `parentId`, `index`, `"width": "fill"` and a smaller gap) and move heading and content in with `edit_layers`.
2. **Corners** (`nested-radius`, `invisible-surface`). Where `nested-radius` is reported, use the radius it names (outer radius − the space between the edges). Other inner corners are fine. Elsewhere, one radius per role. A surface nobody can see gets a visible fill or border, or loses its fill.
3. **Alignment and icons** (`near-alignment`, `icon-size`). Rows of one kind start on one line; move the few to the many. One icon size and one line weight per role: `width`, `strokeWeight`, `color` on the icon.
4. **Type** (`focal-point`, `small-text`, `uppercase-labels`). If two texts compete, make the one the screen is about at least 1.2× the other; equal figures side by side are fine. Use the file's text styles and colours, not below 12 px. Small capitals nobody chose become sentence case: new `text` if typed in capitals, else `textCase: "none"`, both with `letterSpacing: 0`.
5. **Content** (`duplicate-heading`, `mixed-formats`). One notation per kind of value. Rename a repeated heading only if its content shows the right name; otherwise report it. For wording, read `ux-writing`.

Info findings can be deliberate: uppercase labels or equal cards are a fault only when nobody chose them. Keep what the brand or neighbouring screens use. Do not trade one trend for another, or decorate what you just cleared.

## 4. What must stay

Keep information, numbers, actions, section order, brand colours and fonts. Use `get_code_context` with `nodeId` and `expandInstances: true` on both versions. Compare visible text by role and destination, including repeated labels. Follow any truncation note by reading subtrees. If scripts are allowed, this optional `execute_code` check compares the visible strings of two frames, the untouched one first. It misses a price swapped between two rows.

```js
const texts = (n) => (!n.visible ? [] : n.type === "TEXT" ? [n.characters] : [].concat(...(n.children || []).map(texts)));
const before = texts(await figma.getNodeByIdAsync("1:2"));
const added = texts(await figma.getNodeByIdAsync("1:90"));
const lost = before.filter((t) => !added.includes(t) || !added.splice(added.indexOf(t), 1));
return { lost, added };
```

Each entry must be a change you meant.

## 5. Compare once

Run `check_design` again: no new errors or warnings. That does not mean the design is good, so look at both versions with `export_node`:

- What do you see first, and is it what the screen is for?
- Can you tell the groups apart without reading?
- Is anything emptier, tighter or weaker than before?
- Are all charts, images and buttons still there?

Repair what got worse, or put the old values back. One round, then stop. If the Figma window is hidden, say this look is pending.

## 6. Report

Give ids and changes per pass, with numbers ("card padding 14, 16, 18 → 16"), what you left alone and why, and what needs the user's eye. Use `show_in_figma` only if moving the view is appropriate.
