// Shared by the MCP server (Node) and the Figma plugin (Figma's sandbox).
// Keep this file free of Node and Figma APIs: types and constants only.

/** Version of the plugin this server was built with. Both sides must match. */
export const PLUGIN_VERSION = "0.5.0";

export const DEFAULT_PORT = 3055;

/** Sent by the plugin right after it connects, and again when the page changes. */
export interface PluginHello {
  fileName: string;
  pageName: string;
  editorType: string;
  pluginVersion: string;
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
  command: string;
  params: unknown;
}

/** Messages on the WebSocket, plugin → server. */
export type PluginMessage =
  | { type: "hello"; info: PluginHello }
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };
