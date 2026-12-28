// Rendering nodes to PNG.

import type { AssetResult, CommandParams, ExportResult, ScreenshotResult } from "../../src/protocol";
import { errorMessage, isApiObject, requireNode, round, withTimeout } from "./util";

const EXPORT_LIMIT_MS = 45000;
const EXPORT_LIMIT_HIDDEN_MS = 8000;
const THUMBNAIL_LIMIT_MS = 1500;

/**
 * Figma stops rendering while its window is minimized or fully covered, and
 * `exportAsync` then never settles. The UI iframe reports page visibility so
 * exports can fail quickly with an explanation instead of hanging.
 */
let windowHidden = false;

export const HIDDEN_WINDOW_HELP =
  "Figma pauses rendering while its window is minimized or completely covered by other windows. " +
  "Ask the user to keep the Figma window visible on screen (for example next to the terminal), then try again.";

export function setWindowHidden(hidden: boolean): void {
  windowHidden = hidden;
}

export function isWindowHidden(): boolean {
  return windowHidden;
}

/** The frame directly on the page that contains `node`, so a screenshot shows the change in context. */
export function topLevelOf(node: SceneNode): SceneNode {
  let current: SceneNode = node;
  while (current.parent && current.parent.type !== "PAGE" && current.parent.type !== "DOCUMENT") {
    current = current.parent as SceneNode;
  }
  return current;
}

/** First scene node found in a value returned by agent code (the value itself, or inside arrays/objects). */
export function findNodeIn(value: unknown, depth = 0): SceneNode | undefined {
  if (isApiObject(value) && typeof (value as any).exportAsync === "function" && (value as any).type !== "PAGE") {
    return value as SceneNode;
  }
  if (depth >= 2 || typeof value !== "object" || value === null) return undefined;
  const items = Array.isArray(value) ? value : Object.keys(value).map((key) => (value as any)[key]);
  for (const item of items) {
    const found = findNodeIn(item, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** A screenshot to send along with a tool result. Never throws: problems become `skipped`. */
export async function screenshotOf(node: SceneNode | undefined): Promise<ScreenshotResult> {
  if (!node || node.removed) return { skipped: "There was no node to capture." };
  if (windowHidden) return { skipped: "The Figma window is hidden, so Figma is not rendering. " + HIDDEN_WINDOW_HELP };
  try {
    return await exportNode({ nodeId: node.id, scale: 1, maxSize: 1600 });
  } catch (err) {
    return { skipped: errorMessage(err) };
  }
}

/** A small picture of a layer, only to compare with another one. Undefined when Figma does not draw it. */
export async function thumbnail(node: SceneNode): Promise<Uint8Array | undefined> {
  if (windowHidden || node.removed) return undefined;
  const constraint = { type: node.width >= node.height ? ("WIDTH" as const) : ("HEIGHT" as const), value: 64 };
  try {
    return await withTimeout(node.exportAsync({ format: "PNG", constraint }), THUMBNAIL_LIMIT_MS, () => new Error("too slow"));
  } catch (err) {
    return undefined;
  }
}

/** Size of everything on a page, which has no width or height of its own. */
function pageBounds(page: PageNode): { width: number; height: number } | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const child of page.children) {
    const box = ("absoluteRenderBounds" in child && child.absoluteRenderBounds) || child.absoluteBoundingBox;
    if (!box) continue;
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }
  return minX === Infinity ? undefined : { width: maxX - minX, height: maxY - minY };
}

export async function exportNode(params: { nodeId?: string; scale?: number; maxSize?: number }): Promise<ExportResult> {
  let node: BaseNode | undefined;
  if (params.nodeId) node = await requireNode(params.nodeId);
  else node = figma.currentPage.selection[0];
  if (!node) throw new Error("Nothing is selected in Figma. Pass a nodeId, or ask the user to select a node.");
  if (node.type === "DOCUMENT") throw new Error("The document itself cannot be exported. Export a page or a node.");

  let size: { width: number; height: number } | undefined;
  if (node.type === "PAGE") {
    await node.loadAsync();
    size = pageBounds(node);
    if (!size) throw new Error(`Page "${node.name}" is empty, so there is nothing to export.`);
  } else if (typeof (node as any).width === "number") {
    size = { width: (node as any).width, height: (node as any).height };
  }

  const requested = Number(params.scale);
  let scale = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 4) : 1;
  const maxSize = Number(params.maxSize) > 0 ? Number(params.maxSize) : 1600;
  if (size) {
    const longest = Math.max(size.width, size.height) * scale;
    if (longest > maxSize) scale = (scale * maxSize) / longest;
  }

  const exportedNode = node;
  const hiddenAtStart = windowHidden;
  const limitMs = hiddenAtStart ? EXPORT_LIMIT_HIDDEN_MS : EXPORT_LIMIT_MS;
  const bytes = await withTimeout(
    (node as SceneNode).exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale } }),
    limitMs,
    () =>
      new Error(
        `Figma did not finish rendering "${exportedNode.name}" within ${limitMs / 1000} s. ` +
          (hiddenAtStart || windowHidden
            ? "The Figma window is currently hidden. " + HIDDEN_WINDOW_HELP
            : "If the node is very large, lower the scale or export a smaller node. Otherwise: " + HIDDEN_WINDOW_HELP),
      ),
  );
  return {
    nodeId: node.id,
    name: node.name,
    width: size ? round(size.width) : undefined,
    height: size ? round(size.height) : undefined,
    scale: round(scale, 3),
    mimeType: "image/png",
    base64: figma.base64Encode(bytes),
  };
}

/** One file for export_assets, at full size: assets are not scaled down like screenshots. */
export async function exportAsset(params: CommandParams["export_asset"]): Promise<AssetResult> {
  const node = await requireNode(params.nodeId);
  if (node.type === "DOCUMENT" || node.type === "PAGE") throw new Error("a page cannot be exported as an asset; pass a layer");
  const target = node as SceneNode;
  if (target.visible === false) throw new Error(`"${node.name}" is hidden, so there is nothing to export`);
  const settings =
    params.format === "SVG"
      ? { format: "SVG" as const, svgOutlineText: params.outlineText }
      : params.format === "PDF"
        ? { format: "PDF" as const }
        : { format: params.format, constraint: { type: "SCALE" as const, value: params.scale } };
  // Vectors do not need the renderer, but Figma holds every export back while its window is hidden.
  const limitMs = windowHidden ? EXPORT_LIMIT_HIDDEN_MS : EXPORT_LIMIT_MS;
  const bytes = await withTimeout(target.exportAsync(settings), limitMs, () => new Error(`Figma did not finish exporting "${node.name}" within ${limitMs / 1000} s. ${HIDDEN_WINDOW_HELP}`));
  return { nodeId: node.id, name: node.name, width: round(target.width), height: round(target.height), base64: figma.base64Encode(bytes) };
}
