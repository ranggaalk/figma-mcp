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

Update the server and plugin together. Compare `protocolVersion` in `get_status` with `bridge.protocolVersion`, since local builds can share an application version. When their protocols differ or lack safe cancellation, reads remain available and `get_status` warns you. A new plugin refuses edits from an older server and a new server refuses edits through an older plugin. This includes `preview_design`, which creates temporary copies.

## Tools

| Group | Tool | What it does |
| --- | --- | --- |
| Read | `get_status` | Connection, file, page, selection, and whether the Figma window is visible |
| | `get_document_info` | Pages, and the top-level nodes of the current page |
| | `get_selection` / `get_node` | Details of the selected nodes, or of one node by id |
| | `find_nodes` | Find layers by name, text or type, in a node, this page or all pages; `fullText` returns whole texts |
| | `get_changes` | What you, a teammate or another agent changed since the agent last looked |
| Design system | `get_styles` | Local styles (color, text, effect) and variables; optionally team library variables and styles from the catalog |
| | `define_tokens` | Create or update variables (with Light/Dark modes) and styles from one spec |
| | `get_components` | Components and component sets with their properties and variants, library components already in use, and the library catalog |
| | `create_component_set` | Combine layers into a component with variants, and add text, boolean and swap properties |
| | `find_usages` / `replace_usages` | Find where a token, style or component is used, and replace A with B everywhere |
| | `audit_design_system` | Unused tokens, duplicate values, components without a description or states |
| | `make_palette` | From one brand color, roles for Light and Dark with measured contrast, ready for `define_tokens`; also CSS, a ramp, or a contrast check. Changes nothing in Figma |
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
| | `preview_design` | Try other widths, Dark mode and longer text on temporary copies |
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
- One request over stdio can have 10 MiB, including the JSON-RPC envelope and the newline. A longer one is not run. It gets an error reply that names the limit, and the connection, running edits and later calls carry on. If the request ID cannot be read from the first or last bytes, only the server log (stderr) mentions it. Use `codePath`, `dataPath` or `specPath` for large inputs. The file limit above still applies.
- Only the extensions in the table are accepted, and error messages never quote the file. A mistyped path therefore cannot carry another file, such as `.env`, into Figma.
- `dataPath` preserves the line numbers in syntax errors.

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
- **Sizes:** a number, `"fill"` or `"hug"`. The builder takes care of the order Figma requires, such as setting `layoutMode` before children are added, `FIXED` before a resize, and `FILL` after the node is inside its parent. A side you leave out keeps its behavior: with a new width alone, a height that hugs its content goes on hugging it.
- **Fonts:** loaded automatically, including the old font when text changes. A weight is a number (`600`) or a style name.
- **Icons:** `width` scales the whole drawing, lines included. `strokeWeight` sets the line weight at that final size, so `{ "type": "svg", "icon": "search", "width": 16, "strokeWeight": 1.5 }` has lines of 1.5 px. `update_nodes` does the same on an icon that is already there (a drawing up to 64 px without a layout of its own), and `color` recolors it. Inside an instance, size and lines are refused and the error names the main component to change; `color` works there.
- **Text case:** `textCase` is `none`, `upper`, `lower` or `title`, for a whole text or for a part in `spans`. The characters stay as typed. A `textStyle` already sets the case, so the two cannot be combined.
- **Validation:** the whole spec is checked before any node is created. Errors name the place, for example `spec.children[2].fill: "blue-500" is not a color`, and suggest the right property (`backgroundColor` → `fill`).
- **Placement:** without `parentId`, the result goes into empty space to the right of the existing content. With `parentId`, and optionally `index`, it goes into that frame.
- **Free layers:** `absolute: true` with `x` and `y` takes a node out of the auto-layout flow. `constraints` (`left`/`right`/`center`/`stretch`/`scale` and `top`/`bottom`/…) say how it follows its parent when that is resized, for example `{ "horizontal": "stretch", "vertical": "bottom" }` for a bar along the bottom edge.

### Tokens, components and data

- **`define_tokens`** matches by name. Running it again changes only what differs, makes no duplicates and deletes nothing. A value is a color, a number, an alias (`"{blue/500}"`), or one value per mode. On a Figma plan that allows a single mode it still works, and lists the modes it could not create in `skippedModes`.
- **`replace_usages`** checks layers and main components, then tokens and instance overrides. With `withinNodeId` or `allPages: false`, global tokens and styles stay unchanged unless you explicitly request `inTokens: true`. With `allPages: false` and no `withinNodeId`, the target is the active page when the plugin receives the command. For library instances and their descendants, variable and style changes require evidence of a direct override. A preview lists likely inherited matches separately in `possibleInherited`. Check `find_usages` with `insideInstances: true` before removing a token. Whole-file replacements still default to `inTokens: true`. Use `dryRun: true` to preview candidates. The final count may differ when instances inherit a main component change.
- **`fill_from_data`** matches columns to layer names or component properties, and fills `{{column}}` inside text. A true/false column shows or hides a layer. A non-empty `nodeId` is required. The limit is 200 rows. CSV files from Excel with semicolons work too. With `replaceSiblings: true`, the plugin checks all siblings with the same name and type before deleting any. It stops if a sibling contains a component still used outside the entire set of siblings being removed.
- **`sync_copy`** keeps the original text beside the new one. Text that changed in Figma since the export is reported as a conflict, not overwritten. With `copyName`, the result goes into a copy of the screen, for example for another language. In CSV files, ids start with `#` so that Excel does not turn them into times.
- **`preview_design`** creates temporary copies and removes them explicitly. If Figma records creation and removal in separate steps, pressing Undo can bring copies back. Avoid editing them. The plugin leaves a copy for inspection if it detects a different parent or new layers inside. Edits to existing layers in a copy can go undetected.

### Files written to your project

`export_tokens`, `export_assets` and `sync_copy` write to disk. Relative paths start from the agent’s working folder. Use `overwrite: true` to replace different content. Token exports can be refreshed when their CSS header or top-level JSON `$description` still identifies the generator. Keep manual edits in a separate file. If two variables produce the same CSS or Tailwind name, export stops before writing. Rename one variable or give it a unique web code name in Figma.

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
| `ui-design` | What to design, in Figma or in code: tell a new design from a rework or a tidy-up, find one idea from the subject, choose type and colour, compose, test the edge cases, judge the picture. Seven more files hold the details: direction, foundations, kinds of screens, rework, critique, Figma, web |
| `design-direction` | Plan, build and review a screen using the file's design system. Includes responsive layout trials, editing alongside other agents and recovery after interrupted calls |
| `polish-screen` | Making a finished screen look less generic or more refined: work on a copy, measure, five passes (spacing, corners, alignment and icons, type, content), one comparison with the original. No information may be lost |
| `design-system` | Build and audit variables, styles and components. Five references cover token architecture and formats, component states and quality, documentation, governance and scoped migrations |
| `accessibility` | Apply WCAG 2.2 while designing. Audit existing states without editing, inspect contrast and targets, and specify focus, input, error recovery and runtime tests |
| `ux-writing` | Interface text: buttons, labels, errors, empty states, confirmations, Indonesian and English number and date formats, and patterns that sound machine-written. One more file covers translation |
| `copywriting` | Text that has to persuade: landing pages, headlines, pricing, promos, ads, app stores, messages. The message before the words, and only claims with a source. Four more files: claims (with the Indonesian advertising code and consumer law), order and length per place, brand voice for a team, Indonesian |
| `data-visualization` | Choose accessible charts, check metrics and scales, handle missing values and build a table with `fill_from_data` |
| `usability-review` | Judging a screen or flow without editing: walking through tasks, Nielsen's ten heuristics, severity 0–4, deceptive patterns, a report |
| `design-handoff` | Prepare notes and links with `prepare_handoff`, connect and verify prototype paths with `link_prototype` and compare the implementation with the design |

They are available in three ways:

- **The `get_skill` tool:** the agent reads one before it starts. The server's instructions and the description of `build_design` point it to the right skill. An agent decides for itself whether it follows them; if it does not, ask it to read `ui-design` first. `file` opens one of the files a skill refers to.
- **MCP resources:** `skill://figma-bridge/<name>`, and `skill://figma-bridge/<name>/references/<file>.md` for the files of a skill, which you can attach yourself.
- **MCP prompts:** ready-made commands that include the related skills.

| Prompt | What it does |
| --- | --- |
| `design_screen` | Design a screen from a brief (argument `brief`, optional `platform`) |
| `polish_screen` | Polish a finished screen on a copy next to the original (optional `nodeId` and `notes`) |
| `audit_design` | Review a frame without editing: usability, accessibility, copy, token consistency |
| `setup_design_system` | Create or extend variables, styles and components |
| `review_copy` | Propose better text; applied after you approve |

In Claude Code, prompts appear as `/mcp__figma-bridge__design_screen` and so on. In Claude Desktop, they are in the attachment menu (+) under figma-bridge.

`ui-design` also works without this server, for example for web pages. To install it as a personal skill, copy the folder: `cp -R skills/ui-design ~/.claude/skills/` for Claude Code, `~/.agents/skills/` for Codex. Copy it again after an update.

The skill texts were written for this project. Their sources and licenses are in [skills/NOTICE.md](../skills/NOTICE.md).

### Design checks

`check_design` inspects a frame and everything in it. Each finding gives the node id, the layer path and a suggested fix.

| Level | Rules |
| --- | --- |
| error | text that does not fit its box, or whose words come apart, a few letters on each line, because the box is too narrow; a font that is not installed |
| warning | content cut off by a clipping frame; a child sticking out of its auto-layout parent; a layer completely outside its frame; an auto-layout frame left at the default 100 px; text contrast below WCAG AA; control borders and icons below 3:1; touch targets under 24 px; a color equal to a token but not linked to it; a copy that still shows the colors of another variable mode (`stale-variable`); content longer than the room inside its frame's padding (`padding-eaten`); a row whose text starts a few pixels off the line of the other rows (`near-alignment`) |
| info | a color outside the file's palette; text without a text style; default layer names ("Frame 12"); touch targets under 44 px on phone screens; the craft rules below |

The craft rules measure what makes a screen look careless or generic. They are information, because each of them can be a choice:

| Rule | Finds |
| --- | --- |
| `nested-radius` | A corner rounder than the corner around it allows (outer radius minus the distance) |
| `grouping` | Groups that are no further apart than the things inside them |
| `sibling-mismatch` | Cards of one kind whose padding, gap or radius differ by a few pixels |
| `icon-size` | Icons of one list in different sizes |
| `focal-point` | The two largest texts of a screen are almost the same size |
| `small-text` | Text under 12 px |
| `uppercase-labels` | Three or more small, spaced-out uppercase labels |
| `invisible-surface` | A fill that cannot be told from what is behind it |
| `duplicate-heading` | Two sections with the same heading |
| `mixed-formats` | Years written in two ways (`2026` and `26`) |
| `unlinked-number` | A gap, padding or radius that equals a number variable but is not linked to it |

They compare the screen with itself and with the file's variables, not with a house style: no color, font or spacing scale is wrong as such. The full report also has `measured`, the gaps, paddings, radii, text sizes and icon sizes in use with how often each occurs. A finding about several layers lists the others in `alsoNodeIds`.

Controls (buttons, inputs, links and the like) are recognized by layer name, component name or prototype link.

`fix_design` repairs the six rules that can have one certain answer: a color or number that matches exactly one token (`unlinked-token`, `unlinked-number`; for a number, the name or scope of the token also has to say what it is for, like `space/16` or `radius/md`), text that matches exactly one text style (`unstyled-text`), a text box that is too short (`text-overflow`; one that is too narrow is left to you), a corner that should follow the one around it (`nested-radius`), and `stale-variable`. The rest comes back in `needsDecision` with the options, such as the corners in a row of cards that should stay alike.

Tools that change a design run these checks and report errors and warnings in a `check` field, so the agent can fix them right away. The content of an instance is checked in its main component. The `stale-variable` rule runs only in `check_design`, because Figma stores a variable's resulting color shortly after a call ends.

A technical note on `stale-variable`: in Figma, a node made with `clone()` and moved straight into a frame with another mode keeps the colors of its old mode, both in `fills` and on screen, while its variable bindings are intact. Setting the same paint again does not help. Setting an explicit mode and then restoring it makes Figma recompute the whole node, and that is what `h.refreshVariables` does.

### Safety

- Wait for `select_file` to succeed before issuing any commands for that file, including reads. Confirm the active connection with `get_status`. The first incoming message fragment pins the target. Parallel calls can still use the previous file or fail if the active connection changes.
- The plugin queues document edits. Figma may split a call across multiple history entries or group user changes with bridge changes. Avoid editing concurrently. Inspect the document after any failure or cancellation.
- Since protocol 4 the plugin requests permission to start at the head of the queue. The server grants it once for a pending request on its original connection, deducting delivery and queue time. The plugin also counts the wait for this response. The clocks can differ. Protocol 5 adds the overlap check below. Edits need the same protocol on both sides, so update the server, plugin code and `ui.html` together.
- Edits sent together reach the plugin in the order they arrived, even if an earlier one still has to read files or compile. This is per file, the wait counts against the call's own time limit, and reads do not wait.
- The plugin captures implicit targets on receipt. With every edit, the server also lists the other edits on the same connection that were running or were sent between the first chunk of its MCP message and its dispatch, which includes file reads and compilation. Before the script starts, the plugin compares the page and the selection with those from before the first of these edits. A changed page refuses the script. A changed selection refuses it if it may read the selection. Edits that changed neither never cause a refusal. The same goes for what the user does while the script waits, as far as the plugin observes it: a click does not stop a script that uses explicit node IDs.
- Other commands that name no target use the same list. `prepare_handoff`, `fix_design`, `preview_design` and `sync_copy` with `copyName` look past what the builds in that list selected on their own account, and take the selection from before. If the selection changed for another reason, such as a click or `show_in_figma`, the command is refused before it changes anything. `build_design`, `place_image` and `replace_usages` on the current page are refused if the page changed. A call that only arrives after a build was answered counts as sent after it, also when it was held up behind a message of several MB. None of this applies with explicit IDs.
- A build selects its result unless a script is waiting or the view changed. That selection is taken back for a script that was sent before the build finished, so after such parallel calls the new frame is not selected. `show_in_figma` waits, for 30 seconds at most, for scripts sent before it that may use the selection or the current page. Scripts wait for a running `show_in_figma`. Figma cannot take back a page switch it has not finished, so after a cancelled `show_in_figma` the scripts that use the page wait until that switch is over, and then refuse to start because the page changed. Page switches that a script starts itself and does not await are not followed.
- What a script may do is judged from its compiled text. Computed keys, `Object.entries`, spread, `JSON.stringify`, `eval` and similar count as reading the selection. Numeric counters, the `id` and `type` of a layer, and keys of an object the script wrote out itself do not. This is not an analysis of what the code does, and code written to hide the access can still pass. The server cannot know what the client intended, or see a user's click before the plugin receives the command. Batched events may hide transient changes. Use explicit node IDs for parallel calls.
- A script whose text contains nothing that can change the document opens no undo step, so its failure cannot take a user's edit along. Any call the check does not know counts as a change. A script that may change something still gets one undo when it fails, even if it failed before its first change, and that undo can include what the user did meanwhile. A write through a computed key, such as `n[c.type] = c.value`, always counts as a change, except on an object the script itself wrote out. `edit_layers` follows the whole batch before it applies the first operation, including the components and instances it moves, so a recognizable mistake in a later one changes nothing. Instances made by copies in the same batch are only counted later, and Figma can still refuse an operation for reasons of its own.
- After an interruption, match the error's `Command ID` with `get_status.recentCancellations[].id`. A client that cancels locally may discard the server's reply. Check `bridge.recentInterruptions` in `get_status`, or top-level `recentInterruptions` while disconnected. The server remembers up to ten interrupted edits with connection ID, command, reason and `observedAt`. The plugin keeps ten observed cancellations with `cancelledAt` and can match late cancellations for the last 32 completed commands. ISO timestamps use separate clocks. Prefer IDs and verify the target document.
- `lastCancellation` identifies the latest cancellation. An edit can be `committed` before its screenshot finishes. `preview complete` means the copies were explicitly removed. An `unconfirmed` outcome requires inspection even when there is evidence of an undo attempt.
- `undo` records `not attempted` if skipped, `unverified` if the attempt could not be verified, or `marker removed` if the marker disappeared after undo. A missing marker cannot establish which changes were reverted. Earlier changes may remain and unrelated edits in the same step can be lost.
- On failure the bridge waits up to one second for tracked style and reaction setters. If `get_status.writeLock` is present, wait for the setters to resolve or reject and check again. `setters: "settled"` and `settersSettledAt` indicate promise settlement, including rejection. Check the actual values on affected layers.
- Reconnecting in the same plugin session preserves the lock. A setter that never settles has no safe forced unlock. Restarting the plugin clears its lock and local history while earlier writes may still be in flight. A fresh session cannot establish that retrying is safe. Inspect the document, verify the target with `get_status`, and select the new connection if needed. Defer edits if the outcome remains uncertain.
- Await all work. Synchronous code cannot be interrupted. Cancellation after permission to start may arrive too late. Native calls already in progress, including direct calls from scripts, can finish after undo. Listeners added with `figma.on` stay registered. Cancelling asset, token or copy exports leaves files already written in place. A write already in progress may finish.
- Code that calls `figma.commitUndo()`, `figma.triggerUndo()` or `figma.closePlugin()` is refused before it runs.
- The agent is told to call `save_checkpoint` before it changes an existing design.
- `edit_layers` refuses to delete a component that still has instances, unless asked with `evenIfUsed: true`.
- Figma keeps the Dev Mode links from `prepare_handoff` outside the file's history, so undo does not remove them. Some Figma plans refuse them; the refusal is reported and the rest still happens.

The bridge never walks history back to a start marker. It skips automatic undo for `preview_design`, `prepare_handoff`, `create_component_set` and `save_checkpoint`. Status, notes, properties and partial edits may remain.

- When a target or the input turns out to be wrong before the write phase, `build_design`, `update_nodes`, `edit_layers`, `link_prototype`, `fill_from_data`, `fix_design`, `place_image`, `replace_usages`, `define_tokens` and `sync_copy` neither open an undo step nor attempt undo. `edit_layers` and `link_prototype` check IDs across the batch first. `define_tokens` goes through the whole spec, including styles and fonts, before the first write. Placement and reactions still depend on live state at each operation. Failures after writing starts can trigger one undo attempt, which can include user edits made since.
- `create_component_set` checks property targets, type conflicts, fonts, swap options and defaults before conversion. Resolving library keys can import components during validation. Figma can still refuse to combine components or bind a property. Inspect the source and result IDs in the error. Successful conversions can change IDs even when the overall call fails. Inspect the document directly if a native call fails before returning an ID.
- Dev Mode status writes and component property changes end Figma's undo step early. If the text of a script names one of these (`devStatus`, `addComponentProperty`, `editComponentProperty`, `deleteComponentProperty`) and seems to write through it, a failure skips automatic undo, because one more undo could reach an earlier edit. Its changes may remain. Reads, and loops or computed writes without such a name, keep the automatic undo. A name that is only put together at run time is not recognized. The script then gets the usual single undo. In the mock this removes what followed the status write and leaves the user's earlier step alone.
- For ordinary failures after the write phase starts, the bridge attempts at most one undo after closing a step with its own marker. In the mock that step can include uncommitted user changes. Inspect the results before retrying or pressing Undo.

JavaScript cannot be stopped from outside, but waiting code can only wake up through a callback. Every promise callback and timer of a call is therefore wrapped, and ignored once the call is rolled back (see `plugin/src/run.ts`). This depends on the ES2016 build target, which turns `await` into callbacks; do not raise it to ES2017.

## Common problems

- **The plugin window stays at "Belum ada agent yang tersambung"** (no agent connected yet): the agent is not running, or Windows cannot reach `localhost:3055` in WSL. For the second case, set `networkingMode=mirrored` in `%UserProfile%\.wslconfig`, then run `wsl --shutdown`.
- **`export_node` or `screenshot` fails because the window is hidden**: Figma stops rendering while its window is minimized or fully covered. Put Figma beside the terminal. Other tools keep working in the background, except switching pages (`figma.setCurrentPageAsync`), which waits until the window is visible again.
- **"the Figma plugin is version X but this MCP server is Y"**: follow [After an update](#after-an-update).
- **A `teamlibrary` permission error**: the plugin still uses an old manifest. Copy `manifest.json` again, or import the manifest again, then restart the plugin.
- **"Ports 3055 to 3064 are all in use"**: ten agent sessions run this server. Close one of them. When a session ends, its server finishes the edits it was given, frees the port and exits. Servers started before this was added keep the port until their process is stopped.
- **A second agent says the plugin is not connected**: the plugin window was opened by an older version, which knows only port 3055. Close it and run the plugin again.
- **Changing the ports**: change them in three places: the variable `FIGMA_BRIDGE_PORT` (a port, or a range such as `3055-3064`), `DEFAULT_PORT` and `LAST_PORT` in `src/protocol.ts` (then run `bun run build`), and `devAllowedDomains` in `plugin/manifest.json`.

## Several agents at once

Every agent session runs its own server, on the first free port from 3055 to 3064. The plugin window connects to all of them and lists each agent with its folder and port. Open sessions that do nothing are listed too. A new one shows up within a few seconds.

- **Edits take turns.** Figma has one undo history and one plugin thread, so the plugin runs one edit at a time, in the order they arrive. Reads go on meanwhile. Waiting counts towards an edit's time limit; the error then names the agent it waited for.
- **`get_status`** lists the other agents under `otherAgents`, and only the caller's own cancellations.
- **`get_changes`** keeps a list per agent. What the user did is news for every agent. What the other agents did is listed separately, under `byOtherAgents`.
- **The user's view stays put.** While another connected agent has edited in the last minute, a finished build is not selected or scrolled to.
- **Commands that name no layer** are refused if another agent may have moved the selection or page in the last minute, unseen by the caller. Calling `get_status` or `get_selection` first settles it.

Nothing stops two agents from changing the same layer one after the other. Give each its own screens. When an edit fails, its undo can also reach edits made since by you, as before; the edits of other agents are separate undo steps.

## The plugin window

The window shows the work of the agents while you watch the file. Its text is in Indonesian.

- **Tabs**: one for each connected agent, with its port and whether it is working (*bekerja*), waiting for its turn (*menunggu*) or ready (*siap*). With two or more agents, *Semua* shows all of them.
- **Picture**: the screen the agent works on, with its cursor at the layers it changes. Pictures are made in the plugin and stay in its window.
- **Activity**: what the agent is doing in plain words, with the name of the tool in small letters below.
- **Changes**: each layer with its values before and after, and buttons to see the screen before and after (*Sebelum*, *Sesudah*). The target button selects the layer on the canvas. Size and position are listed only if the agent asked for them, or if nothing else changed.
- **History** (*Riwayat*): earlier calls since the window was opened. Click one to see it again; the next edit brings the window back to the present.
- **Failures**: what happened, whether anything in the file changed, and the original message.
- **Small window**: the button with the two arrows shrinks it to one line per agent. The plugin remembers that. No pictures are made while it is small.

An edit waits for its picture "before" at most 0.3 seconds. In a real file, a change took about 30 ms, or about 120 ms right after a script. Agents whose server is older show up too, with the commands they send instead of the tools they call.

### The agents' cursors on the canvas

Each agent has a named cursor on the canvas, at the layer it changed last. The arrow button in the plugin window hides or shows them, and the plugin remembers that.

Figma has no cursors for plugins, so these are real layers: locked groups named `Kursor …`. That means:

- A cursor moves only when its agent changes the file. While the agent reads or checks, it stays where it is.
- Colleagues in the same file see them, and an export of a whole page includes them. An export of a frame does not.
- One undo takes back an edit together with the move of its cursor.
- The other tools look past them. While an `execute_code` script that changes the file runs, or a version is saved, all cursors on that page are taken off. A script that only reads can still see them.
- A cursor goes away five minutes after the agent's last edit, ten seconds after the agent disconnects, and when the plugin window closes. If Figma goes down without warning, the next start of the plugin removes what is left.

## Development

```bash
bun run test        # build, then the end-to-end tests on Bun
bun run test:node   # the same tests on Node, with `node --test`
```

Each test file has its own port. `TEST_PORT_OFFSET=100` shifts them all, so Bun and Node can run at the same time.

The tests run a real MCP client → `dist/server.js` → WebSocket → `plugin/code.js` (and for the plugin window also `plugin/ui.html`), with the mocked Figma API in `test/mock-figma.mjs`. The mock copies the Figma rules that often cause errors: fonts must be loaded, `FILL` and `HUG` are valid only in some places, pages load on demand, and undo behaves as observed in real Figma.

| Part | Location |
| --- | --- |
| MCP server and basic tools | `src/server.ts` |
| Other tools, by group | `src/tools/` |
| Reading and writing files, CSV, and spec/code/data files | `src/files.ts` |
| Token formats (CSS, Tailwind, JSON) | `src/token-format.ts` |
| Lucide icons and their search | `src/icons.ts` |
| Colors for `make_palette` | `src/palette.ts`, `skills/ui-design/scripts/palette.mjs` |
| WebSocket bridge, order of calls | `src/bridge.ts` |
| Incoming messages: size limit, order, end of the session | `src/stdio.ts` |
| What a script may do, judged from its text | `src/script-effects.ts` |
| Shared protocol and version | `src/protocol.ts` |
| The spec's schema for agents | `src/spec-schema.ts` |
| Library catalog | `src/catalog.ts` |
| Plugin: message loop | `plugin/src/code.ts` |
| Plugin: builder | `plugin/src/builder.ts` |
| Plugin: looking up variables, styles and components | `plugin/src/library.ts` |
| Plugin: checks, fixes, preview | `plugin/src/checks.ts`, `fix.ts`, `preview.ts` |
| Plugin: craft rules, numbers and tokens | `plugin/src/craft.ts`, `numbers.ts` |
| Plugin: what is behind a layer, reading layers once, icons | `plugin/src/surfaces.ts`, `reader.ts`, `icons.ts` |
| Plugin: tokens, usages, audit | `plugin/src/tokens.ts`, `usages.ts`, `audit.ts` |
| Plugin: layers, components, data, text | `plugin/src/layers.ts`, `components.ts`, `data.ts`, `copy.ts` |
| Plugin: code context, handoff, prototype | `plugin/src/code-context.ts`, `handoff.ts` |
| Plugin: changes made by the user | `plugin/src/changes.ts` |
| Plugin: queue, undo and rollback | `plugin/src/mutation.ts` |
| Plugin: page and selection while scripts wait | `plugin/src/view.ts` |
| Plugin: stopping code that still waits | `plugin/src/run.ts` |
| Plugin: what the window shows of an edit, with pictures | `plugin/src/activity.ts`, `activity-types.ts` |
| Plugin window: connections, words, layout | `plugin/src/ui/` |
| The agents' cursors on the canvas | `plugin/src/cursors.ts` |
| Building `plugin/code.js` and `plugin/ui.html` | `scripts/build-plugin.mjs` |
| Built-in skills (loaded by `src/skills.ts`) | `skills/` |

## Limits

- Figma has to be open with the plugin running; it cannot run headless.
- Commands go to the most recently connected plugin by default. `select_file` keeps the selection when the same plugin session reconnects. After restarting the server or plugin, check `get_status` and use `select_file` with the new connection number. Another document can have the same name. Digits alone always mean a connection ID. For a file with a numeric name, use its ID from `get_status`.
- If `get_changes` returns `omitted`, call it again with `keep: false` to read the remaining changes. Use `keep: true` to leave the list intact.
- `get_changes` watches only the pages opened while the plugin runs. An edit of yours made exactly while the agent changes the file, or up to 0.4 seconds later, can be missed, because Figma does not tell the two apart.
- Up to ten agent sessions at a time, one per port. Their edits take turns.
- Comments, reading the version history, and lists of files and projects are not available; only the REST API has them.
