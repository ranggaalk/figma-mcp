---
name: design-direction
description: Plan and build Figma screens and flows with the file's design system, build_design and check_design. Includes responsive layout tests, working in a shared file with other agents and recovering from interrupted edits. Read before creating a new screen or major section, or when continuing work after a timeout.
---

# Designing a screen

Read `ui-design` first: it finds the idea and the look. This skill covers how to plan and build it with these tools.

## 1. Understand the job

Write down, in one or two sentences, before touching the canvas:

- **Who** uses this screen and in what situation (first visit, daily use, something went wrong).
- **What they came to do**: the one task the screen exists for.
- **What they must see first**, and what can wait.

If the brief is thin, make reasonable assumptions and state them in your reply.

Use the facts you were given, in the product's language, and fill the rest of a mockup with believable content: names, amounts, dates, one very long value, an empty list. Say in your report what is invented, not on the screen. Keep private records out.

## 2. Read the file before designing

1. `get_status` first. Confirm file, page and visibility. For shared files, multiple connections or an interrupted edit, read `references/shared-files.md` before writing.
2. `get_document_info`: pages and existing screens. Look for screens your new one sits next to.
3. `get_styles`: variables (and their modes, such as Light/Dark), text styles, effect styles.
4. `get_components`: components with their properties and variant options. Read their descriptions; they often hold usage rules ("one primary button per view").
5. If related screens exist, read one with `get_node` at depth 2 to learn the shell: sidebar width, page padding, section spacing, how cards and headers are built. Reuse it. Consistency with the rest of the product beats novelty.

If the file has no design system, either set up a small one first (skill `design-system`) or keep to a short, consistent set of values and say that you did.

## 3. Plan, then check the plan

Before building, write a short plan in your reply:

- **Layout**: the structure in a few lines, or a tiny ASCII sketch.
- **Hierarchy**: the single primary action, the primary information, and what is secondary.
- **Tokens and components**: which variables and styles you will use for background, surfaces, text roles, accent, borders, spacing and radius; which components and variants.
- **One distinctive element** that comes from the subject matter: a chart that tells the key story, a strong typographic number, a well-chosen illustration slot. Not decoration for its own sake.

Then compare the plan with the brief and the list below, and change anything that is there only by habit.

### Defaults that make work look generic

- Every section as an identical white card with the same shadow and padding.
- Three equal feature cards (icon, title, two lines) as the default answer to any content.
- Centring everything; a large hero with a vague slogan.
- Gradient blobs, glass effects, neon on dark, purple-to-blue gradients, unless the brand uses them.
- Small uppercase labels above every heading; light grey text used for anything "secondary".
- Numbered markers (01, 02, 03) when the order means nothing; emoji standing in for icons.
- Badges and pills sprinkled for colour; colours without meaning (green that does not mean success).
- Filler copy: "Unlock the power of…", "Seamless experience", invented metrics.

## 4. Build

- Build a screen with one `build_design` call, or the shell first and then each large section with `parentId`. Smaller calls give clearer errors and faster retries.
- Bind values instead of typing them: `{ "variable": "…" }` for colours, gap, padding and radius; `textStyle` for text; `effectStyle` for shadows; `type: "instance"` for anything a component already covers. Use hex values only when the file has no token for that role.
- Name layers by role ("Header", "Plan usage", "Primary action"), never "Frame 12".
- Common screen sizes: 1440 wide for desktop, 390 for mobile. Let the height hug the content unless you are showing a single viewport.
- Inside the screen, use auto layout throughout. `width: "fill"` for content that should stretch; `align: "space-between"` to push items to opposite edges; absolute positioning only for overlays.
- Use `layout: "grid"` with `columns` such as `[240, "fill"]` for shared tracks. For breakpoints, wrapping and test cases read `references/responsive.md`.
- Icons: use the file's own icon components first, otherwise `find_icons` and `{ "type": "svg", "icon": "search" }`.
- For overlays and marks that sit on an edge (an active-tab bar, a badge on a corner, a rule mark), use `absolute: true` with `x`, `y` and `constraints`, for example `{ "horizontal": "stretch", "vertical": "bottom" }`, so they follow the frame when its size changes.
- A frame's border takes layout space: in an auto-layout frame built here, a 1px stroke moves the children in by 1px. Do not add padding for it as well.
- **Spacing**: take values from the scale, and keep gaps inside a group smaller than gaps between groups (for example 8 inside a field, 16 between fields, 32 between sections).
- **Type**: stay within the file's text styles. Body text reads best at 45 to 80 characters per line.
- **States**: for screens that show data, consider the empty, loading and error versions, and what happens with very long values.
- Repeating content: design one card or row, then `fill_from_data` repeats it with the records. For tables of figures read `data-visualization`, for a working prototype `design-handoff`.

## 5. Review

1. Read any `check` returned by `build_design` or `update_nodes`. Verify warnings against the visible design and repair confirmed problems within scope.
2. Look at the result: `screenshot: true` on the build call, or `export_node`.
   - Does the primary action stand out, and only one?
   - Squint test: is the hierarchy clear from the shapes alone?
   - Is anything cut off, cramped, or floating without a reason?
   - Does it belong next to the neighbouring screens?
3. Run `check_design` on the finished frame. Preview eligible changes with `fix_design` using the frame id, `rules` and `dryRun: true`. Apply only intended fixes. Use `update_nodes` for individual adjustments.
4. Where temporary copies are allowed, try `preview_design` at supported widths, other modes and `longerText: 40`. Check existing frames only in a read-only review.
5. For the finishing touches (spacing, corners, alignment, type), follow sections 2 and 3 of the `polish-screen` skill (`get_skill`), without a copy.

If the Figma window is hidden, screenshots are skipped. Say that the visual check is still pending; do not claim the design looks right without having seen it.

## 6. Changing existing designs

- Call `save_checkpoint` before changing a design you did not just create.
- When you come back to a design, `get_changes` shows what the user changed in the meantime. Keep those changes.
- Make targeted changes with `update_nodes`, and keep the rest of the screen as it is.
- When turning on auto layout for an existing frame, also set width and height ("hug" to fit the content), or the cross axis keeps its old size and can cut content off.
- Use `edit_layers` to delete, move, copy or reorder layers, also to reuse a section from another screen (in `execute_code`: `h.clone(node, { parent })`, not `node.clone()`). A plain clone moved into a frame with another variable mode keeps the colours of the mode it came from. `check_design` reports this as `stale-variable`; `h.refreshVariables(node)` repairs it.

## 7. Report

Give the frame name and id, decisions, assumptions and unverified cases. Use `show_in_figma` only when changing the user's view is welcome.
