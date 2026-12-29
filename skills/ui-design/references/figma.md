# Building in Figma

Written for the `figma-bridge` MCP server. With another Figma server the order is the same, the tool names differ.

This skill decides *what* to design. The server's own skills say how its tools work: call `get_skill` with `design-direction` before a new screen, `design-system` before tokens or components, `polish-screen` for craft passes. Where the two disagree about looks, the user's words win, then the file's design system, then this skill.

## Order

1. Confirm file and page with `get_status` and `get_document_info`. Read `get_styles`, `get_components` and a neighbouring screen with `get_node`. In shared sessions see `design-direction`, `references/shared-files.md`. For a review, stay with reads and `export_node`. Skip the edit workflow below, including temporary previews.
2. **Reuse tokens.** If library work is in scope, `make_palette` with a brand colour returns `tokens` for `define_tokens`. Review its notes and existing names before applying. The generated roles include `bg/page`, `text/muted` and `main/solid`. Keep a one-off frame within its brief. Adding shared variables, styles and components affects the file.
3. **Fonts**: `list_fonts` for each candidate before you commit to one.
4. Save a checkpoint with `save_checkpoint` before editing existing work. For a new screen use `build_design` with the large areas and real headings first. Look at it (`screenshot: true`) and check the narrowest width.
5. **Fill in** section by section with `parentId`. Bind colours, gaps, radii and text styles to tokens.
6. Reuse components for repeated patterns and interactive states. Rows with data: one row, then `fill_from_data`. For tables of figures read `data-visualization`, `references/data-checks.md` first.
7. Run `check_design` on the frame. Scope `fix_design` by id and rules. If temporary copies are allowed, try `preview_design` with the widths, modes and `longerText: 40`.
8. **Look** with `export_node`, first the whole frame, then the busiest part at a larger scale.
9. Give the result's id. `show_in_figma` changes selection, zoom and possibly page. Leave the view alone when sharing the canvas.

## Fluid frames

- Inside auto layout: `width: "fill"` for what stretches, a number only for what must not (sidebar, icon, avatar, a column of amounts).
- Columns of a table: the name column fills, the others have a width that fits their longest value.
- Cards side by side: `layout: "grid"` with `columns`, not fixed widths.
- A second frame for the phone or the narrow desktop is a design decision. Do it when the brief asks for it, or say that it is missing.

## Two traps

- A clean `check_design` report covers the rules and layers inspected. Check hierarchy, overlapping labels and artwork in the rendered frame. Report missing visual evidence when the window is hidden.
- For an existing screen respect the requested editing scope. Compare texts and actions before and after, even when working in place.
