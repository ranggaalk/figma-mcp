<h1 align="center">Figma MCP Bridge</h1>

<p align="center">
  <strong>Your AI agent designs real, editable layers in the Figma file you have open.</strong><br>
  An MCP server and a small Figma plugin that talk over localhost. No REST API, no access token.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/MCP-server-15181E" alt="MCP server">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Bun-15181E?logo=bun&logoColor=white" alt="Bun">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16794A" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#tools">Tools</a> ·
  <a href="docs/reference.md">Reference</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" alt="Illustration: an agent is asked for an order card, calls get_styles, build_design, check_design and preview_design, and the finished card stands on the Figma canvas as named layers" width="100%">
</p>

## Why use it

- **It works in your file.** The agent builds auto-layout frames, text, components and variables that you can edit like your own.
- **It uses your design system.** Colors, spacing, text styles and components are bound by name, and new tokens can have Light and Dark values.
- **It checks its own work.** `check_design` finds clipped text, low contrast, small touch targets, colors and spacing that bypass your tokens, and the small faults that make a screen look generic, such as rows just off the line or corners that do not fit. `preview_design` tries other widths, Dark mode and longer text on a temporary copy.
- **Several agents can share a file.** Up to ten sessions, such as Claude Code and Codex, connect at once. Their edits take turns, and each agent has its own tab in the plugin window and its own cursor on the canvas.
- **Inspect interrupted edits.** The bridge groups edits for undo where possible. A failed call can leave partial changes.
- **It ends in code.** Tokens become CSS, a Tailwind v4 theme or JSON, and layers become SVG, PNG, JPG or PDF files in your project.
- **It brings design knowledge.** Ten built-in skills cover what to design, how to build it in Figma, polishing a finished screen, design systems up to company level, accessibility, UX writing, copywriting, charts, usability reviews and handoff to developers.

## Quick start

You need [Bun](https://bun.sh), the Figma desktop app, and an AI agent that runs local MCP servers, such as Claude Code or Codex.

**1. Install the server**

```bash
git clone https://github.com/ranggaalk/figma-mcp.git
cd figma-mcp
bun run setup
```

This builds the project and installs a global command, `figma-mcp-bridge`.

**2. Add the plugin to Figma**

In Figma desktop, open a design file and choose **Plugins → Development → Import plugin from manifest…**, then pick `plugin/manifest.json` from this folder.

**3. Connect your agent**

In Claude Code:

```bash
claude mcp add figma-bridge -s user -- figma-mcp-bridge
```

For other agents, register the command `figma-mcp-bridge` with no arguments:

```json
{
  "mcpServers": {
    "figma-bridge": { "command": "figma-mcp-bridge" }
  }
}
```

**4. Start designing**

Start your agent, then run **Plugins → Development → Figma MCP Bridge** in Figma. Keep the plugin window open. When a tab with the name of your agent appears, ask for something. The window then shows what the agent is doing and what it changed, and each agent has its own cursor on the canvas. The window's text is in Indonesian. [More about the window](docs/reference.md#the-plugin-window).

On Windows or WSL, or if the command is not found, see [setup details](docs/reference.md#setup-details).

## Things to ask

> Design a mobile login screen with the components and colors in this file, then check it.

> Set up color, spacing and radius tokens with Light and Dark modes, then make a Button with size and state variants.

> Review this screen for accessibility and tell me what to fix. Do not change anything yet.

> Fill this product card with the rows in `products.csv`.

> Export the tokens as a Tailwind theme and give me the structure of this screen so I can build it.

## How it works

```mermaid
flowchart LR
    A["AI agent"] <-->|"MCP over stdio"| B["figma-mcp-bridge"]
    B <-->|"WebSocket<br/>localhost:3055–3064"| C["Figma plugin"]
    C <-->|"Plugin API"| D["Your open file"]
```

The server listens only on `127.0.0.1`, and the plugin's manifest allows no address other than `localhost`, ports 3055 to 3064. What the agent reads from your file goes to the AI provider you use, as with any other tool.

One JSON spec describes a whole tree. The bridge checks all of it before it creates anything, loads the fonts, and applies Figma's sizing rules in the right order:

```json
{
  "type": "frame", "name": "Order card",
  "width": 360, "padding": 24, "gap": 16, "radius": 20, "fill": "#FFFFFF",
  "children": [
    { "type": "text", "text": "Order 2048", "size": 20, "weight": 600 },
    { "type": "text", "text": "Two bags of Gayo Natural, ground for filter.",
      "width": "fill", "color": "#4B5563", "lineHeight": 1.5 },
    { "type": "line", "fill": "#E5E7EB" },
    { "type": "instance", "component": "Button",
      "variant": { "Size": "Large" }, "props": { "Label": "Track delivery" } }
  ]
}
```

You never have to write one yourself; your agent does. In a file with a design system, `"fill"` can be `{ "variable": "color/surface" }` instead of a raw color. The [reference](docs/reference.md#the-builder) has the rest.

## Tools

37 tools, in seven groups. The [reference](docs/reference.md#tools) says what each one does.

| Group | Tools |
| --- | --- |
| **Read** | `get_status` `get_document_info` `get_selection` `get_node` `find_nodes` `get_changes` |
| **Design system** | `get_styles` `make_palette` `define_tokens` `get_components` `create_component_set` `find_usages` `replace_usages` `audit_design_system` `list_fonts` `find_icons` `save_library_catalog` |
| **Design** | `build_design` `update_nodes` `edit_layers` `fill_from_data` `sync_copy` `place_image` `link_prototype` `execute_code` |
| **Check** | `check_design` `fix_design` `preview_design` `export_node` |
| **To code** | `get_code_context` `export_tokens` `export_assets` `prepare_handoff` |
| **Work together** | `show_in_figma` `select_file` `save_checkpoint` |
| **Knowledge** | `get_skill` |

Five ready-made prompts come with them: `design_screen`, `polish_screen`, `audit_design`, `setup_design_system` and `review_copy`. In Claude Code they appear as `/mcp__figma-bridge__design_screen` and so on.

## Safety

- **Avoid concurrent edits.** Figma can group manual and bridge changes in the same step. Even one automatic undo may affect both. Preview removes its temporary copies directly and can add history entries.
- **Time limits include queue time.** The plugin skips expired commands. After a timeout or disconnect, inspect the document before retrying.
- **Save a checkpoint.** The agent is instructed to save a named version before changing an existing design. Deleting a component that still has instances requires an explicit override.
- **Exports protect existing files.** Replacing different content requires permission, except for token files that still have their export marker.

The [reference](docs/reference.md#safety) covers the edge cases.

## Limits

- Figma desktop has to be open with the plugin running. There is no headless mode.
- The agent works in open files only. Comments, version history and project lists exist only in Figma's REST API.
- Up to ten agent sessions at a time, one per port. Their edits take turns, so give each agent its own screens. [More about several agents](docs/reference.md#several-agents-at-once).
- Screenshots need the Figma window to be visible. The other tools keep working in the background, except switching pages.

## Troubleshooting

| You see | Do |
| --- | --- |
| The plugin window keeps saying **Belum ada agent yang tersambung** (no agent connected yet) | Start your agent. On WSL, Windows may not reach `localhost:3055`: see [common problems](docs/reference.md#common-problems) |
| **Ports 3055 to 3064 are all in use** | Ten agent sessions run this server. Close one of them |
| A second agent says the plugin is not connected | Close the plugin window and run it again; an older one knows only port 3055 |
| **The plugin is version X but this MCP server is Y** | [Update both](docs/reference.md#after-an-update) |
| A screenshot fails because the window is hidden | Put Figma beside your terminal; Figma does not render while minimized or fully covered |

## Development

```bash
bun run test        # build, then the end-to-end tests on Bun
bun run test:node   # the same tests on Node
```

The tests run a real MCP client against the real server and plugin code, with a mocked Figma API that copies the rules that usually cause errors. The [reference](docs/reference.md#development) maps the source files.

## License and credits

[MIT](LICENSE). Icons come from [Lucide](https://lucide.dev) (ISC). The sources behind the skills are listed in [skills/NOTICE.md](skills/NOTICE.md).

This project is not affiliated with or endorsed by Figma, Inc. Figma is a trademark of Figma, Inc.
