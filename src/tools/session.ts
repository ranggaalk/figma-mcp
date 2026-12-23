// Tools for working next to the user: what they changed, where to look, which file.

import { z } from "zod";
import { normalizeNodeId, READ_TIMEOUT_MS, textResult, type ToolContext } from "../tool-context.js";

export function registerSessionTools({ server, bridge, guarded }: ToolContext): void {
  server.registerTool(
    "get_changes",
    {
      title: "See what the user changed",
      description:
        "List the layers the user (or a colleague) created, changed or deleted since the last call, or since the plugin started, with the changed properties and their present values. Your own changes through this bridge are left out. Call it before continuing on a design the user may have edited. Only pages opened while the plugin runs are watched.",
      inputSchema: {
        keep: z.boolean().default(false).describe("Do not start over: report the same changes again next time."),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    (params) => guarded(async () => textResult(await bridge.request("get_changes", params, READ_TIMEOUT_MS))),
  );

  server.registerTool(
    "show_in_figma",
    {
      title: "Show layers to the user",
      description: "Select layers in Figma and zoom to them, switching page if needed, so the user sees what you are talking about.",
      inputSchema: { nodeIds: z.array(z.string()).min(1).max(100).describe("Layers on one page, or a page.") },
      annotations: { readOnlyHint: true },
    },
    ({ nodeIds }) => guarded(async () => textResult(await bridge.request("show_in_figma", { nodeIds: nodeIds.map(normalizeNodeId) }, READ_TIMEOUT_MS))),
  );

  server.registerTool(
    "select_file",
    {
      title: "Choose the Figma file to work in",
      description:
        "When the plugin runs in several open files, choose which one gets the commands. Without a file, commands go to the file that connected last. Returns the connected files.",
      inputSchema: { file: z.string().optional().describe("File name (or part of it), or the connection id from get_status.") },
      annotations: { readOnlyHint: true },
    },
    ({ file }) =>
      guarded(async () => {
        bridge.select(file);
        const { selectedFile, connections } = bridge.status();
        return textResult({ selectedFile: selectedFile ?? null, connections });
      }),
  );
}
