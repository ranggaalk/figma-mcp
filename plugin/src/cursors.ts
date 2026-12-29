// Each agent's cursor on the canvas: an arrow with its name, at the layer it
// worked on last. The window decides whether they are shown.
//
// Figma has no cursors for plugins, so these are real layers. That is why
// - they change only inside an edit of an agent and its undo step, so that one
//   undo takes back the edit and its cursor together. Only going away is a step
//   of its own;
// - they are locked, and the other modules look past them;
// - a script never meets them: they are taken off while it runs;
// - they are found by the mark on them. Undo, a copied page or a crash can leave
//   one that nobody here remembers.

import { labelOf } from "./clients";
import { safe } from "./util";

const MARK = "mcpBridgeCursor";
const FONT: FontName = { family: "Inter", style: "Semi Bold" };
/** After its last edit, an agent's cursor stays for a while. */
const IDLE_MS = 300000;
/** An agent that lost its connection may be right back. */
const GONE_MS = 10000;
/** The size on screen stays about the same, as long as that does not cover the design after zooming in. */
const LARGEST = 3;
const SMALLEST = 0.5;

const rgb = (hex: number): Paint[] => [{ type: "SOLID", color: { r: (hex >> 16) / 255, g: ((hex >> 8) & 255) / 255, b: (hex & 255) / 255 } }];
const WHITE = 0xffffff;
/** The colors the window gives them in Figma's light theme (src/ui/index.html). */
const colorOf = (label: string) => (/^claude/i.test(label) ? 0xb34a26 : /codex/i.test(label) ? 0x1a1a1a : 0x6b6b6b);

interface Mark {
  client: string;
  label: string;
  scale: number;
}
type Point = { x: number; y: number };

let shown = false;
let fontReady = false;
/** When the cursor of an agent goes away. */
const until = new Map<string, number>();
const pages = new Map<string, PageNode>();
/** Also of cursors that are gone: Figma reports that later. */
const ids = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

const markOf = (node: BaseNode): Mark | undefined =>
  node.type === "GROUP" ? safe(() => JSON.parse(node.getPluginData(MARK)) as Mark) : undefined;

function know(cursor: GroupNode): void {
  ids.add(cursor.id);
  for (const part of cursor.children) ids.add(part.id);
}

function cursorsOn(page: PageNode): GroupNode[] {
  const found = page.children.filter(markOf) as GroupNode[];
  found.forEach(know);
  return found;
}

export const isCursor = (node: { id: string }): boolean => ids.has(node.id);

/** The layers of a page without the cursors. */
export const layersOn = (page: PageNode): SceneNode[] => page.children.filter((node) => !isCursor(node));

/** Whether a change is about a cursor, also one that a colleague's plugin made. */
export function aboutCursor({ type, id, node }: NodeChange): boolean {
  if (ids.has(id)) return true;
  if (type !== "CREATE" || node.removed) return false;
  const cursor = [node, node.parent].find((item) => item && markOf(item as BaseNode)) as GroupNode | undefined;
  if (cursor) know(cursor);
  return !!cursor;
}

function draw(page: PageNode, { client, label, scale }: Mark): GroupNode {
  const color = rgb(colorOf(label));
  const tag = figma.createRectangle();
  const arrow = figma.createVector();
  const text = figma.createText();
  const parts = [tag, arrow, text];
  // Now, because Figma reports them even if they do not last.
  for (const part of parts) ids.add(part.id);
  try {
    arrow.vectorPaths = [{ windingRule: "NONZERO", data: "M 0 0 L 11.2 4.5 L 6.3 6.3 L 4.5 11.2 Z" }];
    Object.assign(arrow, { fills: color, strokes: rgb(WHITE), strokeWeight: 1.6, strokeAlign: "OUTSIDE", strokeJoin: "ROUND" });
    text.fontName = FONT;
    text.fontSize = 11;
    text.characters = label;
    text.fills = rgb(WHITE);
    Object.assign(tag, { x: 11, y: 12, cornerRadius: 6, fills: color, strokes: rgb(WHITE), strokeWeight: 1, strokeAlign: "OUTSIDE" });
    tag.resize(Math.ceil(text.width) + 16, 18);
    text.x = 19;
    text.y = 12 + (18 - text.height) / 2;
    const cursor = figma.group(parts, page);
    cursor.name = `Kursor ${label}`;
    cursor.locked = true;
    cursor.setPluginData(MARK, JSON.stringify({ client, label, scale }));
    if (scale !== 1) cursor.rescale(scale);
    know(cursor);
    return cursor;
  } catch (err) {
    for (const part of parts) if (!part.removed) part.remove();
    throw err;
  }
}

/** Puts the cursor of an agent somewhere, drawing it if it is not there yet or was drawn for another zoom. */
function put(page: PageNode, client: string, at: Point): void {
  const zoom = figma.viewport.zoom || 1;
  // In steps, so that a little zooming does not draw it again.
  const scale = Math.max(SMALLEST, Math.min(LARGEST, Math.pow(2, Math.round(-Math.log2(zoom) * 2) / 2)));
  const label = labelOf(client);
  let own: GroupNode | undefined;
  const others: GroupNode[] = [];
  for (const [id, other] of Array.from(pages)) if (id !== page.id) for (const cursor of other.removed ? [] : cursorsOn(other)) if (markOf(cursor)!.client === client) cursor.remove();
  for (const cursor of cursorsOn(page)) {
    const mark = markOf(cursor)!;
    if (mark.client !== client) others.push(cursor);
    else if (own || mark.label !== label || mark.scale !== scale) cursor.remove();
    else own = cursor;
  }
  // Two agents at the same layer: one below the other.
  let { x, y } = at;
  for (const other of others.sort((a, b) => a.y - b.y)) if (Math.abs(other.x - x) < 80 * scale && Math.abs(other.y - y) < 32 * scale) y = other.y + 34 * scale;
  own ??= draw(page, { client, label, scale });
  if (page.children[page.children.length - 1] !== own) page.appendChild(own);
  own.x = x;
  own.y = y;
  pages.set(page.id, page);
}

const pageOf = (node: BaseNode): PageNode | undefined => {
  let up: BaseNode | null = node;
  while (up && up.type !== "PAGE") up = up.parent;
  return up ?? undefined;
};

/** Near the lower right corner of a layer, as the window draws it. */
function spotOn(node: SceneNode): Point | undefined {
  const box = node.absoluteBoundingBox;
  return box ? { x: box.x + box.width - Math.min(74, box.width * 0.3), y: box.y + box.height - Math.min(10, box.height / 2) } : undefined;
}

/** Only inside an edit of this agent, never across a wait. An edit does not fail for want of a cursor. */
export function moveCursor(client: string | undefined, node: SceneNode | undefined): void {
  if (!shown || !fontReady || !client || !node) return;
  safe(() => {
    const page = !node.removed && pageOf(node);
    const at = page && spotOn(node);
    if (!page || !at) return;
    until.set(client, Date.now() + IDLE_MS);
    put(page, client, at);
    later();
  });
}

type Kept = { page: PageNode; mark: Mark; at: Point; ours: boolean };

/** Takes all cursors off the current page. Returns what `putBack` needs. */
export function takeOff(): Kept[] {
  const page = figma.currentPage;
  return safe(() => cursorsOn(page).map((cursor) => {
    const mark = markOf(cursor)!;
    const kept = { page, mark, at: { x: cursor.x, y: cursor.y }, ours: until.has(mark.client) };
    cursor.remove();
    return kept;
  })) ?? [];
}

export function putBack(kept: Kept[]): void {
  for (const { page, mark, at, ours } of kept) {
    // One of ours may have had to go in the meantime.
    if (!fontReady || page.removed || (ours && !until.has(mark.client))) continue;
    safe(() => Object.assign(draw(page, mark), at));
  }
}

function removeFrom(page: PageNode, test: (mark: Mark) => boolean = () => true): void {
  if (!page.removed) safe(() => cursorsOn(page).filter((cursor) => test(markOf(cursor)!)).forEach((cursor) => cursor.remove()));
}

/** Of agents that are done or gone. */
function tidy(): void {
  const now = Date.now();
  for (const [client, end] of Array.from(until)) {
    if (end > now) continue;
    until.delete(client);
    pages.forEach((page) => removeFrom(page, (mark) => mark.client === client));
  }
  later();
}

function later(): void {
  clearTimeout(timer!);
  if (until.size) timer = setTimeout(tidy, Math.max(0, Math.min(...Array.from(until.values())) - Date.now()));
}

/** From the window: who is connected. */
export function cursorsOf(clients: string[]): void {
  const soon = Date.now() + GONE_MS;
  until.forEach((end, client) => { if (!clients.includes(client) && end > soon) until.set(client, soon); });
  later();
}

/** From the window: whether the user wants to see them. */
export function showCursors(show: boolean): void {
  if (show === shown) return;
  shown = show;
  if (!show) return removeCursors();
  if (!fontReady) figma.loadFontAsync(FONT).then(() => { fontReady = true; }, () => {});
}

export function removeCursors(): void {
  until.clear();
  clearTimeout(timer!);
  pages.forEach((page) => removeFrom(page));
}

/** What an earlier run of the plugin left behind, if Figma was closed under it. */
export const clearLeftovers = (page: PageNode) => removeFrom(page, (mark) => !until.has(mark.client));
