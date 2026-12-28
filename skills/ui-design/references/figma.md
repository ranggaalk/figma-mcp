# Building in Figma

Written for the `figma-bridge` MCP server. With another Figma server the order is the same, the tool names differ.

This skill decides *what* to design. The server's own skills say how its tools work: call `get_skill` with `design-direction` before a new screen, `design-system` before tokens or components, `polish-screen` for craft passes. Where the two disagree about looks, the user's words win, then the file's design system, then this skill.

## Order

1. `get_status`, then `get_document_info`, `get_styles`, `get_components`; `get_node` on a neighbouring screen. For an existing design `save_checkpoint`.
2. **Tokens first**: `define_tokens` with roles (`bg/page`, `text/muted`, `accent/base`), a spacing and a radius scale, and text styles. `make_palette` with the brand colour returns a checked light and dark collection to pass on. For one product its flat collection of roles is enough; the primitives and aliases of `design-system` pay off with several themes or brands. A file's own structure and names win. Name number tokens after their use (`space/16`, `radius/8`) so that the checks can match them.
3. **Fonts**: `list_fonts` for each candidate before you commit to one.
4. **Skeleton**: one `build_design` call with the large areas and real headings only. Look at it (`screenshot: true`), and at the narrowest width with `preview_design`. Change the structure now; later it costs ten times as much.
5. **Fill in** section by section with `parentId`. Bind colours, gaps, radii and text styles to tokens.
6. **Components** for what appears three times or has states. Rows with data: one row, then `fill_from_data`.
7. **Check**: `check_design` on the whole frame, `fix_design` for the certain ones, `preview_design` with the widths, modes and `longerText: 40`.
8. **Look** with `export_node`, first the whole frame, then the busiest part at a larger scale.
9. `show_in_figma`; remove your drafts, name what is left.

## Fluid frames

- Inside auto layout: `width: "fill"` for what stretches, a number only for what must not (sidebar, icon, avatar, a column of amounts).
- Columns of a table: the name column fills, the others have a width that fits their longest value.
- Cards side by side: `layout: "grid"` with `columns`, not fixed widths.
- A second frame for the phone or the narrow desktop is a design decision. Do it when the brief asks for it, or say that it is missing.

## Two traps

- A clean `check_design` report means no measurable fault. It does not mean that anything leads, or that the screen has a character. Step 8 is not optional.
- An existing screen: work on a copy to its right, and compare the texts of both when you are done.
