// sync_copy: taking the text out of a design, and putting the edited or
// translated version back.

import type { CommandParams, CopyEntry } from "../../src/protocol";
import { freeSpot } from "./builder";
import { topLevelOf } from "./export";
import { fontsOfTextNode, loadFonts } from "./fonts";
import { cloneInto, instanceAround, layerPath, targetNode, walk } from "./layers";
import { errorMessage, type Json } from "./util";

/** Text layers in layer order, including the ones inside instances. */
function textsIn(root: SceneNode): TextNode[] {
  const out: TextNode[] = [];
  walk(root, (node) => {
    if (node.type === "TEXT") out.push(node);
  }, true);
  return out;
}

export async function readCopy(params: CommandParams["read_copy"]): Promise<Json> {
  const root = await targetNode(params.nodeId, "a frame");
  const texts: Json[] = [];
  let hidden = 0;
  for (const node of textsIn(root)) {
    let visible = true;
    for (let up: BaseNode | null = node; up && up !== root.parent; up = up.parent) if ((up as SceneNode).visible === false) visible = false;
    if (!visible) {
      hidden++;
      continue;
    }
    if (!node.characters.trim()) continue;
    texts.push({ id: node.id, layer: layerPath(node, root), text: node.characters });
  }
  return { root: { id: root.id, name: root.name }, texts, hidden };
}

export async function applyCopy(params: CommandParams["apply_copy"], selection: () => string | undefined, beginWrite: () => void): Promise<{ json: Json; touched: SceneNode[] }> {
  let root: SceneNode | undefined;
  const copyOf: Record<string, TextNode> = {};
  if (params.copyName) {
    let rootId = params.rootId;
    if (rootId === undefined) {
      // A CSV does not say which frame it came from, but its first text does.
      const first = params.entries[0] && (await figma.getNodeByIdAsync(params.entries[0].id));
      rootId = first?.type === "TEXT" ? topLevelOf(first).id : selection();
    }
    if (!rootId) throw new Error("Pass the nodeId of the frame the texts came from.");
    const source = await targetNode(rootId, "the frame the texts came from");
    const parent = source.parent as BaseNode & ChildrenMixin;
    const spot = parent.type === "PAGE" ? freeSpot(parent as PageNode) : undefined;
    beginWrite();
    root = await cloneInto(source, parent, parent.type === "PAGE" ? undefined : parent.children.indexOf(source) + 1);
    root.name = params.copyName;
    if (spot) Object.assign(root, spot);
    // A copy has the same layers in the same order, only with other ids.
    const originals = textsIn(source);
    const copies = textsIn(root);
    originals.forEach((node, i) => (copyOf[node.id] = copies[i]));
  }

  const changed: Json[] = [];
  const conflicts: Json[] = [];
  const failed: Json[] = [];
  const touched: SceneNode[] = [];
  let unchanged = 0;
  for (const entry of params.entries as CopyEntry[]) {
    const node = root ? copyOf[entry.id] : ((await figma.getNodeByIdAsync(entry.id)) as TextNode | null);
    if (!node || node.type !== "TEXT") {
      failed.push({ id: entry.id, layer: entry.layer, reason: node ? "is no longer a text layer" : "no longer exists" });
      continue;
    }
    const current = node.characters;
    if (current === entry.text) {
      unchanged++;
      continue;
    }
    if (!params.force && entry.original !== undefined && current !== entry.original) {
      conflicts.push({ id: node.id, layer: entry.layer, inFigma: current, inFile: entry.text });
      continue;
    }
    // Keep a failed deadline or undo boundary outside the per-text catch.
    beginWrite();
    try {
      const mixedStyles = node.fontName === figma.mixed || node.fontSize === figma.mixed || node.fills === figma.mixed || node.textCase === figma.mixed;
      await loadFonts(fontsOfTextNode(node));
      node.characters = entry.text;
      const item: Json = { id: node.id, layer: entry.layer, from: current.slice(0, 80), to: entry.text.slice(0, 80) };
      if (mixedStyles) item.note = "Had several styles in one text; the new text has the style of its first letter.";
      changed.push(item);
      touched.push(instanceAround(node) || node);
    } catch (err) {
      failed.push({ id: node.id, layer: entry.layer, reason: errorMessage(err) });
    }
  }
  const json: Json = { changed: changed.length, unchanged };
  if (root) json.copy = { id: root.id, name: root.name };
  json.changes = changed.slice(0, 50);
  if (changed.length > 50) json.changesOmitted = changed.length - 50;
  if (conflicts.length) {
    json.conflicts = conflicts;
    json.note = "Someone changed the conflicting texts in Figma after the export, so they were left alone. Decide per text, or pass force: true to use the file's version.";
  }
  if (failed.length) json.failed = failed;
  return { json, touched: root ? [root] : touched };
}
