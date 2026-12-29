// Shared by the MCP server (Node) and the Figma plugin (Figma's sandbox).
// Keep this file free of Node and Figma APIs.

/** Application version. Use PROTOCOL_VERSION for wire compatibility, including local builds. */
export const PLUGIN_VERSION = "0.5.0";
/**
 * Revision 4 requires a fresh, per-command start permit after queueing. In
 * revision 5 the plugin, not the server, refuses scripts whose view changed.
 */
export const PROTOCOL_VERSION = 5;
export const UPDATE_BOTH = "Safe cancellation is unavailable. Update the MCP server and Figma plugin together and restart both before editing.";

/**
 * Every agent session runs its own server, and each server takes the first free
 * port of this range. The plugin looks at all of them, so that several agents
 * can work in one file. Keep it in step with devAllowedDomains in
 * plugin/manifest.json.
 */
export const DEFAULT_PORT = 3055;
export const LAST_PORT = 3064;

/** Who is behind a port: the MCP client, and the folder it works in. */
export interface AgentInfo {
  name: string;
  version?: string;
  folder?: string;
}

/** Sent by the plugin right after it connects, and again when the page changes. */
export interface PluginHello {
  /** Stable across socket reconnects for one plugin run. Absent on legacy plugins. */
  sessionId?: string;
  protocolVersion?: number;
  fileName: string;
  pageName: string;
  editorType: string;
  pluginVersion: string;
  /** The plugin window shows tool calls, so it wants to hear of them (CallMessage). */
  activity?: boolean;
}

/** Parameters of each command the server can send to the plugin. */
export interface CommandParams {
  get_status: Record<string, never>;
  get_document_info: Record<string, never>;
  get_selection: { depth: number };
  get_node: { nodeId: string; depth: number };
  get_styles: { includeVariables: boolean; includeLibraries: boolean };
  get_components: { query?: string; limit: number; includeUsed: boolean };
  /** Keys, names and properties of this file's components and styles, for save_library_catalog. */
  library_snapshot: Record<string, never>;
  check_design: { nodeId?: string; maxIssues: number; minSeverity: "error" | "warning" | "info" };
  find_nodes: { query?: string; text?: string; types?: string[]; withinNodeId?: string; allPages: boolean; limit: number; fullText?: boolean };
  place_image: {
    base64: string;
    name: string;
    nodeId?: string;
    parentId?: string;
    width?: number;
    scaleMode: "FILL" | "FIT" | "CROP" | "TILE";
    screenshot?: boolean;
  };
  export_node: { nodeId?: string; scale: number; maxSize: number };
  /** `compiled` defines `__figmaBridgeMain`, produced by the server's compileSnippet. */
  execute_code: { compiled: string; timeoutMs: number; screenshot?: boolean };
  save_checkpoint: { title: string; description?: string };
  build_design: { spec: unknown; parentId?: string; index?: number; screenshot?: boolean };
  update_nodes: { updates: unknown; screenshot?: boolean };

  define_tokens: { collections?: unknown; textStyles?: unknown; paintStyles?: unknown; effectStyles?: unknown; dryRun?: boolean };
  /** Variables and styles by name, for export_tokens. */
  get_tokens: Record<string, never>;
  audit_design_system: Record<string, never>;
  find_usages: { kind: UsageKind; name: string; withinNodeId?: string; allPages: boolean; insideInstances: boolean; limit: number };
  replace_usages: {
    kind: UsageKind;
    from: string;
    to: string;
    withinNodeId?: string;
    allPages: boolean;
    /** Variables only: also change the tokens and styles that take their value from it. */
    inTokens: boolean;
    dryRun: boolean;
    screenshot?: boolean;
  };
  create_component_set: {
    name?: string;
    description?: string;
    componentId?: string;
    variants?: Array<{ nodeId: string; props?: Record<string, string> }>;
    properties?: Array<{ name: string; type: "text" | "boolean" | "swap"; layer: string; default?: string | boolean; options?: string[] }>;
    screenshot?: boolean;
  };
  list_fonts: { query?: string; limit: number };
  edit_layers: { operations: LayerOperation[]; screenshot?: boolean };
  fix_design: { nodeId?: string; rules?: string[]; dryRun?: boolean; screenshot?: boolean };
  preview_design: { nodeId?: string; widths?: number[]; modes?: string[]; longText?: number; combine: boolean; maxSize: number };
  fill_from_data: {
    nodeId: string;
    records: Array<Record<string, unknown>>;
    mapping?: Record<string, string>;
    replaceSiblings: boolean;
    gap?: number;
    screenshot?: boolean;
  };
  /** The texts of a frame, for sync_copy. */
  read_copy: { nodeId?: string };
  apply_copy: { entries: CopyEntry[]; rootId?: string; copyName?: string; force: boolean; screenshot?: boolean };
  get_code_context: { nodeId?: string; maxNodes: number; expandInstances: boolean };
  /** One file for export_assets. */
  export_asset: { nodeId: string; format: "SVG" | "PNG" | "JPG" | "PDF"; scale: number; outlineText: boolean };
  prepare_handoff: {
    nodeId?: string;
    status?: "ready" | "completed" | "none";
    statusNote?: string;
    notes?: Array<{ nodeId: string; text: string; category?: string }>;
    links?: Array<{ nodeId?: string; url: string; name?: string }>;
  };
  link_prototype: {
    links: Array<{
      from: string;
      to?: string;
      url?: string;
      on: "click" | "hover" | "press" | "delay";
      action: "navigate" | "overlay" | "swap" | "scroll" | "change-to" | "back" | "close" | "url" | "none";
      animation: "instant" | "dissolve" | "smart-animate" | "move-in" | "move-out" | "push" | "slide-in" | "slide-out";
      direction?: "left" | "right" | "top" | "bottom";
      /** Milliseconds. */
      duration?: number;
      delay?: number;
    }>;
    startAt?: string;
    flowName?: string;
  };
  get_changes: { keep: boolean; limit: number };
  show_in_figma: { nodeIds: string[] };
}

export type UsageKind = "variable" | "style" | "component";

export interface LayerOperation {
  action: "delete" | "move" | "copy";
  nodeId: string;
  parentId?: string;
  index?: number;
  before?: string;
  after?: string;
  x?: number;
  y?: number;
  count?: number;
  name?: string;
  evenIfUsed?: boolean;
}

export interface CopyEntry {
  id: string;
  text: string;
  layer?: string;
  /** The text at export time, to notice edits made in Figma since. */
  original?: string;
}

/** Time limit for build_design, update_nodes and the like inside the plugin. */
export const BUILD_TIMEOUT_MS = 60000;
/** For commands that go through the whole file, or render several screens. */
export const LONG_TIMEOUT_MS = 180000;

/** Attached to results of commands called with `screenshot: true`. */
export type ScreenshotResult = ExportResult | { skipped: string };

/** The server waits this much longer than a mutation's own time limit, so the plugin's rollback message arrives. */
export const PLUGIN_TIMEOUT_MARGIN_MS = 2000;

export type CommandName = keyof CommandParams;

// New commands default to requiring a compatible peer. preview_design creates
// temporary nodes, so it needs the same protections as a persistent edit.
const READ_COMMANDS = [
  "get_status", "get_document_info", "get_selection", "get_node", "get_styles", "get_components",
  "library_snapshot", "check_design", "find_nodes", "export_node", "get_tokens", "audit_design_system",
  "find_usages", "list_fonts", "read_copy", "get_code_context", "export_asset", "get_changes",
] as const satisfies readonly CommandName[];
export type ReadCommand = (typeof READ_COMMANDS)[number];

export function isSafeRead(command: string, params: unknown): boolean {
  if ((READ_COMMANDS as readonly string[]).includes(command)) return true;
  return (command === "define_tokens" || command === "replace_usages" || command === "fix_design") &&
    (params as { dryRun?: boolean } | undefined)?.dryRun === true;
}

export interface ExportResult {
  nodeId: string;
  name: string;
  width?: number;
  height?: number;
  scale: number;
  mimeType: "image/png";
  base64: string;
}

export interface AssetResult {
  nodeId: string;
  name: string;
  width: number;
  height: number;
  base64: string;
}

export interface PreviewResult {
  source: Record<string, unknown>;
  previews: Array<{ info: Record<string, unknown>; image?: { base64: string; mimeType: "image/png" } }>;
}

/** Messages on the WebSocket, server → plugin. */
export interface CommandMessage {
  type: "command";
  id: string;
  protocolVersion?: number;
  /** Remaining plugin time from receipt, including its queue. Required for mutations. */
  budgetMs?: number;
  /** Edits only: other edits that ran, or were sent, between this one's arrival at the server and its dispatch. */
  overlaps?: string[];
  command: string;
  params: unknown;
  /** The tool call this belongs to, for a window that shows them. */
  call?: string;
  /** Added by the plugin window, whatever the server sent: the port the command came in through. */
  client?: string;
}

/**
 * An agent called a tool. Only for the plugin window: some tools send several
 * commands, and some send none.
 */
export interface CallMessage {
  type: "call";
  id: string;
  tool: string;
  /** Its short arguments, and the length of its lists. */
  args: Record<string, string | number | boolean>;
}

/** The answer to that call is on its way to the agent. */
export interface CalledMessage {
  type: "called";
  id: string;
  error?: string;
}

/** Tells the plugin window whose server this is. An older plugin ignores it. */
export interface AgentMessage {
  type: "agent";
  /** One per server run. Tells an agent that reconnects from the next one on the same port. */
  session: string;
  agent: AgentInfo;
}

export interface CancelMessage {
  type: "cancel";
  id: string;
}

export interface StartMessage {
  type: "start";
  id: string;
  budgetMs: number;
}

/** Messages on the WebSocket, plugin → server. */
export type PluginMessage =
  | { type: "hello"; info: PluginHello }
  | { type: "ready"; id: string }
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };
