---
name: design-system
description: Setting up, extending, documenting, governing or auditing a design system in Figma - variables (primitives, semantic tokens with Light/Dark modes, brands, spacing, radius), text and effect styles, and components with variants and properties - with define_tokens and create_component_set, up to the level a company needs (component quality bar, documentation pages, versions, deprecation, W3C token format). Read when a file has no tokens yet, before adding tokens or components, or when asked to tidy, document or roll out a design system.
---

# Design systems in Figma

Screens bind to three things in the file: **variables** (colours and dimensions), **styles** (text and effects), and **components** (with variants and properties). A company also needs the rules around them.

| Job | Read |
| --- | --- |
| Tokens and components for one product | This page |
| Several brands, contrast or density modes, token names, the W3C format | `references/tokens.md` |
| A component others will build with: anatomy, states, properties, quality bar | `references/components.md` |
| Pages that explain the system | `references/documentation.md` |
| Who decides, versions, deprecation, rollout, health | `references/governance.md` |
| Pilot a replacement and verify the impact | `references/migration.md` |

Do only the part that was asked: a button does not need a whole library around it.

## 1. Start from what exists

`get_styles` (variables, modes, styles), `get_components` (properties, variants, descriptions) and `get_document_info` (pages) show what is there. Extend it: no second palette, no parallel spacing tokens. Report inconsistent names and ask before renaming. If code and Figma differ, show both and ask which one wins.

## 2. Structure

**Primitives** (one collection, one mode). Raw values, never bound in screens directly: `blue/500`, `gray/0` … `gray/900`.

**Theme** (semantic tokens, modes Light and Dark). Each is an alias of a primitive; screens bind to these:

- `bg/canvas`, `bg/surface`, `bg/subtle`; `text/primary`, `text/secondary`, `text/inverse`
- `border/default`, `border/strong`; `accent/default`, `accent/hover`, `accent/on` (text on the accent)
- `success/text`, `success/subtle`, `warning/…`, `danger/…`

**Dimension** (one mode): `space/4` … `space/96` on a 4 or 8 point scale, and `radius/sm`, `radius/md`, `radius/lg`, `radius/full`.

**Text styles** by role, one or two families, each with a size and a line height in pixels: `Display/…`, `Heading/H1` … `H3`, `Body/Base`, `Body/Small`, `Label/Small`, `Mono/Base`.

**Effect styles**: `Elevation/1` … `3`, `Focus/Ring`.

**Naming**: slash groups, by role and not appearance (`text/secondary`, not `gray-text`), so Dark mode and rebrands do not make them wrong.

## 3. Creating tokens

`define_tokens` matches by name. Use `dryRun: true` first. A new name creates a token. Check mode names too, since an initial “Mode 1” can be renamed.

```json
{
  "collections": [
    { "name": "Primitives", "variables": { "gray/0": "#FFFFFF", "gray/300": "#D1D9E0", "gray/600": "#59636E", "gray/900": "#1F2328", "blue/300": "#58A6FF", "blue/500": "#0969DA" } },
    { "name": "Theme", "modes": ["Light", "Dark"], "variables": {
      "bg/surface": { "value": { "Light": "{gray/0}", "Dark": "{gray/900}" }, "scopes": ["FRAME_FILL", "SHAPE_FILL"] },
      "text/primary": { "value": { "Light": "{gray/900}", "Dark": "{gray/0}" }, "scopes": ["TEXT_FILL"] },
      "text/secondary": { "value": { "Light": "{gray/600}", "Dark": "{gray/300}" }, "scopes": ["TEXT_FILL"] },
      "border/default": { "value": { "Light": "{gray/300}", "Dark": "{gray/600}" }, "scopes": ["STROKE_COLOR"] },
      "accent/default": { "value": { "Light": "{blue/500}", "Dark": "{blue/300}" }, "scopes": ["ALL_FILLS", "STROKE_COLOR"] }
    } },
    { "name": "Dimension", "variables": {
      "space/8": { "value": 8, "scopes": ["GAP"] },
      "space/16": { "value": 16, "scopes": ["GAP"] },
      "radius/md": { "value": 8, "scopes": ["CORNER_RADIUS"] },
      "radius/full": { "value": 999, "scopes": ["CORNER_RADIUS"] }
    } }
  ],
  "textStyles": {
    "Heading/H1": { "weight": 600, "size": 28, "lineHeight": 36 },
    "Body/Base": { "size": 14, "lineHeight": 22 },
    "Label/Small": { "weight": 500, "size": 12, "lineHeight": 16 }
  },
  "effectStyles": { "Elevation/1": { "y": 1, "blur": 2, "color": "#1F242914" } }
}
```

- **Scopes** decide where Figma offers a token, so `text/primary` does not show up for borders. Set them on semantic tokens; `fix_design` uses them to pick the right one.
- **Names in code**. Set `"codeSyntax": {"web":"var(--bg-surface)"}` and verify the CSS with `export_tokens`.
- **Fonts** other than Inter: check with `list_fonts` first.
- **Dark mode**. Report `skippedModes` if the plan limits modes. When temporary copies are allowed, try `preview_design` with `modes: ["Dark"]` if present.

## 4. Components

1. **Build each variant** with `build_design`, using tokens throughout. Use the same layer names in every variant ("Label", "Icon"), so properties and overrides line up.
2. **Combine them** with `create_component_set`. It also ties properties to layers by name:

   ```json
   {
     "name": "Button",
     "description": "Primary for the main action, one per view. Secondary for alternatives.",
     "variants": [
       { "nodeId": "10:24", "props": { "Kind": "Primary", "State": "Default" } },
       { "nodeId": "10:26", "props": { "Kind": "Secondary", "State": "Default" } }
     ],
     "properties": [
       { "name": "Label", "type": "text", "layer": "Label" },
       { "name": "Show icon", "type": "boolean", "layer": "Icon", "default": false }
     ]
   }
   ```

   For a swappable icon, the layer must be an *instance* of an icon component: `{ "name": "Icon", "type": "swap", "layer": "Icon", "options": ["Icon/Search", "Icon/Plus"] }`. To add variants or properties later, pass `componentId`.
3. **States as variants**: Default, Hover, Focus, Pressed and Disabled for anything interactive; Error for inputs; sizes (S, M, L) when needed. The Focus variant needs a visible ring (see the `accessibility` skill). To derive a variant, copy one with `edit_layers` and a new name such as `Kind=Primary, State=Hover`, then change the copy.
4. **Icons**: use the file's own icon components first. Otherwise look a name up with `find_icons` and use `"icon": "search"` in `build_design`.
5. **Describe the rules** in `description`: when to use it, when not to, and limits ("one per view").
6. **Verify**: `get_components` should show the properties and variant options, and an instance placed with `build_design` (`type: "instance"`, `variant`, `props`) should behave.

## 5. Auditing and tidying

Only read, then report: `audit_design_system` (unused, duplicate, undescribed, missing states), `check_design` on typical screens (`unlinked-token`, `unlinked-number`, `off-palette`, `default-name`), `find_usages` for primitives bound in screens.

After the user agrees:

- `fix_design` with `rules: ["unlinked-token", "unlinked-number", "unstyled-text"]` links exact single matches; `needsDecision` has the rest.
- Pilot `replace_usages` with `withinNodeId` and `dryRun: true`. Check aliases and overrides before wider changes.
- `export_tokens` writes CSS, a Tailwind theme or JSON into the code project.

## 6. Safety

- `save_checkpoint` before changing tokens or components that screens use.
- Renaming can break code. Get approval before deletion. A local scan cannot exclude use by other files.
- Editing a main component changes every instance. Say so first.
