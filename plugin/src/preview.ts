// preview_design: how a screen holds up at other widths, in other modes and with
// longer text. Remove the copies explicitly without walking undo history.

import type { CommandParams, PreviewResult } from "../../src/protocol";
import { freeSpot } from "./builder";
import { checkDesign, type Issue } from "./checks";
import { exportNode, HIDDEN_WINDOW_HELP, isWindowHidden } from "./export";
import { fontsOfTextNode, loadFonts } from "./fonts";
import { layerPath, targetNode, walk } from "./layers";
import { errorMessage, round, safe, type Json } from "./util";

interface Variant {
  label: string;
  width?: number;
  mode?: string;
  longText?: number;
}

type ModeSetting = { collection: VariableCollection; modeId: string };

/** The collections that have a mode with this name. Matching is by name, so "Dark" switches all of them. */
async function modesNamed(name: string): Promise<ModeSetting[]> {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const out: ModeSetting[] = [];
  const known: string[] = [];
  for (const collection of collections) {
    for (const mode of collection.modes) {
      if (collection.modes.length > 1 && known.indexOf(mode.name) === -1) known.push(mode.name);
      if (mode.name.toLowerCase() === name.toLowerCase()) out.push({ collection, modeId: mode.modeId });
    }
  }
  if (!out.length) throw new Error(`No variable collection in this file has a mode "${name}". ${known.length ? `Modes: ${known.join(", ")}` : "All its collections have a single mode"}.`);
  return out;
}

/** Repeats the text's own words, so the language and letter widths stay realistic. */
export function lengthen(text: string, factor: number): string {
  const extra = Math.max(1, Math.ceil(text.length * (factor - 1)));
  let filler = text;
  while (filler.length < extra) filler += " " + text;
  return text + " " + filler.slice(0, extra).trim();
}

async function lengthenTexts(root: SceneNode, factor: number): Promise<number> {
  const texts: TextNode[] = [];
  walk(root, (node) => {
    // Numbers and symbols do not get longer in another language.
    if (node.type === "TEXT" && node.characters.toLowerCase() !== node.characters.toUpperCase()) texts.push(node);
  }, true);
  let skipped = 0;
  for (const text of texts) {
    try {
      await loadFonts(fontsOfTextNode(text));
      text.characters = lengthen(text.characters, factor);
    } catch (_) {
      skipped++;
    }
  }
  return skipped;
}

/** Rule and path of every layer with this problem; layers that share one are listed once. */
async function keysOf(issue: Issue, root: SceneNode): Promise<string[]> {
  const also = await Promise.all((issue.alsoNodeIds || []).map((id) => figma.getNodeByIdAsync(id)));
  return [issue.path, ...also.filter((node) => !!node).map((node) => layerPath(node as SceneNode, root))].map((path) => `${issue.rule}|${path}`);
}

/** Problems this copy has and the original does not, compared by rule and layer path. */
async function newIssues(issues: Issue[], copy: SceneNode, known: string[]): Promise<Issue[]> {
  const left: Record<string, number> = {};
  for (const key of known) left[key] = (left[key] || 0) + 1;
  const fresh: Issue[] = [];
  for (const issue of issues) if ((await keysOf(issue, copy)).filter((key) => !(left[key]-- > 0)).length) fresh.push(issue);
  return fresh;
}

function variantsFor(params: CommandParams["preview_design"], source: SceneNode): Variant[] {
  const widths = (params.widths || []).filter((width) => Math.abs(width - source.width) > 0.5);
  const modes = params.modes || [];
  const out: Variant[] = [];
  if (params.combine) {
    for (const width of widths.length ? widths : [undefined]) {
      for (const mode of modes.length ? modes : [undefined]) out.push({ label: "", width, mode, longText: params.longText });
    }
  } else {
    for (const width of widths) out.push({ label: "", width });
    for (const mode of modes) out.push({ label: "", mode });
    if (params.longText) out.push({ label: "", longText: params.longText });
  }
  for (const variant of out) {
    variant.label = [
      variant.width !== undefined ? `${variant.width} px wide` : "",
      variant.mode || "",
      variant.longText ? `text ${Math.round((variant.longText - 1) * 100)}% longer` : "",
    ].filter(Boolean).join(", ");
  }
  return out;
}

const MAX_VARIANTS = 8;

// Do not remove a clone if a user has moved it or added layers to it
// during rendering. Never retry a native remove that may have partly run.
function cleanupFor(copy: SceneNode, page: PageNode): () => void {
  const ids = new Set<string>();
  walk(copy, (node) => { ids.add(node.id); });
  const id = copy.id;
  let attempted = false;
  return () => {
    if (copy.removed) return;
    if (attempted) throw new Error(`Check preview copy ${id}.`);
    if (copy.parent?.id !== page.id) throw new Error(`Preview copy ${id} was moved.`);
    walk(copy, (node) => {
      if (!ids.has(node.id)) throw new Error(`Preview copy ${id} contains a new layer ${node.id}.`);
    });
    attempted = true;
    copy.remove();
    if (!copy.removed) throw new Error(`Could not remove the preview copy ${id}.`);
  };
}

export async function previewDesign(params: CommandParams["preview_design"], page: PageNode, pending: { cleanup?: () => void }): Promise<PreviewResult> {
  const source = await targetNode(params.nodeId, "a frame");
  const variants = variantsFor(params, source);
  if (!variants.length) throw new Error(`Nothing to try out: give widths other than the frame's own ${round(source.width)} px, modes, or longText.`);
  if (variants.length > MAX_VARIANTS) throw new Error(`That is ${variants.length} versions; the limit is ${MAX_VARIANTS} per call.`);
  const settings: Record<string, ModeSetting[]> = {};
  for (const { mode } of variants) if (mode) settings[mode] = await modesNamed(mode);

  const baseline = (await checkDesign(source, 200, "warning", { stale: false, resolve: true })).issues;
  const known: string[] = [];
  for (const issue of baseline) known.push(...(await keysOf(issue, source)));
  const inherited = safe(() => source.resolvedVariableModes) || {};
  const heightHugs = safe(() => (source as FrameNode).layoutSizingVertical) === "HUG";
  const hidden = isWindowHidden();

  const previews: PreviewResult["previews"] = [];
  for (const variant of variants) {
    const spot = freeSpot(page);
    const copy = source.clone() as FrameNode;
    // If reading the initial tree itself fails, ownership is uncertain.
    pending.cleanup = () => { throw new Error(`Check preview copy ${copy.id}.`); };
    pending.cleanup = cleanupFor(copy, page);
    page.appendChild(copy);
    copy.x = spot.x;
    copy.y = spot.y;
    const wanted: Record<string, string> = { ...inherited };
    for (const { collection, modeId } of (variant.mode && settings[variant.mode]) || []) wanted[collection.id] = modeId;
    // Setting a mode also makes Figma work out every bound color again (see refreshVariables).
    for (const id of Object.keys(wanted)) {
      const collection = await figma.variables.getVariableCollectionByIdAsync(id);
      if (collection && collection.modes.length > 1) safe(() => copy.setExplicitVariableModeForCollection(collection, wanted[id]));
    }
    if (variant.width !== undefined) {
      safe(() => (copy.layoutSizingHorizontal = "FIXED"));
      copy.resize(variant.width, copy.height);
      if (heightHugs) copy.layoutSizingVertical = "HUG";
    }
    const unchanged = variant.longText ? await lengthenTexts(copy, variant.longText) : 0;

    const { issues } = await checkDesign(copy, 200, "warning", { stale: false, resolve: true });
    const fresh = await newIssues(issues, copy, known);
    const item: Json = {
      label: variant.label,
      width: round(copy.width),
      height: round(copy.height),
      newProblems: fresh.slice(0, 15).map(({ severity, rule, path, message, suggestion }) => ({ severity, rule, path, message, suggestion })),
    };
    if (fresh.length > 15) item.newProblemsOmitted = fresh.length - 15;
    if (unchanged) item.note = `${unchanged} text(s) could not be changed (missing fonts).`;
    let image;
    if (hidden) item.screenshot = "Skipped: the Figma window is hidden. " + HIDDEN_WINDOW_HELP;
    else {
      try {
        const { base64, mimeType, scale } = await exportNode({ nodeId: copy.id, scale: 1, maxSize: params.maxSize });
        image = { base64, mimeType };
        item.scale = scale;
      } catch (err) {
        item.screenshot = errorMessage(err);
      }
    }
    previews.push({ info: item, image });
    pending.cleanup();
    pending.cleanup = undefined;
  }
  return {
    source: { id: source.id, name: source.name, width: round(source.width), height: round(source.height), problems: baseline.length },
    previews,
  };
}
