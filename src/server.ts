#!/usr/bin/env bun
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { FigmaBridge } from "./bridge.js";
import { followRequests, forwardInput, MAX_MESSAGE_BYTES, targetedInput } from "./stdio.js";
import { catalogStyles, saveCatalog, searchCatalogComponents } from "./catalog.js";
import { compileSnippet } from "./compile.js";
import { oneOf, readInputFile, readJsonFile } from "./files.js";
import { readImageFile } from "./images.js";
import { loadSkills, skillFile, skillText } from "./skills.js";
import { agentInfo } from "./agent.js";
import { BUILD_TIMEOUT_MS, DEFAULT_PORT, LAST_PORT, PLUGIN_TIMEOUT_MARGIN_MS, PLUGIN_VERSION, type ExportResult } from "./protocol.js";
import { resolveSpecIcons } from "./icons.js";
import { nodeSpecSchema, updatePropsSchema } from "./spec-schema.js";
import {
  EXPORT_TIMEOUT_MS,
  guardWith,
  normalizeNodeId,
  optionalId,
  READ_TIMEOUT_MS,
  resultWithScreenshot,
  SCAN_TIMEOUT_MS,
  screenshotSchema,
  textResult,
  type ToolContext,
} from "./tool-context.js";
import { registerEditingTools } from "./tools/editing.js";
import { registerHandoffTools } from "./tools/handoff.js";
import { registerSessionTools } from "./tools/session.js";
import { registerSystemTools } from "./tools/system.js";

/** One port, or a range such as "3055-3064". */
function portRange(setting: string | undefined): [number, number] {
  if (setting === undefined || !setting.trim()) return [DEFAULT_PORT, LAST_PORT];
  const [, first, last = first] = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(setting) ?? [];
  const range: [number, number] = [Number(first), Number(last)];
  if (!first || range[0] < 1 || range[1] > 65535 || range[0] > range[1]) {
    throw new Error(`FIGMA_BRIDGE_PORT must be a port or a range such as "${DEFAULT_PORT}-${LAST_PORT}". Got "${setting}".`);
  }
  return range;
}

const [FIRST_PORT, END_PORT] = portRange(process.env.FIGMA_BRIDGE_PORT);
const HOST = process.env.FIGMA_BRIDGE_HOST ?? "127.0.0.1";

const bridge = new FigmaBridge(FIRST_PORT, HOST, END_PORT);
const guarded = guardWith(bridge);

/** Reads a build_design spec from a .json file and checks its shape like an inline spec. */
async function readSpecFile(specPath: string): Promise<z.infer<typeof nodeSpecSchema>> {
  const { value, path } = await readJsonFile(specPath, "specPath");
  const parsed = nodeSpecSchema.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `spec${issue.path.map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`)).join("")}: ${issue.message}`)
      .join("\n");
    throw new Error(`specPath: ${path} is not a valid spec and nothing was created.\n${details}`);
  }
  return parsed.data;
}

const server = new McpServer(
  { name: "figma-bridge", version: PLUGIN_VERSION },
  {
    instructions: [
      // Codex shows the model only this line, cut at 250 characters, until it looks up a tool.
      "Designs, edits and reads screens and components in the Figma file the user has open. Call get_skill first: ui-design before designing, restyling or reviewing a screen; design-direction to build it, polish-screen for finishing touches.",
      "Typical loop: get_status to confirm the connection → get_document_info / get_selection / get_node / get_styles to understand the file → build_design to create screens and components, update_nodes to change existing nodes → look at the screenshot (screenshot: true) and fix what is off.",
      "Prefer a dedicated tool over execute_code: edit_layers (delete, move, copy, reorder), create_component_set, define_tokens, fill_from_data (repeat a card or row with data), sync_copy (review or translate all text), link_prototype. execute_code is for what no tool covers; inside it, the `h` helpers give the build_design builder.",
      "Changing tools report the problems they find in a `check` field; fix them before moving on. On a finished screen run check_design for the full report (layout, contrast, spacing, corners, type), fix_design for the findings with one certain answer, and preview_design to see it at other widths, in other modes and with longer text.",
      "Reuse the file's design system instead of hard-coding values: get_styles lists styles and variables, get_components lists components. In specs, bind colors and spacing with { \"variable\": \"name\" } or { \"style\": \"name\" }, text with textStyle, and place components with type \"instance\". Before renaming, replacing or deleting a token or component, look at find_usages.",
      "From design to code: get_code_context for structure, CSS and token names, export_tokens and export_assets to write files into the project.",
      "The user edits the file too: get_changes tells what changed since you last looked. With several files open, select_file chooses which one gets the commands.",
      "Before changing a design you did not just create, call save_checkpoint, so the user can restore it from the version history.",
      "Avoid simultaneous edits; with otherAgents in get_status, use node ids. Failed calls can leave changes. A single undo attempt can also affect concurrent edits. After interruption, match the Command ID in the error or get_status.bridge.recentInterruptions with recentCancellations. Check writeLock and inspect the document before retrying. An edit can commit before its screenshot finishes.",
      "Large inputs can stay on disk: build_design takes specPath (a .json file) instead of spec, and execute_code takes codePath (a .js/.ts file) instead of code, plus dataPath (a .json file, in scope as `data`).",
      "get_skill also has design-system, accessibility, ux-writing, copywriting, data-visualization, usability-review and design-handoff: read the one that fits.",
      'The link to Figma is a local plugin, not the REST API. If a tool reports that it is not connected, ask the user to run Plugins → Development → "Figma MCP Bridge" in Figma desktop.',
    ].join("\n"),
  },
);

const depthSchema = z
  .number()
  .int()
  .min(0)
  .max(10)
  .default(2)
  .describe("How many levels of children to include. 0 returns only the node itself with a childCount.");

server.registerTool(
  "get_status",
  {
    title: "Figma connection status",
    description:
      "Check the active Figma file, page and selection, recent cancellations by command id, any edit lock waiting for Figma setters, and the other agents connected to this file. Their edits and yours take turns, so keep to your own frames. Call this first.",
    annotations: { readOnlyHint: true },
  },
  () =>
    guarded(async () => {
      const status = bridge.status();
      if (!bridge.connected) {
        return textResult({ connected: false, ...status, hint: bridge.notConnectedMessage() });
      }
      const live = await bridge.request("get_status", {}, READ_TIMEOUT_MS);
      return textResult({ connected: true, ...(live as object), bridge: status });
    }),
);

server.registerTool(
  "get_document_info",
  {
    title: "Document overview",
    description:
      "List the file's pages and the top-level frames/nodes on the current page (id, name, type, position, size). Use it to find node ids to inspect or export.",
    annotations: { readOnlyHint: true },
  },
  () => guarded(async () => textResult(await bridge.request("get_document_info", {}, READ_TIMEOUT_MS))),
);

server.registerTool(
  "get_selection",
  {
    title: "Read the current selection",
    description:
      "Return the nodes the user has selected in Figma, with layout, fills, strokes, text and component details, plus children down to `depth`.",
    inputSchema: { depth: depthSchema },
    annotations: { readOnlyHint: true },
  },
  ({ depth }) => guarded(async () => textResult(await bridge.request("get_selection", { depth }, READ_TIMEOUT_MS))),
);

server.registerTool(
  "get_node",
  {
    title: "Read a node",
    description:
      "Return one node by id with layout, fills, strokes, text and component details, plus children down to `depth`. Property names match the Figma Plugin API, so they can be used directly in execute_code.",
    inputSchema: {
      nodeId: z.string().describe('Node id such as "12:34". The "12-34" form from a Figma URL also works.'),
      depth: depthSchema,
    },
    annotations: { readOnlyHint: true },
  },
  ({ nodeId, depth }) =>
    guarded(async () =>
      textResult(await bridge.request("get_node", { nodeId: normalizeNodeId(nodeId), depth }, READ_TIMEOUT_MS)),
    ),
);

server.registerTool(
  "get_styles",
  {
    title: "Read local styles and variables",
    description:
      "Return the file's local paint, text and effect styles, and its variable collections with values per mode. Check this before designing so new work reuses the existing design tokens. With includeLibraries, also list variables from enabled team libraries and styles from saved library catalogs (see save_library_catalog), with the keys needed to use them.",
    inputSchema: {
      includeVariables: z.boolean().default(true).describe("Set to false to skip variables in files with very many."),
      includeLibraries: z.boolean().default(false).describe("Also list team-library variables and catalog styles."),
    },
    annotations: { readOnlyHint: true },
  },
  ({ includeVariables, includeLibraries }) =>
    guarded(async () => {
      const styles = (await bridge.request("get_styles", { includeVariables, includeLibraries }, READ_TIMEOUT_MS)) as Record<string, unknown>;
      if (includeLibraries) styles.libraryCatalogStyles = await catalogStyles();
      return textResult(styles);
    }),
);

server.registerTool(
  "check_design",
  {
    title: "Check a design for problems",
    description: [
      "Measure a frame and everything in it, and list what is off, each with the node id, its layer path, the numbers and a suggested fix. These are measurements, not a verdict: no findings does not mean the design is good, so look at a screenshot too.",
      "- error: text that does not fit its fixed box, words that come apart in a box too narrow for them, fonts that are not installed",
      "- warning: content cut off or sticking out of its parent, layers outside their frame, frames left at Figma's 100 px default size, text contrast below WCAG AA, borders and icons of controls below 3:1, touch targets under 24 px, colors equal to a design token but not linked to it, copies that show another variable mode, content that eats into the padding, rows whose text starts 1-4 px off the line of the others",
      "- info: colors outside the palette, text without a text style, numbers equal to a token but not linked, default layer names, touch targets under 44 px on phones; and craft: corners that do not nest, groups no further apart than their contents, cards or icons of one kind with slightly different numbers, text under 12 px, fills nobody can see, two largest texts that compete, three or more small labels in spaced-out capitals, repeated headings, mixed year formats. Craft findings can be on purpose: judge each one.",
      'The full report adds measured: the gaps, paddings (top right bottom left), radii, text and icon sizes in use, most frequent first ("16×9" is 16 px, nine times).',
      "Contents of component instances are checked in their main component. fix_design repairs the findings that have one certain answer.",
    ].join("\n"),
    inputSchema: {
      nodeId: z.string().optional().describe("Frame to check. Default: the first selected node."),
      minSeverity: z.enum(["error", "warning", "info"]).default("info").describe("Leave out less severe issues."),
      maxIssues: z.number().int().min(1).max(200).default(50),
    },
    annotations: { readOnlyHint: true },
  },
  ({ nodeId, minSeverity, maxIssues }) =>
    guarded(async () =>
      textResult(
        await bridge.request(
          "check_design",
          { nodeId: optionalId(nodeId), minSeverity, maxIssues },
          SCAN_TIMEOUT_MS,
        ),
      ),
    ),
);

server.registerTool(
  "find_nodes",
  {
    title: "Find layers",
    description:
      "Search for layers by name, by text content and/or by type, on the current page, inside one node, or across all pages. Returns ids, layer paths and positions, which is cheaper than reading whole trees in large files.",
    inputSchema: {
      query: z.string().optional().describe("Part of the layer name (case-insensitive)."),
      text: z.string().optional().describe("Part of the text content; matches text layers only."),
      types: z
        .array(z.string())
        .optional()
        .describe('Node types such as ["FRAME", "TEXT", "INSTANCE", "COMPONENT"].'),
      withinNodeId: z.string().optional().describe("Only search inside this node."),
      allPages: z.boolean().default(false).describe("Search every page instead of the current one."),
      fullText: z.boolean().default(false).describe("Return whole texts instead of their first 80 characters."),
      limit: z.number().int().min(1).max(500).default(50),
    },
    annotations: { readOnlyHint: true },
  },
  ({ query, text, types, withinNodeId, allPages, fullText, limit }) =>
    guarded(async () =>
      textResult(
        await bridge.request(
          "find_nodes",
          { query, text, types, withinNodeId: optionalId(withinNodeId), allPages, fullText, limit },
          SCAN_TIMEOUT_MS,
        ),
      ),
    ),
);

server.registerTool(
  "get_components",
  {
    title: "List components",
    description:
      "List components and component sets in this file (with their properties and variant options), library components already used in the file, and matches from saved library catalogs. Place one with build_design type \"instance\" and component set to its name, id or key.",
    inputSchema: {
      query: z.string().optional().describe('Filter by name, e.g. "button".'),
      limit: z.number().int().min(1).max(500).default(50).describe("Maximum results per group."),
      includeUsed: z
        .boolean()
        .default(true)
        .describe("Scan instances for library components already used in this file (slower in very large files)."),
    },
    annotations: { readOnlyHint: true },
  },
  ({ query, limit, includeUsed }) =>
    guarded(async () => {
      const result = (await bridge.request("get_components", { query, limit, includeUsed }, SCAN_TIMEOUT_MS)) as Record<string, unknown>;
      const catalogs = await searchCatalogComponents(query, limit);
      if (catalogs.length > 0) result.libraryCatalogs = catalogs;
      else result.libraryCatalogsHint = "No saved library catalogs match. To use a team library's components here, open the library file, run the plugin there and call save_library_catalog once.";
      return textResult(result);
    }),
);

server.registerTool(
  "save_library_catalog",
  {
    title: "Save this file as a library catalog",
    description:
      "Run this in a library file (one whose components and styles are published to a team library). It saves their names, keys and properties on this computer, so get_components and get_styles in other files can find them and build_design can import them by key. Only published items can be imported elsewhere; each entry shows its publish status.",
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  () =>
    guarded(async () => {
      const snapshot = (await bridge.request("library_snapshot", {}, SCAN_TIMEOUT_MS)) as {
        fileName: string;
        components: Array<Record<string, unknown>>;
        styles: Array<Record<string, unknown>>;
      };
      const path = await saveCatalog(snapshot as any);
      const unpublished = [...snapshot.components, ...snapshot.styles].filter((item) => item.published === "UNPUBLISHED").length;
      return textResult({
        saved: path,
        library: snapshot.fileName,
        components: snapshot.components.length,
        styles: snapshot.styles.length,
        unpublished,
        hint: unpublished
          ? `${unpublished} item(s) are not published yet; publish the library in Figma so other files can import them.`
          : "Other files can now find these with get_components / get_styles (includeLibraries).",
      });
    }),
);

server.registerTool(
  "place_image",
  {
    title: "Add an image file",
    description:
      "Put a PNG, JPEG or GIF from this computer into Figma: as a new rectangle at its natural size (or scaled to width), or as the fill of an existing node. Returns an imageHash to reuse in build_design / update_nodes as fill: { \"image\": \"<imageHash>\" }. Windows paths (C:\\…) are read through /mnt/c.",
    inputSchema: {
      path: z.string().describe("Path to the image file."),
      nodeId: z.string().trim().min(1).optional().describe("Fill this existing node with the image instead of creating a rectangle."),
      parentId: z.string().optional().describe("Frame to put the new rectangle in. Default: free space on the current page."),
      width: z.number().positive().optional().describe("Scale the new rectangle to this width, keeping the aspect ratio."),
      scaleMode: z.enum(["fill", "fit", "crop", "tile"]).default("fill").describe("How the image fills its node."),
      name: z.string().optional().describe("Layer name. Default: the file name."),
      screenshot: screenshotSchema,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ path, nodeId, parentId, width, scaleMode, name, screenshot }, { signal }) =>
    guarded(async () => {
      const image = await readImageFile(path);
      return resultWithScreenshot(
        await bridge.request(
          "place_image",
          {
            base64: image.base64,
            name: name ?? image.name,
            nodeId: optionalId(nodeId),
            parentId: optionalId(parentId),
            width,
            scaleMode: scaleMode.toUpperCase() as "FILL" | "FIT" | "CROP" | "TILE",
            screenshot,
          },
          BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        ),
      );
    }),
);

server.registerTool(
  "export_node",
  {
    title: "Export a node as an image",
    description:
      "Render a node (frame, component, group, page, …) to PNG and return the image so you can see the design. Use it after every meaningful change to verify the result visually. The Figma window must be visible on screen: Figma does not render while it is minimized or fully covered (get_status reports this as figmaWindowVisible).",
    inputSchema: {
      nodeId: z.string().optional().describe("Node to render. Defaults to the first selected node."),
      scale: z.number().min(0.05).max(4).default(1).describe("Export scale; 2 gives sharper detail."),
      maxSize: z
        .number()
        .int()
        .min(64)
        .max(4096)
        .default(1600)
        .describe("Longest side of the image in pixels. The scale is reduced if the export would exceed it."),
    },
    annotations: { readOnlyHint: true },
  },
  ({ nodeId, scale, maxSize }) =>
    guarded(async () => {
      const params = { nodeId: optionalId(nodeId), scale, maxSize };
      const { base64, mimeType, ...info } = (await bridge.request(
        "export_node",
        params,
        EXPORT_TIMEOUT_MS,
      )) as ExportResult;
      return {
        content: [
          { type: "image", data: base64, mimeType },
          { type: "text", text: JSON.stringify(info) },
        ],
      };
    }),
);

server.registerTool(
  "execute_code",
  {
    title: "Run Plugin API code in Figma",
    description: [
      "Run JavaScript (or TypeScript) against the Figma Plugin API in the open file. Prefer build_design and update_nodes; use this for what they cannot express.",
      "",
      "The code is the body of an async function: use `await` freely and `return` a value to get it back. `figma` is the Plugin API global. `console.log` output is returned too. Returned nodes come back as {id, name, type, x, y, width, height}; return the ids of what you create so you can inspect or export them afterwards.",
      "",
      "`h` holds builder helpers that handle fonts and sizing rules for you:",
      "- `await h.build(spec, { parent?, index? })` creates nodes from a build_design spec and returns the root node.",
      "- `await h.apply(nodeOrId, props)` changes a node with update_nodes props.",
      "- `await h.setText(nodeOrId, 'text')` replaces text after loading the fonts it uses.",
      "- `await h.font('Inter', 600)` resolves and loads a font, returning its FontName.",
      "- `h.paint('#4F46E5')` returns a fills/strokes array; `h.color('#4F46E5')` returns { r, g, b }.",
      "- `await h.clone(nodeOrId, { parent?, index? })` copies a node (default: next to the original). Use it instead of `node.clone()` when the copy goes into a frame with another variable mode, such as from a Dark frame into a Light one: a plain clone keeps the colors of the mode it came from.",
      "- `await h.refreshVariables(nodeOrId)` makes Figma resolve variable-bound colors again for a node and everything in it; the fix for the `stale-variable` warning from check_design.",
      "- `await h.annotate(nodeOrId, 'markdown note', 'Development')` adds a Dev Mode annotation and keeps the existing ones (assigning `[...node.annotations, note]` yourself fails, because Figma returns `label` next to `labelMarkdown` but accepts only one).",
      "",
      "Rules of the Plugin API that commonly cause errors:",
      "- Load fonts before changing text: `await figma.loadFontAsync({ family: 'Inter', style: 'Regular' })`, then set `fontName` and `characters`.",
      "- The file uses dynamic page loading, so use the async variants: `figma.getNodeByIdAsync`, `figma.setCurrentPageAsync`, `instance.getMainComponentAsync`, `figma.getLocalPaintStylesAsync`, `node.setFillStyleIdAsync`, `figma.variables.getLocalVariablesAsync`, and `await page.loadAsync()` before reading another page's children.",
      "- Colors are `{ r, g, b }` with channels from 0 to 1, e.g. `fills = [{ type: 'SOLID', color: { r: 1, g: 0.4, b: 0 } }]`. Opacity belongs on the paint, not in the color.",
      "- `fills`, `strokes` and `effects` are immutable arrays: assign a new array rather than mutating in place.",
      "- For auto layout set `layoutMode` on the frame first. Set a child's `layoutSizingHorizontal/Vertical` to 'FILL' or 'HUG' only after it has been appended to an auto-layout parent.",
      "- Turning on auto layout also turns on `strokesIncludedInLayout`: a 1px border then takes 1px of the frame's inner space, so do not add 1px padding on top of it to keep children off the border.",
      "- For a layer placed freely inside an auto-layout frame, prefer `h.build` with `absolute: true`, `x`, `y` and `constraints` over setting `layoutPositioning` and `constraints` by hand.",
      "- New nodes appear at (0, 0) on the current page. Append them to their parent, or position them away from existing content.",
      "- `figma.setCurrentPageAsync` does not finish while the Figma window is hidden (get_status: figmaWindowVisible). Work on another page through `page.loadAsync()` and `page.appendChild()` instead of switching to it.",
      "- Do not call `figma.closePlugin()` (it disconnects this bridge) or `figma.commitUndo()` / `figma.triggerUndo()` (the bridge manages undo). Code that does is rejected.",
      "- Locked groups on the page named `Kursor …` are the agents' cursors, not part of the design. The bridge moves and removes them.",
      "",
      "Edits sent together run in the order they were sent. Use explicit node IDs in parallel calls. A script that may read the selection does not start if the user or an overlapping edit in the same file changed it, and no script starts if the page changed. Scripts that write Dev Mode status or component properties can leave several undo steps and skip automatic undo. Await all work before returning. The timeout includes queue time. Inspect the file after any interruption before retrying.",
      "",
      "Files instead of long arguments: `codePath` runs the code in a .js, .mjs or .ts file (give it instead of `code`), and `dataPath` reads a .json file and puts its parsed content in scope as `data`, so a large spec or data set never has to be typed into the call, e.g. `for (const spec of data.screens) await h.build(spec);`.",
    ].join("\n"),
    inputSchema: {
      code: z.string().optional().describe("Body of an async function. `figma`, `h` and `console` are in scope. Give this or codePath."),
      codePath: z
        .string()
        .optional()
        .describe("Path to a .js, .mjs or .ts file holding the body of the async function, instead of code."),
      dataPath: z
        .string()
        .optional()
        .describe("Path to a .json file (up to 20 MB). Its parsed content is in scope as `data`."),
      timeoutMs: z
        .number()
        .int()
        .min(1000)
        .max(300_000)
        .default(30_000)
        .describe("Time limit in milliseconds, including time waiting for earlier edits."),
      screenshot: screenshotSchema.describe(
        "Also return a PNG of the top-level frame containing the first node the code returns (or the selection).",
      ),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  ({ code, codePath, dataPath, timeoutMs, screenshot }, { signal }) =>
    guarded(async () => {
      oneOf(code, codePath, "code", "codePath");
      const source = code ?? (await readInputFile(codePath as string, "codePath", [".js", ".mjs", ".ts"])).text;
      const dataJson = dataPath === undefined ? undefined : (await readJsonFile(dataPath, "dataPath")).text;
      if (!bridge.connected) throw new Error(bridge.notConnectedMessage());
      const compiled = await compileSnippet(source, dataJson);
      return resultWithScreenshot(
        await bridge.request("execute_code", { compiled, timeoutMs, screenshot }, timeoutMs + PLUGIN_TIMEOUT_MARGIN_MS, signal),
      );
    }),
);

server.registerTool(
  "build_design",
  {
    title: "Build a design from a spec",
    description: [
      "Designing or restyling a screen? Read the ui-design skill with get_skill first.",
      "Create a frame (screen, card, component…) and everything inside it from one JSON spec, normally in one undo step. The whole spec is checked before anything is created; errors name the exact path, e.g. spec.children[2].fill.",
      "",
      "Node types: frame (auto layout by default), component, instance, text, rect, ellipse, line (divider) and svg (icons, by Lucide name or as markup).",
      "Frames are vertical auto layout unless layout says otherwise, and hug their content; use width/height \"fill\" to stretch inside an auto-layout parent. For cards in rows and columns use layout \"grid\" with columns. Fonts are loaded for you (default Inter, size 16).",
      "Without parentId the result is placed in empty space on the current page. Automatic selection and scrolling are skipped if a script is waiting or the view changed, and the selection is taken back for a script that was sent before the build finished. With parentId it is added inside that frame (at index, or last).",
      "",
      "Example:",
      '{"type":"frame","name":"Card","width":360,"padding":24,"gap":12,"fill":"#FFFFFF","radius":16,"stroke":"#E2E8F0","shadow":{"y":4,"blur":16,"color":"#0F172A14"},"children":[',
      ' {"type":"text","text":"Upgrade to Pro","size":20,"weight":600,"color":"#0F172A"},',
      ' {"type":"text","text":"Unlimited projects and priority support.","width":"fill","color":"#475569","lineHeight":1.5},',
      ' {"type":"line","fill":"#E2E8F0"},',
      ' {"type":"frame","layout":"horizontal","width":"fill","align":"end","gap":8,"children":[',
      '  {"type":"frame","name":"Button","padding":[10,16],"radius":8,"fill":"#4F46E5","children":[{"type":"text","text":"Upgrade","weight":600,"color":"#FFFFFF"}]}]}]}',
      "",
      "Returns the ids of the created nodes by spec path, for later update_nodes calls.",
      "",
      "A large spec can come from a file: write it as JSON and pass `specPath` instead of `spec`.",
    ].join("\n"),
    inputSchema: {
      spec: nodeSpecSchema.optional().describe("The root node to create, with its children. Give this or specPath."),
      specPath: z
        .string()
        .optional()
        .describe("Path to a .json file (up to 20 MB) holding the spec, instead of spec."),
      parentId: z.string().optional().describe("Frame (or page) to add the result to. Default: the current page."),
      index: z.number().int().min(0).optional().describe("Position among the parent's children. Default: last."),
      screenshot: screenshotSchema,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ spec, specPath, parentId, index, screenshot }, { signal }) =>
    guarded(async () => {
      oneOf(spec, specPath, "spec", "specPath");
      const root = spec ?? (await readSpecFile(specPath as string));
      return resultWithScreenshot(
        await bridge.request(
          "build_design",
          { spec: resolveSpecIcons(root), parentId: optionalId(parentId), index, screenshot },
          BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        ),
      );
    }),
);

server.registerTool(
  "update_nodes",
  {
    title: "Change existing nodes",
    description: [
      "Change properties of existing nodes using the build_design format, normally in one undo step. All updates are checked before any is applied.",
      "Which props apply depends on the node: frames take layout/gap/padding/align/fill/stroke/radius/shadow…, text takes text/spans/font/weight/size/color/align…, shapes take fill/stroke/radius, icons take color and strokeWeight (lines). width/height/name/x/y/opacity/visible work on all.",
      'When turning on layout for a frame that had none, also give width/height ("hug" to fit the content): Figma otherwise keeps the cross-axis size fixed, which can cut content off.',
      'Example: {"updates":[{"nodeId":"12:34","props":{"fill":"#F8FAFC","padding":[16,24]}},{"nodeId":"12:40","props":{"text":"Save changes","weight":600}}]}',
    ].join("\n"),
    inputSchema: {
      updates: z
        .array(
          z.object({
            nodeId: z.string().describe('Node id such as "12:34".'),
            props: updatePropsSchema,
          }),
        )
        .min(1),
      screenshot: screenshotSchema,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ updates, screenshot }, { signal }) =>
    guarded(async () =>
      resultWithScreenshot(
        await bridge.request(
          "update_nodes",
          { updates: updates.map((u) => ({ ...u, nodeId: normalizeNodeId(u.nodeId) })), screenshot },
          BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        ),
      ),
    ),
);

server.registerTool(
  "save_checkpoint",
  {
    title: "Save a version checkpoint",
    description:
      "Save a named version to the file's version history (File → Show version history in Figma), so the user can restore the design as it is now. Call it before changing designs that already existed, especially before large edits.",
    inputSchema: {
      title: z.string().min(1).max(200).describe('Short version name, e.g. "Before restyling the login screen".'),
      description: z.string().max(1000).optional().describe("What is about to change."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ title, description }, { signal }) =>
    guarded(async () =>
      textResult(await bridge.request("save_checkpoint", { title, description }, 60_000 + PLUGIN_TIMEOUT_MARGIN_MS, signal)),
    ),
);

const context: ToolContext = { server, bridge, guarded };
registerSystemTools(context);
registerEditingTools(context);
registerHandoffTools(context);
registerSessionTools(context);

// ------------------------------------------------------------------ skills

const skills = loadSkills();
const skillByName = new Map(skills.map((skill) => [skill.name, skill]));

function skillBody(name: string): string {
  const skill = skillByName.get(name);
  return skill ? skillText(skill) : `(The ${name} skill is not installed with this server.)`;
}

function promptResult(description: string, text: string) {
  return { description, messages: [{ role: "user" as const, content: { type: "text" as const, text } }] };
}

if (skills.length > 0) {
  const names = skills.map((skill) => skill.name) as [string, ...string[]];

  server.registerTool(
    "get_skill",
    {
      title: "Read a design skill",
      description: [
        "Design know-how written for this bridge, in Markdown. Read one before starting that kind of work, above all before designing or polishing a screen. Call without a name to list the skills, with a name to read one, and with name and file to read a file that the skill refers to:",
        ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
      ].join("\n"),
      inputSchema: {
        name: z.enum(names).optional().describe("Skill to read. Leave out to list them."),
        file: z.string().optional().describe('A file the skill refers to, e.g. "references/direction.md" of ui-design. Leave out to read the skill itself.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ name, file }) =>
      guarded(async () => {
        if (!name) {
          if (file) throw new Error("Pass the name of the skill that the file belongs to.");
          return textResult({
            skills: skills.map(({ name, description, uri, files }) => ({ name, description, uri, ...(files.length ? { files: files.map(({ path }) => path) } : {}) })),
          });
        }
        if (!file) return { content: [{ type: "text", text: skillBody(name) }] };
        const skill = skillByName.get(name)!;
        const found = skillFile(skill, file);
        if (!found) {
          const known = skill.files.map(({ path }) => path).join(", ");
          throw new Error(`${name} has no file "${file}". ${known ? `It has: ${known}.` : "It is one text: call get_skill with the name alone."}`);
        }
        return { content: [{ type: "text", text: found.text }] };
      }),
  );

  for (const skill of skills) {
    server.registerResource(
      `skill-${skill.name}`,
      skill.uri,
      { title: `Skill: ${skill.name}`, description: skill.description, mimeType: "text/markdown" },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: skillText(skill) }] }),
    );
    for (const file of skill.files) {
      server.registerResource(
        `skill-${skill.name}-${file.path}`,
        file.uri,
        { title: `Skill: ${skill.name}, ${file.path}`, description: `Part of the ${skill.name} skill.`, mimeType: "text/markdown" },
        async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: file.text }] }),
      );
    }
  }

  const target = (nodeId: string | undefined) =>
    nodeId ? `the node ${nodeId}` : "the frame selected in Figma (ask the user to select one if nothing is selected)";

  server.registerPrompt(
    "design_screen",
    {
      title: "Design a screen",
      description: "Design a new screen or section in the open Figma file, using the file's design system, then review it.",
      argsSchema: {
        brief: z.string().describe("What to design: purpose, audience, content, constraints."),
        platform: z.string().optional().describe('For example "desktop 1440", "mobile 390".'),
      },
    },
    ({ brief, platform }) =>
      promptResult(
        "Design a screen",
        [
          "Design this in the Figma file that is open through figma-bridge:",
          "",
          brief,
          platform ? `\nPlatform: ${platform}` : "",
          "",
          "Follow the ui-design skill below for what to design: the facts, one idea from the subject, the style, the states. Read the files it names with get_skill.",
          "Then read design-direction with get_skill for how to build it: read the file's design system, write a short plan, build with build_design using the file's variables, styles and components, review the screenshot and the check results and fix what is off.",
          "Apply the accessibility and ux-writing skills to what you build, copywriting where the text has to persuade, and data-visualization for charts (read them with get_skill).",
          "Finish by reporting what you built (frame name and id), the main decisions, your assumptions, and anything you could not verify.",
          "",
          "---",
          "",
          skillBody("ui-design"),
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "audit_design",
    {
      title: "Audit a design",
      description: "Review a frame for usability, accessibility, copy and design-system consistency, without changing it.",
      argsSchema: {
        nodeId: z.string().optional().describe("Frame to review. Default: the current selection."),
        focus: z.string().optional().describe('Narrow the review, for example "accessibility" or "copy".'),
      },
    },
    ({ nodeId, focus }) =>
      promptResult(
        "Audit a design",
        [
          `Review ${target(nodeId)} in the open Figma file. This is read-only: do not change anything.`,
          focus ? `Focus on: ${focus}.` : "Cover usability (get_skill usability-review), accessibility, interface copy (get_skill ux-writing) and consistency with the file's design system (unlinked tokens, hard-coded values, components that should have been used).",
          "Start with check_design. Inspect existing states with find_nodes, get_node and get_components. Use export_node if the Figma window is visible. Skip temporary copies and report any untested widths or modes.",
          "Report findings in a table ordered by severity, with node ids, layer paths and concrete fixes. Then ask which ones to fix.",
          "",
          "---",
          "",
          skillBody("accessibility"),
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "polish_screen",
    {
      title: "Polish a screen",
      description: "Make an existing screen look crafted instead of generic, on a copy next to the original, without changing its content.",
      argsSchema: {
        nodeId: z.string().optional().describe("Frame to polish. Default: the current selection."),
        notes: z.string().optional().describe('What matters to you, for example "keep the uppercase labels" or "change it in place".'),
      },
    },
    ({ nodeId, notes }) =>
      promptResult(
        "Polish a screen",
        [
          `Polish ${target(nodeId)} in the open Figma file: repair the craft (spacing, corners, alignment, icons, type) and keep its content and character.`,
          notes ? `\nNotes: ${notes}\n` : "",
          "Follow the polish-screen skill below. Leave the original untouched and polish a copy next to it, unless the notes ask for the change in place. Finish with the report it describes, with the name and id of each frame that is left.",
          "",
          "---",
          "",
          skillBody("polish-screen"),
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "setup_design_system",
    {
      title: "Set up a design system",
      description: "Create or extend variables, styles and components in the open Figma file.",
      argsSchema: {
        brief: z.string().optional().describe("Brand colours, fonts, the components needed, or what to extend."),
      },
    },
    ({ brief }) =>
      promptResult(
        "Set up a design system",
        [
          "Set up or extend the design system in the Figma file that is open through figma-bridge.",
          brief ? `\nBrief: ${brief}\n` : "",
          "Start by reading what already exists (get_styles, get_components) and summarise it with your plan: collections and modes, token names, text and effect styles, components and their variants. If the brief leaves major choices open, ask before creating; otherwise go ahead, following the skill below, and verify the result with get_styles and get_components.",
          "",
          "---",
          "",
          skillBody("design-system"),
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "review_copy",
    {
      title: "Review interface copy",
      description: "Review and improve the text in a frame; changes are proposed first and applied only after approval.",
      argsSchema: {
        nodeId: z.string().optional().describe("Frame whose text to review. Default: the current selection."),
        language: z.string().optional().describe('Language and tone, for example "Indonesian, informal (kamu)".'),
      },
    },
    ({ nodeId, language }) =>
      promptResult(
        "Review interface copy",
        [
          `Review the interface text in ${target(nodeId)}.`,
          language ? `Language and tone: ${language}.` : "Keep the language the design already uses.",
          "List every text with find_nodes (fullText: true), then propose changes as a table (where, current, proposed, why), following the skill below. Do not change anything until the user approves; then apply with update_nodes and check the result.",
          "",
          "---",
          "",
          skillBody("ux-writing"),
        ].join("\n"),
      ),
  );
}

bridge.start();
server.server.oninitialized = () => bridge.identify(agentInfo(server.server.getClientVersion(), process.cwd()));
// Without a handler the SDK drops malformed messages and stdin errors silently.
server.server.onerror = (error) => console.error("[figma-bridge] MCP:", error.message.slice(0, 300));
const input = targetedInput(bridge, (id, bytes) => {
  const message =
    `This request has ${bytes} bytes; the limit over stdio is ${MAX_MESSAGE_BYTES}. It was not run. ` +
    "Write large input to a file and pass codePath, dataPath or specPath.";
  console.error("[figma-bridge]", message);
  if (id !== undefined) void transport.send({ jsonrpc: "2.0", id, error: { code: ErrorCode.InvalidRequest, message } });
});
const transport = new StdioServerTransport(input, process.stdout, { maxBufferSize: MAX_MESSAGE_BYTES });
await server.connect(transport);
const answered = followRequests(bridge, transport);
// The client is gone once stdin ends. Finish what it asked for, then leave the
// port to the next session. Without this the process would hold it for good.
input.once("end", async () => {
  await answered();
  bridge.stop();
  await server.close();
  // Nothing should be left to wait for. If something is, stop once the replies are out.
  process.stdout.write("", () => setTimeout(() => process.exit(0), 1000).unref());
});
// Replies to a client that is gone fail here. The end of stdin does the rest.
process.stdout.on("error", (error) => console.error("[figma-bridge] stdout:", error.message));
forwardInput(process.stdin, input, transport);
