---
name: design-system
description: Setting up, extending or auditing a design system in Figma through this bridge - variable collections (primitives, semantic tokens with Light/Dark modes, spacing and radius), text and effect styles, and components with variants and properties - with define_tokens and create_component_set, and how to audit, replace and export tokens. Read when a file has no tokens yet, when adding tokens or components, or when asked to tidy a design system.
---

# Design systems in Figma

A design system here means three things living in the file: **variables** (colours and dimensions), **styles** (text and effects), and **components** (with variants and properties). Screens built with `build_design` bind to all three, so the quality of the system decides how consistent and changeable every screen is.

## 1. Start from what exists

- `get_styles` lists variable collections with their modes and values, and the text and effect styles.
- `get_components` lists components and component sets, with properties, variant options and descriptions.
- Look for a foundations or components page with `get_document_info`, and follow its naming.

Extend what is there. Do not create a second palette or a parallel set of spacing tokens. When the existing names are inconsistent, report it and ask before renaming anything.

## 2. Structure

**Primitives** (one collection, one mode). Raw values, never bound in screens directly:

- `blue/500`, `gray/0` … `gray/900`, `red/500`, and so on.

**Theme** (semantic tokens, modes Light and Dark). Each one is an alias of a primitive; screens bind to these:

- `bg/canvas`, `bg/surface`, `bg/subtle`
- `text/primary`, `text/secondary`, `text/inverse`
- `border/default`, `border/strong`
- `accent/default`, `accent/hover`, `accent/on` (text on the accent colour)
- `success/text`, `success/subtle`, `warning/…`, `danger/…`

**Dimension** (one mode):

- `space/4` … `space/96` on a 4 or 8 point scale.
- `radius/sm`, `radius/md`, `radius/lg`, `radius/full`.

**Text styles** by role, using one or two families. Give each a size, a line height in pixels, and letter spacing:

- `Display/…`, `Heading/H1` … `H3`, `Body/Base`, `Body/Small`, `Label/Small`, `Mono/Base`.

**Effect styles**: `Elevation/1` … `3`, `Focus/Ring`.

**Naming**: use slash groups. Name tokens by role, not by appearance (`text/secondary`, not `gray-text`), so that Dark mode and rebrands do not make the names wrong.

## 3. Creating tokens

`define_tokens` creates and updates variables, modes, scopes and styles from one spec, matched by name. Run it with `dryRun: true` first on a file that already has tokens; run it again later to change values. It never deletes or renames.

```json
{
  "collections": [
    { "name": "Primitives", "variables": { "gray/0": "#FFFFFF", "gray/100": "#F6F8FA", "gray/300": "#D1D9E0", "gray/600": "#59636E", "gray/900": "#1F2328", "blue/300": "#58A6FF", "blue/500": "#0969DA" } },
    {
      "name": "Theme",
      "modes": ["Light", "Dark"],
      "variables": {
        "bg/surface": { "value": { "Light": "{gray/0}", "Dark": "{gray/900}" }, "scopes": ["FRAME_FILL", "SHAPE_FILL"] },
        "text/primary": { "value": { "Light": "{gray/900}", "Dark": "{gray/0}" }, "scopes": ["TEXT_FILL"] },
        "text/secondary": { "value": { "Light": "{gray/600}", "Dark": "{gray/300}" }, "scopes": ["TEXT_FILL"] },
        "border/default": { "value": { "Light": "{gray/300}", "Dark": "{gray/600}" }, "scopes": ["STROKE_COLOR"] },
        "accent/default": { "value": { "Light": "{blue/500}", "Dark": "{blue/300}" }, "scopes": ["ALL_FILLS", "STROKE_COLOR"] }
      }
    },
    {
      "name": "Dimension",
      "variables": {
        "space/4": { "value": 4, "scopes": ["GAP"] },
        "space/8": { "value": 8, "scopes": ["GAP"] },
        "space/16": { "value": 16, "scopes": ["GAP"] },
        "space/24": { "value": 24, "scopes": ["GAP"] },
        "radius/md": { "value": 8, "scopes": ["CORNER_RADIUS"] },
        "radius/full": { "value": 999, "scopes": ["CORNER_RADIUS"] }
      }
    }
  ],
  "textStyles": {
    "Heading/H1": { "weight": 600, "size": 28, "lineHeight": 36 },
    "Body/Base": { "size": 14, "lineHeight": 22 },
    "Label/Small": { "weight": 500, "size": 12, "lineHeight": 16 }
  },
  "effectStyles": { "Elevation/1": { "y": 1, "blur": 2, "color": "#1F242914" } }
}
```

- **Scopes** decide where Figma offers a token. Set them on semantic tokens, so `text/primary` does not show up for borders. `fix_design` uses them too, to pick the right token.
- **Names in code**: `"codeSyntax": { "web": "var(--bg-surface)" }` when the project already has names; `get_code_context` and `export_tokens` then use them.
- **Fonts** other than Inter: check with `list_fonts` first.
- **Dark mode**: some Figma plans allow only one mode per collection. The result then lists `skippedModes`; the rest is created. Tell the user that Dark mode needs a plan with more modes.
- To see a frame in Dark mode without changing it, use `preview_design` with `modes: ["Dark"]`. To keep it in Dark mode, call `frame.setExplicitVariableModeForCollection(collection, modeId)` in `execute_code`, passing the collection object.

## 4. Components

1. **Build each variant** with `build_design`, using tokens throughout. Use the same layer names in every variant (such as "Label" and "Icon"), so properties and overrides line up.
2. **Combine them** with `create_component_set`. It also connects properties to the layers with the given name:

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
3. **States as variants**: Default, Hover, Focus, Pressed and Disabled for anything interactive; Error for inputs; sizes such as S, M, L when needed. The Focus variant needs a visible ring (see `get_skill` with name `accessibility`). To make a variant from another one, copy it with `edit_layers` and a new name such as `Kind=Primary, State=Hover`, then change the copy.
4. **Icons**: use the file's own icon components when it has them. Otherwise `find_icons` finds one by meaning, and `build_design` places it with `"icon": "search"`.
5. **Describe the rules** in `description`: when to use it, when not to, and limits ("one per view").
6. **Verify**: `get_components` should show the properties and variant options. Then place one with `build_design` (`type: "instance"`, `variant`, `props`) to check it behaves.

## 5. Auditing and tidying an existing system

Work read-only, then report:

- `audit_design_system`: tokens, styles and components nobody uses, tokens with the same value, components without a description or missing states.
- `check_design` on representative screens: `unlinked-token` warnings show values that equal a token but are not linked to it; `off-palette` shows colours outside the system.
- `get_styles`: primitives bound directly in screens, gaps in the spacing scale, text styles with near-identical sizes.
- `find_nodes` with types `["FRAME"]` on a screen: many layers named "Frame" are worth reporting too.

After the user agrees:

- `fix_design` links colours and texts that match exactly one token or style. What matches several is listed in `needsDecision`.
- To merge duplicates, move every use with `replace_usages` (first with `dryRun: true`), then check with `find_usages` that nothing is left before asking to delete the old one.
- `export_tokens` writes the tokens into the code project as CSS, a Tailwind theme or JSON.

## 6. Safety

- Call `save_checkpoint` before changing tokens or components that screens already use.
- Renaming a variable or style is safe, because bindings use ids. **Deleting** one breaks every binding, so look at `find_usages` and never delete without asking. In a published library, other files may use a token that is unused here.
- Editing a main component changes every instance in the file. Say so before doing it.
