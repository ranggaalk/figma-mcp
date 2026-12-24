# Reference

The full detail behind [Figma MCP Bridge](../README.md). [Bahasa Indonesia](reference.id.md)

[Setup details](#setup-details) · [After an update](#after-an-update) · [Tools](#tools) · [Common problems](#common-problems) · [Development](#development) · [Limits](#limits)

## Setup details

- **What `bun run setup` does.** It runs `bun install`, `bun run build` and `bun link`. The link puts a global command, `figma-mcp-bridge`, in `~/.bun/bin` (Windows: `%USERPROFILE%\.bun\bin`). It points at this folder, so later builds take effect without linking again.
- **The command is not found.** `~/.bun/bin` has to be on your PATH; Bun's installer adds it to your shell profile. An agent started from a desktop app may not see it. Give the full path there, for example `/Users/name/.bun/bin/figma-mcp-bridge`.
- **Same configuration everywhere.** The command has no path in it, so it is the same on macOS, Linux, WSL and Windows. The `.mcp.json` in this repository already uses it.
- **Figma on Windows, this repository in WSL.** Windows sees the folder as `\\wsl.localhost\<distro>\<repository path>\plugin\`, for example `\\wsl.localhost\Ubuntu-24.04\home\name\Projects\figma-mcp\plugin\`. If Figma cannot read that path, copy `manifest.json`, `code.js` and `ui.html` to a Windows folder and import from there.

## After an update

After pulling a new version and running `bun run build`:

1. Close the plugin window in Figma and run the plugin again.
2. If you imported the plugin from a Windows folder, copy `manifest.json`, `code.js` and `ui.html` there first.
3. Restart the agent session, or reconnect the MCP server (`/mcp` in Claude Code).

While the plugin and the server have different versions, every tool shows a warning.

## Tools

| Group | Tool | What it does |
| --- | --- | --- |
| Read | `get_status` | Connection, file, page, selection, and whether the Figma window is visible |
| | `get_document_info` | Pages, and the top-level nodes of the current page |
| | `get_selection` / `get_node` | Details of the selected nodes, or of one node by id |
| | `find_nodes` | Find layers by name, text or type, in a node, this page or all pages; `fullText` returns whole texts |
| | `get_changes` | What you or a teammate changed since the agent last looked |
| Design system | `get_styles` | Local styles (color, text, effect) and variables; optionally team library variables and styles from the catalog |
| | `define_tokens` | Create or update variables (with Light/Dark modes) and styles from one spec |
| | `get_components` | Components and component sets with their properties and variants, library components already in use, and the library catalog |
| | `create_component_set` | Combine layers into a component with variants, and add text, boolean and swap properties |
| | `find_usages` / `replace_usages` | Find where a token, style or component is used, and replace A with B everywhere |
| | `audit_design_system` | Unused tokens, duplicate values, components without a description or states |
| | `list_fonts` / `find_icons` | Find available fonts, and Lucide icons (offline, in English or Indonesian) |
| | `save_library_catalog` | Save the component and style keys of this library file, so other files can use them |
| Design | `build_design` | Create a frame and everything in it from one JSON spec, inline (`spec`) or from a file (`specPath`) |
| | `update_nodes` | Change the properties of existing nodes, in the same format |
| | `edit_layers` | Delete, move, copy and reorder layers |
| | `fill_from_data` | Repeat one card or row with JSON or CSV data |
| | `sync_copy` | Export all text of a screen to a file, then apply the revised or translated version |
| | `place_image` | Place a PNG, JPEG or GIF as a new rectangle or as the fill of a node |
| | `link_prototype` | Connect buttons to the screens they open in the prototype |
| | `execute_code` | Run Plugin API code for what no other tool covers; code and data can come from files (`codePath`, `dataPath`) |
| Check | `check_design` | Find clipped text and content, low contrast, small touch targets, colors that bypass tokens, and more |
| | `fix_design` | Fix the `check_design` findings that have one certain answer |
| | `preview_design` | Try a screen at several widths, in Dark mode and with longer text, without changing the file |
| | `export_node` | Render a node to PNG so the agent can see the result |
| To code | `get_code_context` | CSS with token names, structure, components, texts and assets of a screen |
| | `export_tokens` | Write tokens to a CSS file, a Tailwind v4 theme or JSON |
| | `export_assets` | Save layers as SVG, PNG, JPG or PDF in the project |
| | `prepare_handoff` | Dev Mode notes, "Ready for dev" status, and links to code files |
| Work together | `show_in_figma` | Select and zoom to the layer under discussion |
| | `select_file` | Choose which file gets the commands when the plugin runs in several |
| | `save_checkpoint` | Save a named version in the file's version history |
| Knowledge | `get_skill` | Read a [built-in design skill](#built-in-skills) |

Most tools that change a design accept `screenshot: true` and return a PNG of the result.

### Input from files

The agent does not have to type a large spec or dataset as a tool argument. It writes a file with its own tools and passes the path:

| Tool | Option | File content |
| --- | --- | --- |
| `build_design` | `specPath` (instead of `spec`) | One spec in `.json`, checked exactly like an inline spec |
| `execute_code` | `codePath` (instead of `code`) | The body of an async function in `.js`, `.mjs` or `.ts` |
| `execute_code` | `dataPath` | Data in `.json`; the parsed value is available in the code as `data` |

```js
// execute_code with dataPath: "/tmp/screens.json"
for (const spec of data.screens) await h.build(spec);
return data.screens.length;
```

- Paths follow the rules of `place_image`: `~/…`, relative paths, and Windows paths (`C:\…`, read through `/mnt/c`). The limit is 20 MB per file.
- Only the extensions in the table are accepted, and error messages never quote the file. A mistyped path therefore cannot carry another file, such as `.env`, into Figma.
- `dataPath` does not shift the line numbers in syntax errors, and the call is still one undo step.

### The builder

`build_design` and `update_nodes` share one format. A spec describes one tree of nodes:

```json
{"type":"frame","name":"Card","width":360,"padding":24,"gap":12,"fill":"#FFFFFF","radius":16,"children":[
  {"type":"text","text":"Upgrade to Pro","size":20,"weight":600},
  {"type":"text","text":"Unlimited projects.","width":"fill","color":"#475569","lineHeight":1.5},
  {"type":"line","fill":"#E2E8F0"}
]}
```

- **Node types:** `frame` (vertical auto layout by default), `component`, `text`, `rect`, `ellipse`, `line` (a divider), `svg` (an icon, by Lucide name with `icon: "search"` or as markup with `svg`), and `instance` (a component).
- **Grid:** `"layout": "grid"` with `columns` (a number of columns, or sizes such as `[240, "fill"]`), and optionally `rows`, `gap` and `rowGap`. Children fill the cells in order; `columnSpan` and `rowSpan` make one wider or taller. A child that does not fit in the rest of a row moves to the next one, as in CSS.
- **Sizes:** a number, `"fill"` or `"hug"`. The builder takes care of the order Figma requires, such as setting `layoutMode` before children are added, `FIXED` before a resize, and `FILL` after the node is inside its parent.
- **Fonts:** loaded automatically, including the old font when text changes. A weight is a number (`600`) or a style name.
- **Validation:** the whole spec is checked before any node is created. Errors name the place, for example `spec.children[2].fill: "blue-500" is not a color`, and suggest the right property (`backgroundColor` → `fill`).
- **Placement:** without `parentId`, the result goes into empty space to the right of the existing content. With `parentId`, and optionally `index`, it goes into that frame.
- **Free layers:** `absolute: true` with `x` and `y` takes a node out of the auto-layout flow. `constraints` (`left`/`right`/`center`/`stretch`/`scale` and `top`/`bottom`/…) say how it follows its parent when that is resized, for example `{ "horizontal": "stretch", "vertical": "bottom" }` for a bar along the bottom edge.

### Tokens, components and data

- **`define_tokens`** matches by name. Running it again changes only what differs, makes no duplicates and deletes nothing. A value is a color, a number, an alias (`"{blue/500}"`), or one value per mode. On a Figma plan that allows a single mode it still works, and lists the modes it could not create in `skippedModes`.
- **`replace_usages`** changes ordinary layers and main components first, then the tokens that take their value from the old one, then the overrides in instances. `dryRun: true` only reports.
- **`fill_from_data`** matches columns to layer names or component properties, and fills `{{column}}` inside text. A true/false column shows or hides a layer. The limit is 200 rows. CSV files from Excel with semicolons work too.
- **`sync_copy`** keeps the original text beside the new one. Text that changed in Figma since the export is reported as a conflict, not overwritten. With `copyName`, the result goes into a copy of the screen, for example for another language. In CSV files, ids start with `#` so that Excel does not turn them into times.
- **`preview_design`** works on temporary copies that are undone afterwards. The file and its undo history stay the same.

### Files written to your project

`export_tokens`, `export_assets` and `sync_copy` write to disk. Relative paths start from the folder the agent runs in. An existing file with different content is not replaced unless you ask for it (`overwrite: true`). The exception is the output of `export_tokens` itself, which is marked on its first line and may be updated.

### Plugin API code

`execute_code` is there for work that needs logic. The server compiles the code down to ES2016, so the agent can use modern syntax or TypeScript. Inside, the object `h` offers the same builder: `h.build`, `h.apply`, `h.setText`, `h.font`, `h.paint` and `h.color`. Three more helpers cover common Figma pitfalls:

- `h.clone(node, { parent, index })` copies a node. Use it instead of `node.clone()` when the copy goes into a frame with another variable mode, for example from a Dark screen to a Light one. A plain clone keeps the colors of its old mode.
- `h.refreshVariables(node)` makes Figma recompute the variable-bound colors of a node and its content. It fixes a `stale-variable` finding.
- `h.annotate(node, "a **markdown** note", "Development")` adds a Dev Mode annotation and keeps the existing ones.

To delete, move, copy or reorder layers, use `edit_layers`; it already follows the color-mode rule above.

### Using the design system

A spec can use the file's tokens and components instead of raw values:

```json
{"type":"frame","fill":{"variable":"color/surface"},"gap":{"variable":"spacing/4"},"effectStyle":"Shadow/Card","children":[
  {"type":"text","text":"Settings","textStyle":"Heading/H2"},
  {"type":"instance","component":"Button","variant":{"Size":"Large"},"props":{"Label":"Save"}}
]}
```

- **Variables:** `{ "variable": "name" }` for colors (fill, stroke, text color) and numbers (gap, padding, radius, strokeWeight). The name can be `Collection/name`, an id, or a library key.
- **Styles:** `{ "style": "name" }` for a paint style, `textStyle` for text, `effectStyle` for shadows.
- **Instances:** `type: "instance"` with `component` (name, id or key), `variant`, `props` (text, boolean and swap properties) and `texts` (text layers by name). `update_nodes` can change the variant and properties of an existing instance.
- **Images:** `place_image` returns an `imageHash` that can be reused as `fill: { "image": "<hash>" }`.
- **Errors** name what is available, such as the variant options, the property list, or variables with a similar name.

#### Team libraries

The Plugin API cannot list what a library contains, but it can import by key.

- **Library variables** work by name right away (the `teamlibrary` permission).
- **Library components and styles:**
  1. Open the library file once, run the plugin there, and ask the agent to call `save_library_catalog`.
  2. The catalog is saved in `~/.figma-mcp-bridge/libraries/` (change it with `FIGMA_BRIDGE_DATA_DIR`).
  3. In other files, `get_components` and `get_styles` list its content with keys, and the builder imports an item when it is used.

  Only published items can be imported.
- **Library components already used in the file** are found through their instances.

### Built-in skills

The server carries design knowledge as skills (`skills/<name>/SKILL.md`), written for the tools of this bridge:

| Skill | Content |
| --- | --- |
| `design-direction` | Designing a screen: understand the task, read the file's design system, plan, build with `build_design`, then review. Includes the habits that make a design look generic |
| `design-system` | Building variables (primitives → semantic with Light/Dark modes, spacing, radius), text and effect styles, and components with variants and properties, then auditing and tidying them |
| `accessibility` | WCAG 2.2 AA while designing: contrast, text and target sizes, focus and error states, color never as the only sign, handoff notes, and how to audit without editing |
| `ux-writing` | Interface text: buttons, labels, errors, empty states, confirmations, Indonesian and English number and date formats, and patterns that sound machine-written |

They are available in three ways:

- **The `get_skill` tool:** the agent reads one before it starts. The server's instructions point it to the right skill.
- **MCP resources:** `skill://figma-bridge/<name>`, which you can attach yourself.
- **MCP prompts:** ready-made commands that include the related skills.

| Prompt | What it does |
| --- | --- |
| `design_screen` | Design a screen from a brief (argument `brief`, optional `platform`) |
| `audit_design` | Review a frame without editing: accessibility, copy, token consistency |
| `setup_design_system` | Create or extend variables, styles and components |
| `review_copy` | Propose better text; applied after you approve |

In Claude Code, prompts appear as `/mcp__figma-bridge__design_screen` and so on. In Claude Desktop, they are in the attachment menu (+) under figma-bridge.

The skill texts were written for this project. Their sources and licenses are in [skills/NOTICE.md](../skills/NOTICE.md).

### Design checks

`check_design` inspects a frame and everything in it. Each finding gives the node id, the layer path and a suggested fix.

| Level | Rules |
| --- | --- |
| error | text that does not fit its box; a font that is not installed |
| warning | content cut off by a clipping frame; a child sticking out of its auto-layout parent; a layer completely outside its frame; an auto-layout frame left at the default 100 px; text contrast below WCAG AA; control borders and icons below 3:1; touch targets under 24 px; a color equal to a token but not linked to it; a copy that still shows the colors of another variable mode (`stale-variable`) |
| info | a color outside the file's palette; text without a text style; default layer names ("Frame 12"); touch targets under 44 px on phone screens |

Controls (buttons, inputs, links and the like) are recognized by layer name, component name or prototype link.

`fix_design` repairs the four rules that can have one certain answer: a color that matches exactly one token (`unlinked-token`), text that matches exactly one text style (`unstyled-text`), a text box that is too short (`text-overflow`), and `stale-variable`. The rest comes back in `needsDecision` with the options.

Tools that change a design run these checks and report errors and warnings in a `check` field, so the agent can fix them right away. The content of an instance is checked in its main component. The `stale-variable` rule runs only in `check_design`, because Figma stores a variable's resulting color shortly after a call ends.

A technical note on `stale-variable`: in Figma, a node made with `clone()` and moved straight into a frame with another mode keeps the colors of its old mode, both in `fills` and on screen, while its variable bindings are intact. Setting the same paint again does not help. Setting an explicit mode and then restoring it makes Figma recompute the whole node, and that is what `h.refreshVariables` does.

### Safety

- Each call that changes the document is **one undo step** (Ctrl+Z or Cmd+Z in Figma). A call that changes nothing adds none. Component properties and Dev Mode status are the exception: Figma closes an undo step whenever one of them changes, so `create_component_set` can take several. If the call fails, all of those steps are still rolled back.
- When a call fails or times out, **all of its changes are rolled back**. Earlier steps, including your own edits, stay.
- Code still waiting at that moment (`await`, another branch of a `Promise.all`, a timer) **is stopped too**, so it cannot change the file after the rollback. There are two exceptions: a Figma API call already running cannot be recalled, and listeners added with `figma.on` are not removed.
- Changes run one at a time, so two calls cannot interleave.
- Code that calls `figma.commitUndo()`, `figma.triggerUndo()` or `figma.closePlugin()` is refused before it runs.
- The agent is told to call `save_checkpoint` before it changes an existing design.
- `edit_layers` refuses to delete a component that still has instances, unless asked with `evenIfUsed: true`.
- Figma keeps the Dev Mode links from `prepare_handoff` outside the file's history, so undo does not remove them. Some Figma plans refuse them; the refusal is reported and the rest still happens.

A technical note: in Figma, `triggerUndo()` takes back uncommitted changes **and** one committed step before them, even when nothing new has changed. The rollback therefore makes one marker change, commits it, and only then undoes (see `plugin/src/mutation.ts`).

JavaScript cannot be stopped from outside, but waiting code can only wake up through a callback. Every promise callback and timer of a call is therefore wrapped, and ignored once the call is rolled back (see `plugin/src/run.ts`). This depends on the ES2016 build target, which turns `await` into callbacks; do not raise it to ES2017.

## Common problems

- **The plugin stays at "Waiting for MCP server…"**: the agent is not running, or Windows cannot reach `localhost:3055` in WSL. For the second case, set `networkingMode=mirrored` in `%UserProfile%\.wslconfig`, then run `wsl --shutdown`.
- **`export_node` or `screenshot` fails because the window is hidden**: Figma stops rendering while its window is minimized or fully covered. Put Figma beside the terminal. Other tools keep working in the background, except switching pages (`figma.setCurrentPageAsync`), which waits until the window is visible again.
- **"the Figma plugin is version X but this MCP server is Y"**: follow [After an update](#after-an-update).
- **A `teamlibrary` permission error**: the plugin still uses an old manifest. Copy `manifest.json` again, or import the manifest again, then restart the plugin.
- **"Port 3055 is already in use"**: another agent session runs this server. Close one of them.
- **Changing the port**: change it in three places: the variable `FIGMA_BRIDGE_PORT`, `WS_URL` in `plugin/ui.html`, and `devAllowedDomains` in `plugin/manifest.json`.

## Development

```bash
bun run test        # build, then the end-to-end tests on Bun
bun run test:node   # the same tests on Node, with `node --test`
```

Each test file has its own port. `TEST_PORT_OFFSET=100` shifts them all, so Bun and Node can run at the same time.

The tests run a real MCP client → `dist/server.js` → WebSocket → `plugin/code.js`, with the mocked Figma API in `test/mock-figma.mjs`. The mock copies the Figma rules that often cause errors: fonts must be loaded, `FILL` and `HUG` are valid only in some places, pages load on demand, and undo behaves as observed in real Figma.

| Part | Location |
| --- | --- |
| MCP server and basic tools | `src/server.ts` |
| Other tools, by group | `src/tools/` |
| Reading and writing files, CSV, and spec/code/data files | `src/files.ts` |
| Token formats (CSS, Tailwind, JSON) | `src/token-format.ts` |
| Lucide icons and their search | `src/icons.ts` |
| WebSocket bridge | `src/bridge.ts` |
| Shared protocol and version | `src/protocol.ts` |
| The spec's schema for agents | `src/spec-schema.ts` |
| Library catalog | `src/catalog.ts` |
| Plugin: message loop | `plugin/src/code.ts` |
| Plugin: builder | `plugin/src/builder.ts` |
| Plugin: looking up variables, styles and components | `plugin/src/library.ts` |
| Plugin: checks, fixes, preview | `plugin/src/checks.ts`, `fix.ts`, `preview.ts` |
| Plugin: tokens, usages, audit | `plugin/src/tokens.ts`, `usages.ts`, `audit.ts` |
| Plugin: layers, components, data, text | `plugin/src/layers.ts`, `components.ts`, `data.ts`, `copy.ts` |
| Plugin: code context, handoff, prototype | `plugin/src/code-context.ts`, `handoff.ts` |
| Plugin: changes made by the user | `plugin/src/changes.ts` |
| Plugin: undo and rollback | `plugin/src/mutation.ts` |
| Plugin: stopping code that still waits | `plugin/src/run.ts` |
| Built-in skills (loaded by `src/skills.ts`) | `skills/` |

## Limits

- Figma has to be open with the plugin running; it cannot run headless.
- Open files only. When the plugin runs in several files, commands go to the one that connected last, or to the one chosen with `select_file`.
- `get_changes` watches only the pages opened while the plugin runs. An edit of yours made exactly while the agent changes the file, or up to 0.4 seconds later, can be missed, because Figma does not tell the two apart.
- One agent session at a time (one port).
- Comments, reading the version history, and lists of files and projects are not available; only the REST API has them.
