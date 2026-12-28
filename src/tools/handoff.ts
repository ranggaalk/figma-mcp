// Tools for turning designs into code: context, assets, notes and prototypes.

import { join } from "node:path";
import { z } from "zod";
import { kebab, outputPath, writeOutput } from "../files.js";
import { BUILD_TIMEOUT_MS, PLUGIN_TIMEOUT_MARGIN_MS, type AssetResult } from "../protocol.js";
import { EXPORT_TIMEOUT_MS, normalizeNodeId, optionalId, READ_TIMEOUT_MS, SCAN_TIMEOUT_MS, textResult, type ToolContext } from "../tool-context.js";

/** Replaces the color of a one-color SVG with currentColor, so CSS decides it. */
function toCurrentColor(svg: string): string | undefined {
  const colors = new Set<string>();
  const attribute = /\b(fill|stroke|stop-color)="([^"]+)"/g;
  for (const [, , value] of svg.matchAll(attribute)) if (value !== "none") colors.add(value.toLowerCase());
  if (colors.size !== 1 || [...colors][0].startsWith("url(")) return undefined;
  return svg.replace(attribute, (whole, name, value) => (value === "none" ? whole : `${name}="currentColor"`));
}

export function registerHandoffTools({ server, bridge, guarded }: ToolContext): void {
  server.registerTool(
    "get_code_context",
    {
      title: "Read a design for writing code",
      description:
        "Everything needed to build a frame in code: the layer tree with CSS (token names included), texts, components with their properties and links to code, tokens with their values per mode, fonts, interactions and Dev Mode notes. Layers marked as asset are drawings or images: save them with export_assets instead of rebuilding them.",
      inputSchema: {
        nodeId: z.string().optional().describe("Frame to read. Default: the first selected node."),
        expandInstances: z.boolean().default(false).describe("Also describe the layers inside component instances, when the component does not exist in code yet."),
        maxNodes: z.number().int().min(1).max(2000).default(300).describe("Stop after this many layers."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ nodeId, ...params }) =>
      guarded(async () => textResult(await bridge.request("get_code_context", { ...params, nodeId: optionalId(nodeId) }, SCAN_TIMEOUT_MS))),
  );

  server.registerTool(
    "export_assets",
    {
      title: "Save layers as image files",
      description:
        "Export layers to files in the project: SVG for icons and logos, PNG or JPG for pictures (with @2x versions), PDF for print. Files are named after the layers. Returns the paths. To look at a design yourself, use export_node.",
      inputSchema: {
        nodeIds: z.array(z.string()).max(100).optional().describe("Layers to export. Default: the selection."),
        directory: z.string().describe('Folder to write to, e.g. "public/icons". Created when missing.'),
        format: z.enum(["svg", "png", "jpg", "pdf"]).default("svg"),
        scales: z.array(z.number().min(0.1).max(4)).min(1).max(4).default([1]).describe("PNG and JPG: [1, 2] also writes name@2x.png."),
        names: z.array(z.string()).optional().describe("File names without extension, in the order of nodeIds."),
        currentColor: z.boolean().default(false).describe("SVG: replace the color of one-color drawings with currentColor, so CSS can set it."),
        outlineText: z.boolean().default(true).describe("SVG: turn text into shapes, so it looks right without the font."),
        overwrite: z.boolean().default(false).describe("Replace existing files that differ."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    ({ nodeIds, directory, format, scales, names, currentColor, outlineText, overwrite }, { signal }) =>
      guarded(async () => {
        const folder = outputPath(directory);
        let ids = nodeIds?.map(normalizeNodeId);
        if (!ids?.length) {
          const selected = (await bridge.request("get_selection", { depth: 0 }, READ_TIMEOUT_MS, signal)) as Array<{ id: string }>;
          ids = selected.map((node) => node.id);
          if (!ids.length) throw new Error("Nothing is selected in Figma. Pass nodeIds, or ask the user to select the layers to export.");
        }
        if (names && names.length !== ids.length) throw new Error(`names has ${names.length} entries for ${ids.length} layers; give one per layer.`);

        const vector = format === "svg" || format === "pdf";
        const taken = new Set<string>();
        const files: Array<Record<string, unknown>> = [];
        const failed: Array<Record<string, unknown>> = [];
        for (const [i, nodeId] of ids.entries()) {
          let base: string | undefined;
          for (const scale of vector ? [1] : scales) {
            signal.throwIfAborted();
            try {
              const asset = (await bridge.request(
                "export_asset",
                { nodeId, format: format.toUpperCase() as "SVG", scale, outlineText },
                EXPORT_TIMEOUT_MS,
                signal,
              )) as AssetResult;
              if (base === undefined) {
                const wanted = kebab(names?.[i] ?? asset.name) || `layer-${nodeId.replace(/\W+/g, "-")}`;
                base = wanted;
                for (let n = 2; taken.has(base); n++) base = `${wanted}-${n}`;
                taken.add(base);
              }
              let data: Buffer = Buffer.from(asset.base64, "base64");
              const file: Record<string, unknown> = { nodeId, name: asset.name, width: asset.width * scale, height: asset.height * scale };
              if (currentColor && format === "svg") {
                const recolored = toCurrentColor(data.toString("utf8"));
                if (recolored) data = Buffer.from(recolored, "utf8");
                else file.note = "Has more than one color, so the colors were kept.";
              }
              const path = join(folder, `${base}${scale === 1 ? "" : `@${scale}x`}.${format}`);
              file.path = path;
              file.status = await writeOutput(path, data, { overwrite, signal });
              file.bytes = data.length;
              files.push(file);
            } catch (err) {
              signal.throwIfAborted();
              failed.push({ nodeId, ...(scale === 1 ? {} : { scale }), reason: (err as Error).message });
            }
          }
        }
        if (!files.length) throw new Error(`Nothing was exported. ${failed.map((f) => `${f.nodeId}: ${f.reason}`).join(" ")}`);
        return textResult({ directory: folder, files, ...(failed.length ? { failed } : {}) });
      }),
  );

  server.registerTool(
    "prepare_handoff",
    {
      title: "Prepare a screen for developers",
      description:
        "Mark a screen as ready for development, add notes that show in Dev Mode, and link layers or components to their code. Automatic undo is skipped on failure. Check notes and status before retrying. Figma stores links outside undo history and may refuse them on some plans. Notes that are already there are not added twice.",
      inputSchema: {
        nodeId: z.string().trim().min(1).optional().describe("The screen: a frame directly on the page or in a section. Default: the first selected node."),
        status: z.enum(["ready", "completed", "none"]).optional().describe('"none" removes the status.'),
        statusNote: z.string().optional().describe("Short text with the status, such as what changed."),
        notes: z
          .array(
            z.object({
              nodeId: z.string(),
              text: z.string().min(1).describe("Markdown."),
              category: z.string().optional().describe("Development, Interaction, Accessibility or Content."),
            }),
          )
          .optional()
          .describe("Behavior the picture does not show: states, limits, keyboard, loading, errors."),
        links: z
          .array(z.object({ nodeId: z.string().trim().min(1).optional().describe("Default: the screen."), url: z.url(), name: z.string().optional() }))
          .optional()
          .describe("Links to code, a story or a ticket."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ nodeId, status, statusNote, notes, links }, { signal }) =>
      guarded(async () =>
        textResult(
          await bridge.request(
            "prepare_handoff",
            {
              nodeId: optionalId(nodeId),
              status,
              statusNote,
              notes: notes?.map((note) => ({ ...note, nodeId: normalizeNodeId(note.nodeId) })),
              links: links?.map((link) => ({ ...link, nodeId: optionalId(link.nodeId) })),
            },
            BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
            signal,
          ),
        ),
      ),
  );

  server.registerTool(
    "link_prototype",
    {
      title: "Connect screens in a prototype",
      description: [
        "Make layers open other screens, overlays or web pages in Figma's prototype, usually in one undo step. A new link replaces the layer's earlier link with the same trigger.",
        'Example: {"links":[{"from":"1:20","to":"5:2"},{"from":"5:9","action":"back"}],"startAt":"1:2"}',
      ].join("\n"),
      inputSchema: {
        links: z
          .array(
            z.object({
              from: z.string().describe("Layer the user acts on, such as a button. For on: delay, the whole screen."),
              to: z.string().optional().describe("Screen to open (a frame directly on the same page), or for scroll and change-to the layer or variant."),
              url: z.string().optional().describe('For action "url".'),
              on: z.enum(["click", "hover", "press", "delay"]).default("click"),
              action: z
                .enum(["navigate", "overlay", "swap", "scroll", "change-to", "back", "close", "url", "none"])
                .default("navigate")
                .describe('"overlay" opens on top, "swap" replaces the open overlay, "close" closes it, "change-to" switches to another variant, "none" removes the link.'),
              animation: z
                .enum(["instant", "dissolve", "smart-animate", "move-in", "move-out", "push", "slide-in", "slide-out"])
                .default("instant"),
              direction: z.enum(["left", "right", "top", "bottom"]).optional().describe("For move, push and slide."),
              duration: z.number().min(1).max(10_000).optional().describe("Animation in milliseconds. Default 300."),
              delay: z.number().min(1).max(20_000).optional().describe("For on: delay, in milliseconds. Default 800."),
            }),
          )
          .min(1)
          .max(200),
        startAt: z.string().optional().describe("Screen where the prototype starts; adds a flow."),
        flowName: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ links, startAt, flowName }, { signal }) =>
      guarded(async () =>
        textResult(
          await bridge.request(
            "link_prototype",
            {
              links: links.map((link) => ({ ...link, from: normalizeNodeId(link.from), to: optionalId(link.to) })),
              startAt: optionalId(startAt),
              flowName,
            },
            BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
            signal,
          ),
        ),
      ),
  );
}
