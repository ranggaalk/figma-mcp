// What the plugin window shows of a command: which layers it is about, what
// changed in them, and pictures of the screen before and after.
//
// Nothing here may change what a command does. All of it is off until the window
// asks for it, an edit waits for it at most WAIT_MS, and what goes wrong is left out.

import type { CommandMessage } from "../../src/protocol";
import { isSafeRead } from "../../src/protocol";
import { zoomFor, type ActivityMessage, type Box, type Known, type LayerChange, type Picture, type Value } from "./activity-types";
import { lastName, onNodeChange } from "./changes";
import { layersOn, moveCursor, putBack, takeOff } from "./cursors";
import { findNodeIn, isWindowHidden } from "./export";
import { colorToHex, round, safe, withTimeout } from "./util";

/** A picture takes Figma 35 to 75 ms (measured), so an edit seldom waits this long. */
const WAIT_MS = 300;
/** Figma reports an edit about 100 ms after it, and an edit that changed nothing never. */
const REPORT_MS = 200;
const QUEUED_MS = 250;
const PROGRESS_MS = 60;
const PARTIAL_MS = 700;
const PICTURE_LIMIT_MS = 1500;
const MAX_LAYERS = 300;
const MAX_SHOWN = 12;
const MAX_SHOTS = 6;
const MAX_PIXELS = 2400;

type Look = Record<string, Value>;
interface Snapshot {
  name: string;
  type: string;
  look: Look;
  at?: Rect;
}
interface Shot extends Omit<Picture, "boxes"> {
  scale: number;
}

let pictures: boolean | undefined;
const stories = new Map<string, Story>();
/** The latest picture of a screen, as long as it still looks like that. */
const shots = new Map<string, Shot>();
/** Goes up when something changes. Figma draws a screen as it is when the export ends, not when it was asked for. */
let changesSeen = 0;
function outdated(frame?: string): void {
  changesSeen++;
  if (frame === undefined) shots.clear();
  else shots.delete(frame);
}
/** What is left to do for the last edit. The next one waits for it, or it would show up in there. */
let settling: Promise<unknown> = Promise.resolve();
/** Agents that have a picture in the window. Until then, their reads get one too. */
const seen = new Set<string | undefined>();

/** From the window: whether it shows activity, and whether it has room for pictures. */
export function watch(withPictures: boolean | undefined): void {
  pictures = withPictures;
  outdated();
  seen.clear();
}

const nativeThen = Promise.prototype.then;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const quietly = (work: Promise<unknown>) => work.then(() => {}, () => {});

// ------------------------------------------------------------------ layers

const isPage = (node: BaseNode | null) => !node || node.type === "PAGE" || node.type === "DOCUMENT";

/** The screen a layer is on: the outermost frame, inside a section if there is one. */
function screenOf(node: SceneNode): SceneNode {
  let current: SceneNode = node;
  while (!isPage(current.parent) && current.parent!.type !== "SECTION") current = current.parent as SceneNode;
  return current;
}

async function findLayers(ids: string[]): Promise<SceneNode[]> {
  const found = await Promise.all(ids.map((id) => figma.getNodeByIdAsync(id).catch(() => null)));
  return found.filter((node) => node && !isPage(node)) as SceneNode[];
}

/** The layers and everything in them, up to a limit. */
function withChildren(roots: SceneNode[]): SceneNode[] {
  const out = roots.slice(0, MAX_LAYERS);
  for (let i = 0; i < out.length && out.length < MAX_LAYERS; i++) {
    const node = out[i];
    if (node.type !== "INSTANCE" && "children" in node) out.push(...node.children.slice(0, MAX_LAYERS - out.length));
  }
  return Array.from(new Set(out));
}

/** The ids in the parameters of a command. They have not been checked yet. */
function idsIn(command: string, params: any): string[] {
  const list = (value: unknown, key: string): unknown[] => (Array.isArray(value) ? value.map((item) => item && item[key]) : []);
  const ids: unknown[] = [params.nodeId, ...(Array.isArray(params.nodeIds) ? params.nodeIds : [])];
  if (command === "update_nodes") ids.push(...list(params.updates, "nodeId"));
  else if (command === "edit_layers") ids.push(...list(params.operations, "nodeId"), ...list(params.operations, "parentId"));
  else if (command === "apply_copy") ids.push(...list(params.entries, "id"));
  else if (command === "link_prototype") ids.push(...list(params.links, "from"), ...list(params.links, "to"));
  else if (command === "create_component_set") ids.push(params.componentId, ...list(params.variants, "nodeId"));
  else if (command === "prepare_handoff") ids.push(...list(params.notes, "nodeId"));
  else if (command === "execute_code") ids.push(...(String(params.compiled).match(/\bI?\d+:\d+(?:;\d+:\d+)*\b/g) || []));
  ids.push(params.parentId, params.withinNodeId);
  return Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))).slice(0, MAX_LAYERS);
}

// -------------------------------------------------------------- appearance

const SIZE = ["width", "height", "x", "y"];

function paintOf(paints: unknown): Value {
  if (paints === figma.mixed) return "mixed";
  const shown = (paints as Paint[]).filter((paint) => paint.visible !== false);
  const top = shown[shown.length - 1];
  if (!top) return null;
  if (top.type !== "SOLID") return top.type === "IMAGE" ? "image" : top.type === "VIDEO" ? "video" : "gradient";
  const token = top.boundVariables?.color?.id;
  return { color: colorToHex({ ...top.color, a: top.opacity }), ...(token ? { token } : {}) };
}

/** What people see of a layer, by the names the window has words for. */
function lookOf(node: SceneNode): Look {
  const n = node as any;
  const out: Look = {};
  const put = (key: string, read: () => unknown) => {
    const value = safe(read);
    if (value !== undefined) out[key] = value === figma.mixed ? "mixed" : (value as Value);
  };
  const number = (key: string, field: string) => put(key, () => {
    const value = n[field];
    if (typeof value !== "number") return value;
    const token = n.boundVariables?.[field]?.id;
    return token ? { number: round(value), token } : round(value);
  });
  if (node.type === "TEXT") {
    put("text", () => node.characters.slice(0, 200));
    number("fontSize", "fontSize");
    put("font", () => (node.fontName === figma.mixed ? node.fontName : `${node.fontName.family} ${node.fontName.style}`));
    put("textStyle", () => (typeof node.textStyleId === "string" ? (node.textStyleId ? { style: node.textStyleId } : null) : node.textStyleId));
    put("lineHeight", () => {
      const value = node.lineHeight;
      return value === figma.mixed ? value : value.unit === "AUTO" ? "auto" : round(value.value) + (value.unit === "PERCENT" ? "%" : "");
    });
    put("letterSpacing", () => (node.letterSpacing === figma.mixed ? node.letterSpacing : round(node.letterSpacing.value) + (node.letterSpacing.unit === "PERCENT" ? "%" : "")));
    put("align", () => node.textAlignHorizontal);
  }
  put("fill", () => ("fills" in n ? paintOf(n.fills) : undefined));
  put("stroke", () => ("strokes" in n ? paintOf(n.strokes) : undefined));
  if (Array.isArray(n.strokes) && n.strokes.length) number("strokeWeight", "strokeWeight");
  if (n.cornerRadius === figma.mixed) put("radius", () => [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius].map((r) => round(r)).join(" "));
  else put("radius", () => {
    const token = n.boundVariables?.topLeftRadius?.id;
    return typeof n.cornerRadius === "number" && token ? { number: n.cornerRadius, token } : n.cornerRadius;
  });
  put("shadow", () => {
    const shadow = n.effects.filter((effect: Effect) => effect.visible !== false)[0];
    if (!shadow) return null;
    return shadow.offset ? [shadow.offset.x, shadow.offset.y, shadow.radius].map((part) => round(part)).join(" ") : "blur";
  });
  put("opacity", () => round(n.opacity * 100) + "%");
  put("variant", () => (n.variantProperties ? Object.keys(n.variantProperties).map((key) => n.variantProperties[key]).join(", ") : undefined));
  put("layout", () => n.layoutMode);
  if (n.layoutMode && n.layoutMode !== "NONE") {
    number("gap", "itemSpacing");
    put("padding", () => {
      const sides = [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft].map((side) => round(side));
      const token = n.boundVariables?.paddingLeft?.id;
      if (sides.some((side) => side !== sides[0])) return sides.join(" ");
      return token ? { number: sides[0], token } : sides[0];
    });
    put("alignment", () => `${n.primaryAxisAlignItems} ${n.counterAxisAlignItems}`);
  }
  put("parent", () => (isPage(node.parent) ? undefined : node.parent!.name));
  put("visible", () => n.visible);
  put("name", () => n.name);
  put("rotation", () => (n.rotation ? round(n.rotation) + "°" : 0));
  for (const key of SIZE) put(key, () => (typeof n[key] === "number" ? Math.round(n[key]) : undefined));
  return out;
}

const snapshotOf = (node: SceneNode): Snapshot => ({
  name: node.name, type: node.type, look: lookOf(node), at: safe(() => node.absoluteBoundingBox) || undefined,
});

/** Variables and styles have ids. People know them by name. */
async function named(value: Value | undefined): Promise<Value | undefined> {
  if (typeof value !== "object" || value === null) return value;
  if ("style" in value) return { style: (await figma.getStyleByIdAsync(value.style).catch(() => null))?.name ?? "" };
  if (!value.token) return value;
  const variable = await figma.variables.getVariableByIdAsync(value.token).catch(() => null);
  return variable ? { ...value, token: variable.name } : value;
}

// ---------------------------------------------------------------- pictures

function boxIn(frame: SceneNode, at: Rect | null | undefined, radius: unknown): Box | undefined {
  const origin = safe(() => frame.absoluteBoundingBox);
  if (!origin || !at) return undefined;
  // The whole screen needs no outline.
  if (at.width >= origin.width * 0.95 && at.height >= origin.height * 0.95) return undefined;
  return { x: at.x - origin.x, y: at.y - origin.y, width: at.width, height: at.height, radius: typeof radius === "number" ? radius : 0 };
}

const boxesIn = (frame: SceneNode, nodes: SceneNode[]) => nodes
  .filter((node) => node !== frame && screenOf(node) === frame).slice(0, 8)
  .map((node) => boxIn(frame, safe(() => node.absoluteBoundingBox), (node as any).cornerRadius))
  .filter((box): box is Box => !!box);

const scaleOf = (frame: SceneNode, boxes: Box[]) => Math.min(2, zoomFor(frame.width, boxes) * 2, MAX_PIXELS / frame.width, MAX_PIXELS / frame.height);
const canDraw = (frame: SceneNode) => pictures === true && !isWindowHidden() && !frame.removed && frame.visible && frame.width > 0 && frame.height > 0;
const exportOf = (frame: SceneNode, scale: number) =>
  frame.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: scale }, useAbsoluteBounds: true });
const shotOf = (frame: SceneNode, scale: number, bytes: Uint8Array): Shot =>
  ({ frame: frame.id, name: frame.name, width: frame.width, height: frame.height, bytes, scale });

async function shoot(frame: SceneNode, boxes: Box[]): Promise<Picture | undefined> {
  if (!canDraw(frame)) return undefined;
  const scale = scaleOf(frame, boxes);
  let shot = shots.get(frame.id);
  if (!shot || shot.scale < scale * 0.7) {
    const start = changesSeen;
    try {
      shot = shotOf(frame, scale, await withTimeout(exportOf(frame, scale), PICTURE_LIMIT_MS, () => new Error("too slow")));
    } catch (_) {
      return undefined;
    }
    shots.delete(frame.id);
    if (start === changesSeen) shots.set(frame.id, shot);
    if (shots.size > MAX_SHOTS) shots.delete(shots.keys().next().value!);
  }
  const { scale: _, ...picture } = shot;
  return { ...picture, boxes };
}

// ------------------------------------------------------------------ stories

type Notice = { kind: LayerChange["kind"]; type: string; props: Set<string> };
/** Figma's names of properties, for changes seen only afterwards. */
const KEYS: Record<string, string> = {
  characters: "text", fills: "fill", strokes: "stroke", cornerRadius: "radius", topLeftRadius: "radius", topRightRadius: "radius", bottomLeftRadius: "radius",
  bottomRightRadius: "radius", effects: "shadow", fontName: "font", layoutMode: "layout", itemSpacing: "gap", paddingLeft: "padding", paddingRight: "padding",
  paddingTop: "padding", paddingBottom: "padding", primaryAxisAlignItems: "alignment", counterAxisAlignItems: "alignment", textAlignHorizontal: "align", textStyleId: "textStyle",
};

/** Commands that say exactly which layers they change. */
const EXACT = ["update_nodes", "apply_copy", "edit_layers", "place_image", "link_prototype", "prepare_handoff"];
/** Commands that can change anything in the layers they name. */
const WIDE = ["execute_code", "fix_design", "replace_usages", "fill_from_data"];
const LOOKS = ["check_design", "export_node", "preview_design", "show_in_figma"];
const READS = ["get_node", "get_code_context", "read_copy", "export_asset", "get_selection"];

const newestLayer = () => layersOn(figma.currentPage).pop();

class Story {
  private readonly id: string;
  private readonly command: string;
  private readonly client: string | undefined;
  private readonly params: any;
  private edit: boolean;
  private readonly targets: Promise<SceneNode[]>;
  private found: SceneNode[] = [];
  /** While a script runs: the cursors it must not meet, and the last layer on the page before it. */
  private hidden: { cursors: ReturnType<typeof takeOff>; newest?: SceneNode } | undefined;
  private readonly before = new Map<string, Snapshot>();
  readonly noticed = new Map<string, Notice>();
  private frame: SceneNode | undefined;
  private started = false;
  private over = false;
  private told = 0;
  private partial = 0;

  constructor(message: CommandMessage) {
    this.id = message.id;
    this.command = message.command;
    this.client = message.client;
    this.params = message.params || {};
    this.edit = !isSafeRead(message.command, message.params) && !LOOKS.includes(message.command) && message.command !== "save_checkpoint";
    const ids = idsIn(this.command, this.params);
    // Without ids, these work on the selection. Nothing else may be taken to.
    const selected = !ids.length && ([...LOOKS, ...READS, "fix_design"].includes(this.command) || (this.command === "execute_code" && /\bselection\b/.test(this.params.compiled)));
    this.targets = ids.length ? findLayers(ids) : Promise.resolve(selected ? figma.currentPage.selection.slice() : []);
    const page = figma.currentPage.name;
    quietly(this.targets.then((nodes) => {
      this.found = nodes;
      const layers: Record<string, Known> = {};
      for (const node of nodes.slice(0, 40)) {
        const screen = screenOf(node);
        layers[node.id] = { name: node.name, type: node.type, ...(screen === node ? {} : { screen: screen.name }) };
      }
      this.post({ about: { layers, page } });
    }));
    if (this.edit) setTimeout(() => !this.started && !this.over && quietly(this.showTargets()), QUEUED_MS);
  }

  private post(part: Omit<ActivityMessage, "type" | "id">): void {
    if (pictures !== undefined) figma.ui.postMessage({ type: "activity", id: this.id, ...part });
  }

  /** The screen as it is, with the layers that are going to change. */
  private async showTargets(): Promise<void> {
    if (this.command === "build_design" && !this.params.parentId) return;
    if (!["build_design", ...EXACT, ...WIDE].includes(this.command)) return;
    const nodes = (await this.targets).filter((node) => !node.removed);
    if (!nodes.length) return;
    const frame = screenOf(nodes[0]);
    const picture = await shoot(frame, this.command === "build_design" || this.command === "execute_code" ? [] : boxesIn(frame, nodes));
    if (!picture || this.started) return;
    this.frame = frame;
    this.post({ before: picture });
  }

  /** At the head of the queue, before anything changes. */
  async prepare(readsOnly: boolean): Promise<void> {
    await settling;
    if (readsOnly) this.edit = false;
    if (!this.edit) return;
    const nodes = (await this.targets).filter((node) => !node.removed);
    if (this.started) return;
    if (EXACT.includes(this.command) || WIDE.includes(this.command)) {
      for (const node of WIDE.includes(this.command) ? withChildren(nodes) : nodes) this.before.set(node.id, snapshotOf(node));
    }
    await this.showTargets();
  }

  start(): void {
    this.started = true;
    this.told = this.partial = Date.now();
    this.post({ running: true });
    if (!this.edit) return;
    // From here on, the pictures show the past.
    if (EXACT.includes(this.command) && this.frame && this.frame.type !== "COMPONENT" && this.frame.type !== "COMPONENT_SET") outdated(this.frame.id);
    else if (this.command !== "build_design" || this.params.parentId) outdated();
  }

  /** Before the first change, in the undo step of the edit. */
  begin(): void {
    // A script would take the cursors for part of the design, and a saved version would keep them.
    if (this.command === "execute_code" || this.command === "save_checkpoint") this.hidden = { cursors: takeOff(), newest: newestLayer() };
    else if (this.command !== "preview_design") moveCursor(this.client, this.found.find((node) => !node.removed));
  }

  /** After the last change, in the same step. `result` is what its module returned. */
  end(result: any): void {
    // Setting a Dev Mode status ended the step.
    if (this.command === "preview_design" || this.command === "prepare_handoff") return;
    let at = madeBy(result).pop();
    if (this.hidden) {
      const newest = newestLayer();
      at = (findNodeIn(result?.raw) as SceneNode | undefined) ?? (newest !== this.hidden.newest ? newest : this.found.find((node) => !node.removed));
      putBack(this.hidden.cursors);
    }
    moveCursor(this.client, at);
  }

  /** Called by the builder for every layer, inside its Run: a promise made here may never settle for us. */
  built(count: number, node: SceneNode, root: SceneNode): void {
    const now = Date.now();
    if (now - this.told >= PROGRESS_MS) {
      this.told = now;
      this.post({ done: count });
      moveCursor(this.client, node);
    }
    if (now - this.partial < PARTIAL_MS || !canDraw(root) || screenOf(root) !== root) return;
    this.partial = now;
    let part = node;
    while (part !== root && part.parent && part.parent !== root) part = part.parent as SceneNode;
    const boxes = boxesIn(root, [part]);
    const scale = scaleOf(root, boxes);
    nativeThen.call(exportOf(root, scale), (bytes) => {
      if (!this.over) this.post({ after: { ...shotOf(root, scale, bytes as Uint8Array), boxes } });
    }, () => {});
  }

  /** The edit is in the document. `result` is what its module returned. */
  finish(result: any): void {
    if (!this.edit) return;
    this.over = true;
    settling = quietly(this.report(result));
  }

  private async report(result: any): Promise<void> {
    if (this.command === "define_tokens") return;
    if (WIDE.includes(this.command)) await Promise.race([new Promise<void>((resolve) => { onReport = resolve; }), wait(REPORT_MS)]);
    const layers = this.command === "build_design" ? [] : await this.changes();
    if (layers.length) {
      const shown = layers.slice(0, MAX_SHOWN);
      for (const layer of shown) for (const prop of layer.props) {
        prop.from = await named(prop.from);
        prop.to = await named(prop.to);
      }
      this.post({ changes: shown, total: layers.length });
    }
    let focus = await findLayers(layers.filter((layer) => layer.kind !== "deleted").slice(0, 8).map((layer) => layer.id));
    if (!focus.length) focus = madeBy(result);
    if (!focus.length) focus = (await this.targets).filter((node) => !node.removed);
    const frame = focus.length ? screenOf(focus[0]) : this.frame && !this.frame.removed ? this.frame : undefined;
    if (!frame) return;
    outdated(frame.id);
    const after = await shoot(frame, boxesIn(frame, focus));
    if (!after) return;
    seen.add(this.client);
    const beforeBoxes = this.frame === frame
      ? layers.map((layer) => this.before.get(layer.id)).filter((old) => old && old.at).slice(0, 8)
        .map((old) => boxIn(frame, old!.at, typeof old!.look.radius === "number" ? old!.look.radius : 0)).filter((box): box is Box => !!box)
      : undefined;
    this.post({ after, ...(beforeBoxes?.length ? { beforeBoxes } : {}) });
    this.before.clear();
  }

  /** What the edit changed, the layers people would name first. */
  private async changes(): Promise<LayerChange[]> {
    const out: Array<LayerChange & { minor: boolean }> = [];
    const ids = new Set([...Array.from(this.before.keys()), ...(WIDE.includes(this.command) ? Array.from(this.noticed.keys()) : [])]);
    const asked: Record<string, string[]> = {};
    if (this.command === "update_nodes") for (const { nodeId, props } of this.params.updates) asked[nodeId] = [...(asked[nodeId] ?? []), ...Object.keys(props)];
    const present = new Map((await findLayers(Array.from(ids))).filter((node) => !node.removed).map((node) => [node.id, node]));
    for (const id of Array.from(ids)) {
      const old = this.before.get(id);
      const node = present.get(id);
      const notice = this.noticed.get(id);
      if (!node) {
        if (old || notice?.kind === "deleted") out.push({ id, name: old?.name ?? lastName(id) ?? "", type: old?.type ?? notice!.type, kind: "deleted", props: [], minor: false });
        continue;
      }
      if (notice?.kind === "created" && !old) {
        if (!node.parent || this.noticed.get(node.parent.id)?.kind !== "created") out.push({ id, name: node.name, type: node.type, kind: "created", props: [], minor: false });
        continue;
      }
      const now = lookOf(node);
      const keys = Object.keys(now).filter((key) => (old ? JSON.stringify(old.look[key]) !== JSON.stringify(now[key]) : [...(notice?.props ?? [])].some((prop) => (KEYS[prop] ?? prop) === key)));
      // Its size and place follow from the rest, unless they were asked for.
      const own = keys.filter((key) => !SIZE.includes(key) || asked[id]?.includes(key));
      const props = (own.length ? own : asked[id] ? [] : keys).map((prop) => ({ prop, ...(old ? { from: old.look[prop] } : {}), to: now[prop] }));
      if (props.length) out.push({ id, name: node.name, type: node.type, kind: "changed", props, minor: !own.length });
    }
    // A deleted frame says enough about the layers in it.
    const gone = out.filter((layer) => layer.kind === "deleted");
    const list = gone.length > 1 && this.command !== "edit_layers" ? out.filter((layer) => layer.kind !== "deleted" || layer === gone[0] || layer.type === "FRAME") : out;
    const major = list.filter((layer) => !layer.minor);
    return (major.length ? major : list).map(({ minor: _, ...layer }) => layer);
  }

  /** The command was answered. Checks and screenshots show what they looked at. */
  answered(result: any): void {
    this.over = true;
    if (this.edit) return;
    const look = LOOKS.includes(this.command);
    if (!look && !(READS.includes(this.command) && !seen.has(this.client))) return;
    quietly((async () => {
      const nodes = (await this.targets).filter((node) => !node.removed);
      if (!nodes.length) return;
      const frame = screenOf(nodes[0]);
      const issues = this.command === "check_design" && Array.isArray(result?.issues) ? result.issues.slice(0, 5).map((issue: any) => issue.nodeId) : [];
      const picture = await shoot(frame, boxesIn(frame, issues.length ? await findLayers(issues) : nodes));
      if (!picture) return;
      seen.add(this.client);
      this.post({ after: picture });
    })());
  }

  failed(left: ActivityMessage["left"]): void {
    this.over = true;
    // Undo can have changed any screen.
    if (this.edit && left !== "nothing") outdated();
    this.post({ left });
  }
}

/** The layers in what a module returned. */
const madeBy = (result: any): SceneNode[] => (Array.isArray(result) ? result : [result?.root, result?.node, ...(result?.touched ?? [])])
  .filter((node) => node && typeof node.id === "string" && !node.removed);

/** Follows a command from here on, if the window shows activity. */
export function tell(message: CommandMessage): Story | undefined {
  if (pictures === undefined) return undefined;
  const story = new Story(message);
  stories.set(message.id, story);
  if (stories.size > 64) stories.delete(stories.keys().next().value!);
  return story;
}

export const storyOf = (id: string) => stories.get(id);

/** What an edit waits for at the head of the queue. */
export function beforeEdit(id: string, readsOnly = false): Promise<unknown> | undefined {
  const story = stories.get(id);
  return story && Promise.race([quietly(story.prepare(readsOnly)), wait(WAIT_MS)]);
}

/** Called when Figma reports what an agent changed. */
let onReport = () => {};
let editing: Story | undefined;
export function editRuns(id: string): void {
  editing = stories.get(id);
  editing?.start();
}

onNodeChange((change, byAgent) => {
  if (pictures === undefined) return;
  const { node } = change;
  if (byAgent) {
    onReport();
    const known = editing?.noticed.get(change.id);
    const kind = change.type === "CREATE" ? "created" : change.type === "DELETE" ? "deleted" : known?.kind ?? "changed";
    const props = new Set([...Array.from(known?.props ?? []), ...(change.type === "PROPERTY_CHANGE" ? change.properties : [])]);
    // Made and removed again: nothing happened.
    if (kind === "deleted" && known?.kind === "created") editing?.noticed.delete(change.id);
    else editing?.noticed.set(change.id, { kind, type: node.type, props });
    return;
  }
  outdated(node.removed ? undefined : safe(() => screenOf(node as SceneNode).id));
});
