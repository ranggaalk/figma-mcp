// What the tool modules share: the bridge, and turning plugin replies into tool results.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FigmaBridge } from "./bridge.js";
import type { ScreenshotResult } from "./protocol.js";

export const READ_TIMEOUT_MS = 30_000;
export const EXPORT_TIMEOUT_MS = 60_000;
/** For reads that go through the whole file. */
export const SCAN_TIMEOUT_MS = 120_000;
/** Tool results larger than this are cut off so one call cannot flood the agent's context. */
const MAX_TEXT_CHARS = 80_000;

export type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
export type ToolResult = { content: Content[]; isError?: boolean };

export interface ToolContext {
  server: McpServer;
  bridge: FigmaBridge;
  /** Runs a tool, turning errors into error results and adding the version warning. */
  guarded(run: () => Promise<ToolResult>): Promise<ToolResult>;
}

export function toText(value: unknown): string {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.length > MAX_TEXT_CHARS) {
    text =
      text.slice(0, MAX_TEXT_CHARS) +
      `\n…[truncated: the full result was ${text.length} characters. Ask for a smaller depth or a more specific node.]`;
  }
  return text;
}

export function textResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: toText(value) }] };
}

/** Like textResult, but a `screenshot` field becomes an image block. */
export function resultWithScreenshot(value: unknown): ToolResult {
  const { screenshot, ...rest } = value as { screenshot?: ScreenshotResult } & Record<string, unknown>;
  if (!screenshot) return textResult(rest);
  if ("skipped" in screenshot) return textResult({ ...rest, screenshot: { skipped: screenshot.skipped } });
  const { base64, mimeType, ...info } = screenshot;
  return {
    content: [
      { type: "text", text: toText({ ...rest, screenshot: info }) },
      { type: "image", data: base64, mimeType },
    ],
  };
}

export const screenshotSchema = z
  .boolean()
  .default(false)
  .describe(
    "Also return a PNG of the result (the top-level frame containing it), saving a separate export_node call. Skipped with a note while the Figma window is hidden.",
  );

/** Accepts ids as they appear in Figma URLs (`12-34`) as well as API form (`12:34`). */
export function normalizeNodeId(id: string): string {
  const trimmed = id.trim();
  return /^\d+-\d+$/.test(trimmed) ? trimmed.replace("-", ":") : trimmed;
}

export const optionalId = (id: string | undefined) => (id === undefined ? undefined : normalizeNodeId(id));

export function guardWith(bridge: FigmaBridge): ToolContext["guarded"] {
  return async (run) => {
    let result: ToolResult;
    try {
      result = await bridge.withTarget(run);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
    }
    const warning = bridge.versionWarning();
    if (warning) result.content.push({ type: "text", text: warning });
    return result;
  };
}
