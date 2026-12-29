# Token architecture

## Layers

| Layer | Holds | Example | Bound by |
| --- | --- | --- | --- |
| Primitive | Raw values | `blue/500` | Only other tokens |
| Semantic | A purpose, with modes | `bg/surface`, `text/primary` | Screens and components |
| Component | One part of one component | `button/bg/hover` | That component |

Start with the first two. Add component tokens only when a component has to differ per brand or theme in a way the semantic layer cannot say, or when code already has them. Every layer doubles what must be kept in step.

A semantic token never repeats a raw value: it is an alias. A new raw value starts as a primitive, or it does not exist.

## Names

`group/role/variant/state`, from general to particular, leaving out what is not needed: `text/primary`, `accent/default`, `accent/hover`, `danger/subtle`, `button/bg/hover`.

- By purpose, not by look or place: `danger/text`, not `red-text` or `form-error-red`.
- One word per idea: `default`, not sometimes `base` and sometimes `normal`.
- A colour that carries text has a partner: `accent/default` with `accent/on`. Check each pair at 4.5:1 in every mode.
- No `.`, `{` or `}` in a name and no `$` at the start: the W3C format does not allow them. Names that differ only in capitals collide in code.
- Give every semantic token a `description`: where it is used and where not. To add one to an existing token, repeat its value for every mode: a single value would replace them all.

## Modes, brands, density

A mode answers one question. Give each question its own collection, or the combinations multiply:

| Question | Collection | Modes |
| --- | --- | --- |
| Whose brand? | Brand | Brand A, Brand B |
| Light or dark? | Theme | Light, Dark, and high contrast if needed |
| How tight? | Density | Comfortable, Compact |

Chain them with aliases: `Theme` `accent/default` (Light) → `Brand` `brand/accent-light` → `blue/500`. Screens bind only to `Theme` and `Density`, so a new brand is one new mode in one collection. The number of modes per collection depends on the Figma plan: check before you promise a brand per mode.

In Dark, try lighter raised surfaces, quieter large areas of colour and borders in place of shadows. Check real screens. If temporary copies are allowed, `preview_design` with `modes` applies one mode name per trial across all matching local collections. For Brand B in Dark, start with a frame already set to Brand B and try Dark. Passing both names as a list produces separate trials.

## Scales

- **Space**: 4, 8, 12, 16, 24, 32, 48, 64, 96. If two neighbours cannot be told apart, one goes.
- **Radius**: three steps and `full`. Nested corners: inner = outer − padding.
- **Type**: six to nine text styles. One that is used once is an exception, not a style.
- **Elevation**: two or three, each with a meaning (resting, floating, on top of everything).
- **Motion**: three durations (about 100, 200 and 300 ms) and three curves (enter, leave, move), plus the rule for reduced motion. Figma does not apply them to layers. Document them, and keep them in code or as text variables (`{ "value": "200ms", "type": "string" }`); a plain number would be exported as pixels.
- **Breakpoints and layers (z-index)** belong to code. Name them the same in the documentation.

## The W3C community format

The Design Tokens format reached its first stable version, 2025.10, in October 2025. It is a report of a W3C community group and not a W3C standard, but it is what tools agree on. Files end in `.tokens` or `.tokens.json`.

```
{
  "color": {
    "$type": "color",
    "accent": {
      "$value": { "colorSpace": "srgb", "components": [0.035, 0.412, 0.855], "hex": "#0969da" },
      "$description": "Main actions and links"
    },
    "brand": { "$value": "{color.accent}", "$deprecated": "Use color.accent" }
  },
  "space": { "16": { "$type": "dimension", "$value": { "value": 16, "unit": "px" } } }
}
```

- Units for dimensions: only `px` and `rem`. Durations: `ms` and `s`.
- `$deprecated` takes true or the reason. `$extensions` holds what the format does not know, under a key such as `com.example.tool`.
- Themes are described in a separate resolver file with sets and modifiers, not inside a token.

**What `export_tokens` writes**: `json` has this structure (`$type`, `$value`, aliases, dimensions as value and unit), but not every value is in the 2025.10 form: colours are hex strings, line heights are in pixels, letter spacing is a string, text tokens have the type `string`, and all modes are under `$extensions`. If a tool insists on 2025.10, convert those, or use `css` or `tailwind`.

## One source

Decide where a token is born: Figma or code. The other side is generated. Two places edited by hand drift apart within weeks.

- **Figma first**: `define_tokens` or the user changes, `export_tokens` writes, the change is reviewed like code.
- **Code first**: read the token file, then `define_tokens` with `dryRun: true`, show the differences, apply.
- Set `codeSyntax.web` to the CSS custom property the team uses. Inspect the actual CSS and Tailwind exports. The token map from `get_code_context` uses Figma variable names. JSON references use collection and path. A CSS name alone cannot preserve those references through a rename.
