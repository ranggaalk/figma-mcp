# Components others can rely on

## Does it need to exist?

A component earns its place when the same thing is needed in at least two or three places and means the same in each. Before a new one:

1. Can an existing one do it with a property, or by putting two together?
2. Is it a **pattern** (components arranged for a task, like a filter bar)? Then document the arrangement and do not freeze it.
3. Is it one product's own? Keep it in that product until a second one asks.

Order of building: text and icon → button, link → field, checkbox, radio, switch → tag, badge, avatar → menu, tooltip, dialog, toast → table, navigation, card. Later ones use the earlier ones as instances.

## Write the contract first

Before drawing, a few lines the team agrees on:

- **Purpose** in one sentence, and what to use instead when it does not fit.
- **Anatomy**: the parts, which are required, which may be swapped.
- **Properties**: name, type, options, default. The same names as in code.
- **States**: the table below.
- **Content**: longest text, what happens beyond it, which words.
- **Behaviour**: keyboard, focus, what a screen reader says, small screens.

## Properties

| Use | For | Example |
| --- | --- | --- |
| Variant | A different structure or look | `Kind`, `Size`, `State` |
| Boolean | A part that is there or not | `Show icon` |
| Text | What the label says | `Label` |
| Swap | Which icon or which content | `Icon` |

- Name booleans as something present (`Show icon`), never as a negative (`Hide icon` = false).
- One variant per icon or per label is always wrong: that is a swap or a text property.
- Multiply before you build: 3 kinds × 3 sizes × 6 states = 54. Above about 30, take something out: state only for the main size, the icon as a property, a second component.
- Order options from the default outwards. The first variant is what people get when they drag it in.
- For free content use one swap property named `Content`, with an empty placeholder as its default.

## States

| Kind | Needs |
| --- | --- |
| Anything pressed | Default, Hover, Focus, Pressed, Disabled |
| That takes time | also Loading; the width stays the same |
| Fields | Default, Focus, Filled, Error, Disabled, Read-only |
| Selectable | Off and On, each with Hover, Focus, Disabled; Mixed for a group |
| Showing data | Loading, Empty, Error, very long, very many |
| Can be opened | Closed, Open |

Hover does not exist on touch: nothing may depend on it. A disabled control says nearby why it is disabled. `audit_design_system` reports missing Hover, Focus, Disabled and Error.

## Quality bar

A component is ready when all of this is true. Otherwise its description says "Draft".

- [ ] Every colour, gap, corner and text comes from a token or style (`check_design`: no `unlinked-token`, `unlinked-number`, `unstyled-text`, `off-palette`). Compare the gaps and corners under `measured` with the scale: one that matches no token is not reported.
- [ ] All states of its kind are there, with the same layer names in every variant.
- [ ] Contrast holds in every mode; focus is visible; targets are at least 24 px, 44 px on touch.
- [ ] Inspect the longest text, no text and the narrowest container. Where temporary copies are allowed, try `preview_design` with `widths`, `longerText` and `modes`. Verify 200% text resizing separately in the product.
- [ ] Auto layout throughout: it can fill its parent, and the text box grows.
- [ ] Property names match the code, or a note says how they map.
- [ ] The description says when to use it, when not, and its limits.
- [ ] Someone else built a real screen with it, without asking.

## In Figma

- One page per component or close family: the set, then examples, then notes. Follow the file's own order if there is one.
- Names: `Button`, `Field/Text`, `Icon/Search`. Parts nobody should place on their own start with a dot or underscore (`.Button/Base`), so they are not published.
- Use `create_component_set`. A converted frame gets a new id. Reacquire it with `get_components`. If conversion fails, automatic undo is skipped. Inspect the reported ids, variant membership and properties before continuing. Never resubmit the original frame list blindly.
- Place representative combinations with `build_design` (`type: "instance"`). Exercise the longest label, an icon swap and a hidden optional part together. Switch variants with `update_nodes` and verify overrides with `get_node`.
- For interactive variants see `design-handoff`, `references/prototype.md`. A link can replace an existing interaction.
- Changing a published component: `save_checkpoint`, then `find_usages`, then see `references/governance.md` for which changes break others.
