---
name: accessibility
description: Accessibility at design time in Figma, following WCAG 2.2 level AA - text and non-text contrast, text size and reflow, touch target size, focus and error states, colour-only meaning, and handoff notes for what code must do. Also how to audit a frame with check_design and the read tools without editing it. Read when designing interactive screens or when asked to review accessibility.
---

# Accessibility in designs

Use WCAG 2.2 A and AA to guide web design. A Figma review can identify visible barriers and specify behaviour for code. It cannot establish conformance. For a scoped read-only audit, evidence limits and retests use `references/audit.md`. For keyboard flows, sign-in, forms and status changes use `references/interactions.md`.

## Design checks

### Contrast

- **Text** needs **4.5:1**. For large text (18 pt regular or 14 pt bold, about 24 or 18.67 CSS px), **3:1** suffices. Check the implemented weight and size before taking this allowance. Logotypes, incidental text and inactive controls have exceptions (1.4.3).
- **Non-text** cues needed to identify controls, states and meaningful parts of graphics need **3:1** against adjacent colours (1.4.11). Check the actual boundary or mark. Decorative details can have less contrast.
- **Placeholder and helper text** is still text people read; keep it at 4.5:1. Better still, use a visible label and keep the placeholder as an example only.
- **Disabled controls** are exempt, but they must still look clearly disabled.
- **Both themes**: if the file has Light and Dark modes, check frames in each mode.

### Colour is never the only cue (1.4.1)

- Errors pair colour with an icon and text.
- Links in body text are underlined, or differ from the text by 3:1 and have another cue on hover and focus.
- Status badges carry a word ("Active", "Failed"), not only a colour.
- Chart series are labelled directly or have distinct shapes or patterns.

### Text size and reflow

- As starting points try 16 px body text, 1.5 line height and short lines. WCAG AA sets no single minimum body size.
- Test resizing text up to 200% (1.4.4) separately from reflow at 320 CSS px wide for vertically scrolling pages (1.4.10). Keep two-dimensional scrolling local to content that requires it, such as a wide data grid. Give wrapping text and its parents room to grow. Test user spacing overrides too (1.4.12).

### Targets and spacing

- Aim for **24 × 24 CSS px** or larger for pointer targets (2.5.8). Check exceptions including spacing before calling a smaller target a failure. Measure the hit area around the icon. For comfortable touch targets try 44–48 px as a design goal.

### States

- Show keyboard focus (2.4.7). Ensure author content never fully hides the focused control (2.4.11). Aim to show it all. A contrasting 2 px ring is one design choice. The area and state-change test in 2.4.13 is AAA.
- Errors appear next to the field, say what is wrong and how to fix it, and keep what the user typed (3.3.1, 3.3.3).
- Labels are visible and stay visible while typing (3.3.2). Mark required fields with text ("Required"), or explain the asterisk.

### Content

- Button and link text makes sense on its own: "Download invoice", not "Click here".
- Icon-only buttons need an accessible name; write it in the handoff notes and consider a tooltip.
- Nothing flashes more than three times a second. Large motion needs a reduced-motion version (note it in the spec).

## Handoff notes

In a review return proposed notes in the report. When editing is authorised, `prepare_handoff` can put them on the relevant layers as Dev Mode notes (category "Accessibility").

- Heading levels that describe the hierarchy, for example one H1 followed by H2 sections and H3 subsections.
- Landmarks: header, navigation, main content, footer.
- Reading and focus order, especially where the visual order differs from the layer order.
- Names for icon-only buttons and images that carry meaning; decorative images marked as decorative.
- Live updates, such as a toast or a balance that changes, that a screen reader should announce.

## Auditing a frame (read-only)

Use `check_design` on the agreed id. Follow up with `find_nodes` scoped by `withinNodeId`, `get_node` and `export_node`. Compare only existing states. Skip `preview_design` because it creates temporary copies. Report gaps in coverage, including missing variants and the behaviour that still needs a running product.

For each finding give severity by user impact, criterion, id and path, evidence, smallest fix and a way to retest. Separate observations from suspected risks. For example, a 16 px icon may be in a 44 px button. Report a target issue only after checking its parent and neighbouring controls.

Apply repairs only when requested. Use `save_checkpoint` before editing existing work, `update_nodes` on the affected ids and `check_design` again. `fix_design` can grow overflowing text boxes with `rules: ["text-overflow"]`. It cannot choose a readable colour or confirm keyboard behaviour.
