// Tools that change or try out existing designs.

import { extname } from "node:path";
import { z } from "zod";
import { csvRecords, outputPath, readRecords, readTextFile, toCsv, writeOutput } from "../files.js";
import { BUILD_TIMEOUT_MS, LONG_TIMEOUT_MS, PLUGIN_TIMEOUT_MARGIN_MS, type CopyEntry, type PreviewResult } from "../protocol.js";
import {
  normalizeNodeId,
  optionalId,
  resultWithScreenshot,
  SCAN_TIMEOUT_MS,
  screenshotSchema,
  textResult,
  toText,
  type Content,
  type ToolContext,
} from "../tool-context.js";

const MAX_RECORDS = 200;

/**
 * Excel turns "12:34" into a time of day and saves it as something else, so ids in a
 * CSV start with "#", which it leaves alone.
 */
const csvId = (id: string) => `#${id}`;

interface CopyFile {
  frame?: { id: string; name: string };
  texts: Array<{ id: string; layer?: string; original?: string; text: string }>;
}

function parseCopyFile(path: string, content: string): CopyFile {
  const type = extname(path).toLowerCase();
  let texts: unknown;
  let frame: CopyFile["frame"];
  if (type === ".csv" || type === ".tsv") texts = csvRecords(content, type === ".tsv" ? "\t" : undefined);
  else {
    let data: any;
    try {
      data = JSON.parse(content);
    } catch (err) {
      throw new Error(`${path} is not valid JSON: ${(err as Error).message}`);
    }
    texts = Array.isArray(data) ? data : data?.texts;
    frame = data?.frame;
  }
  if (!Array.isArray(texts) || texts.some((t) => !t || typeof t.id !== "string" || typeof t.text !== "string")) {
    throw new Error(`${path} is not a file from sync_copy: every row needs an "id" and a "text".`);
  }
  return { frame, texts: texts.map((t) => ({ ...t, id: t.id.trim().replace(/^#/, "") })) };
}

export function registerEditingTools({ server, bridge, guarded }: ToolContext): void {
  server.registerTool(
    "edit_layers",
    {
      title: "Delete, move, copy or reorder layers",
      description: [
        "Rearrange existing layers, several at a time, usually in one undo step. Copies get the colors of the variable mode (Light/Dark) they land in. Deleting a component that still has instances is refused unless evenIfUsed is true.",
        "- delete: nodeId",
        "- move: nodeId with parentId (and index), before or after another layer, or x/y. Also for reordering inside the same parent.",
        "- copy: the same destinations (default: right after the original), count, name",
        'Example: {"operations":[{"action":"copy","nodeId":"1:2","count":3},{"action":"move","nodeId":"1:9","before":"1:4"},{"action":"delete","nodeId":"1:7"}]}',
      ].join("\n"),
      inputSchema: {
        operations: z
          .array(
            z.object({
              action: z.enum(["delete", "move", "copy"]),
              nodeId: z.string(),
              parentId: z.string().optional().describe("Frame (or page) to put it in."),
              index: z.number().int().min(0).optional().describe("Position among the parent's children after the move; 0 is first (and furthest back)."),
              before: z.string().optional().describe("Put it right before this layer, in the same parent."),
              after: z.string().optional().describe("Put it right after this layer, in the same parent."),
              x: z.number().optional().describe("Position in a parent without auto layout, or on the page."),
              y: z.number().optional(),
              count: z.number().int().min(1).max(100).optional().describe("copy: how many."),
              name: z.string().optional().describe("New layer name."),
              evenIfUsed: z.boolean().optional().describe("delete: also when it is a component with instances."),
            }),
          )
          .min(1)
          .max(200),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ operations, screenshot }, { signal }) =>
      guarded(async () => {
        const cleaned = operations.map((op) => ({
          ...op,
          nodeId: normalizeNodeId(op.nodeId),
          parentId: optionalId(op.parentId),
          before: optionalId(op.before),
          after: optionalId(op.after),
        }));
        return resultWithScreenshot(await bridge.request("edit_layers", { operations: cleaned, screenshot }, BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS, signal));
      }),
  );

  server.registerTool(
    "fix_design",
    {
      title: "Fix problems found by check_design",
      description:
        "Repair the check_design findings in a frame that have one certain answer, usually in one undo step: colors equal to exactly one token get linked to it, and so do gaps, paddings and radii if the name or scope of that token says it is for them, texts matching exactly one text style get that style, text boxes too small for their text grow, inner corners get the radius that runs parallel to the corner around them, and colors stuck in another variable mode are refreshed. Findings that need a decision are listed, not changed.",
      inputSchema: {
        nodeId: z.string().trim().min(1).optional().describe("Frame to fix. Default: the first selected node."),
        rules: z.array(z.enum(["unlinked-token", "stale-variable", "unstyled-text", "text-overflow", "nested-radius", "unlinked-number"])).optional().describe("Only fix these. Default: all."),
        dryRun: z.boolean().default(false).describe("Only report what would be fixed."),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ nodeId, ...params }, { signal }) =>
      guarded(async () =>
        resultWithScreenshot(await bridge.request("fix_design", { ...params, nodeId: optionalId(nodeId) }, LONG_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS, signal)),
      ),
  );

  server.registerTool(
    "preview_design",
    {
      title: "Try a design at other widths, modes and text lengths",
      description:
        "Try a frame at other widths, in another variable mode (Dark), or with longer text. Returns pictures and new problems. Creates and removes temporary copies. Undo history may change. Manual undo can bring copies back. Avoid editing the copies and inspect the file after interruption.",
      inputSchema: {
        nodeId: z.string().trim().min(1).optional().describe("Frame to try out. Default: the first selected node."),
        widths: z.array(z.number().min(50).max(5000)).optional().describe("Widths in pixels, e.g. [320, 768, 1280]."),
        modes: z.array(z.string()).optional().describe('Variable modes by name, e.g. ["Dark"].'),
        longerText: z.number().min(5).max(300).optional().describe("Make every text this many percent longer; 40 is typical for a translation."),
        combine: z.boolean().default(false).describe("Try every width in every mode, with the longer text, instead of one change at a time."),
        maxSize: z.number().int().min(200).max(2000).default(1000).describe("Longest side of each picture in pixels."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ nodeId, longerText, ...params }, { signal }) =>
      guarded(async () => {
        const longText = longerText === undefined ? undefined : 1 + longerText / 100;
        const result = (await bridge.request(
          "preview_design",
          { ...params, nodeId: optionalId(nodeId), longText },
          LONG_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        )) as PreviewResult;
        const content: Content[] = [{ type: "text", text: toText({ source: result.source }) }];
        for (const { info, image } of result.previews) {
          content.push({ type: "text", text: toText(info) });
          if (image) content.push({ type: "image", data: image.base64, mimeType: image.mimeType });
        }
        return { content };
      }),
  );

  server.registerTool(
    "fill_from_data",
    {
      title: "Repeat a card or row with real data",
      description: [
        "Take one designed card, row or instance as the template and repeat it once per record, filling in the values, usually in one undo step. The template becomes the first record.",
        'A column goes to the component property or text layer with the same name (ignoring case and punctuation), to {{column}} placeholders inside texts, and true/false columns show or hide the layer with that name. Use mapping for other names: {"Title":"product_name"}.',
      ].join("\n"),
      inputSchema: {
        nodeId: z.string().trim().min(1).describe("The card, row or instance to repeat."),
        records: z.array(z.record(z.string(), z.unknown())).max(MAX_RECORDS).optional().describe('The data, e.g. [{"title":"Kopi","price":"Rp18.000"}].'),
        path: z.string().optional().describe("Or a .json, .csv or .tsv file holding the records."),
        limit: z.number().int().min(1).max(MAX_RECORDS).optional().describe("Use only the first records."),
        mapping: z.record(z.string(), z.string()).optional().describe("Layer or property name → column."),
        replaceSiblings: z
          .boolean()
          .default(false)
          .describe("Remove siblings with the template's type and name. Refused if they contain a component with instances elsewhere."),
        gap: z.number().optional().describe("Space between rows when the parent has no auto layout. Default 16."),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ nodeId, records, path, limit, ...params }, { signal }) =>
      guarded(async () => {
        if ((records === undefined) === (path === undefined)) throw new Error("Pass either records or path.");
        const all = records ?? (await readRecords(path as string));
        const chosen = all.slice(0, limit ?? all.length);
        if (!chosen.length) throw new Error("There are no records to fill in.");
        if (chosen.length > MAX_RECORDS) throw new Error(`There are ${all.length} records; the limit is ${MAX_RECORDS}. Pass limit to use the first ones.`);
        const result = (await bridge.request(
          "fill_from_data",
          { ...params, nodeId: normalizeNodeId(nodeId), records: chosen },
          LONG_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        )) as Record<string, unknown>;
        if (chosen.length < all.length) result.recordsNotUsed = all.length - chosen.length;
        return resultWithScreenshot(result);
      }),
  );

  server.registerTool(
    "sync_copy",
    {
      title: "Export or apply the text of a screen",
      description: [
        "Review or translate all text of a frame through a file.",
        '- export: write every visible text to a .json or .csv file with id, layer, original and text. Edit only "text"; keep the ids and originals.',
        "- apply: put the edited texts back, usually in one undo step. Texts someone changed in Figma since the export are reported, not overwritten. With copyName they go into a duplicate of the frame instead, for another language.",
      ].join("\n"),
      inputSchema: {
        action: z.enum(["export", "apply"]),
        path: z.string().describe('The file, e.g. "copy/login.json" or "copy/login.csv".'),
        nodeId: z.string().trim().min(1).optional().describe("export: frame to read (default: the selected one). apply with copyName: frame to duplicate, if not the exported one."),
        copyName: z.string().optional().describe('apply: name for a duplicate that gets the texts, e.g. "Login (EN)".'),
        force: z.boolean().default(false).describe("apply: also replace texts that changed in Figma since the export."),
        overwrite: z.boolean().default(false).describe("export: replace an existing file, including edits in it."),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ action, path, nodeId, copyName, force, overwrite, screenshot }, { signal }) =>
      guarded(async () => {
        if (action === "export") {
          const target = outputPath(path);
          const type = extname(target).toLowerCase();
          if (type !== ".json" && type !== ".csv") throw new Error('The file name must end in ".json" or ".csv".');
          const { root, texts, hidden } = (await bridge.request("read_copy", { nodeId: optionalId(nodeId) }, SCAN_TIMEOUT_MS, signal)) as {
            root: { id: string; name: string };
            texts: Array<{ id: string; layer: string; text: string }>;
            hidden: number;
          };
          if (!texts.length) throw new Error(`"${root.name}" has no visible text.`);
          const content =
            type === ".csv"
              ? // The byte order mark makes Excel read the file as UTF-8.
                "\uFEFF" + toCsv([["id", "layer", "original", "text"], ...texts.map((t) => [csvId(t.id), t.layer, t.text, t.text])])
              : JSON.stringify({ frame: root, texts: texts.map(({ id, layer, text }) => ({ id, layer, original: text, text })) }, null, 2) + "\n";
          const status = await writeOutput(target, content, { overwrite, signal });
          return textResult({ path: target, status, frame: root, texts: texts.length, ...(hidden ? { hiddenTextsLeftOut: hidden } : {}) });
        }

        const file = await readTextFile(path);
        const { frame, texts } = parseCopyFile(file.path, file.text);
        const entries: CopyEntry[] = [];
        let notEdited = 0;
        const empty: string[] = [];
        for (const { id, layer, original, text } of texts) {
          if (original !== undefined && text === original) notEdited++;
          else if (!text.trim() && original?.trim()) empty.push(layer ?? id);
          else entries.push({ id, layer, original, text });
        }
        if (!entries.length) {
          throw new Error(`Nothing to apply: ${notEdited} text(s) are the same as when they were exported${empty.length ? ` and ${empty.length} are empty` : ""}. Edit the "text" values in ${file.path} first.`);
        }
        const result = (await bridge.request(
          "apply_copy",
          { entries, rootId: optionalId(nodeId) ?? frame?.id, copyName, force, screenshot },
          LONG_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
          signal,
        )) as Record<string, unknown>;
        if (notEdited) result.notEdited = notEdited;
        if (empty.length) result.emptyInFile = empty;
        return resultWithScreenshot(result);
      }),
  );
}
