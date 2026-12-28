// The craft rules of check_design: spacing, corners, alignment, icons, type and
// repeated content. They measure what screenshots do not show well, and they stay
// quiet when in doubt: a rule that fires on good designs gets good designs "fixed".

import { weightOfStyle } from "./fonts";
import { asNode, type Layer } from "./reader";
import { blend, colorBehind, contrast, hasEdge, isBounded, SAME_SURFACE, singleSolid } from "./surfaces";
import { colorToHex, round, safe, type Json } from "./util";

/** The rules in this file and in numbers.ts; the skill polish-screen has the order to work on them. */
export const CRAFT_RULES = [
  "padding-eaten", "near-alignment", "nested-radius", "grouping", "sibling-mismatch", "icon-size", "small-text",
  "invisible-surface", "focal-point", "uppercase-labels", "duplicate-heading", "mixed-formats", "unlinked-number",
];

/** Findings listed per craft rule. Few, so that they do not bury the others. */
export const MAX_PER_CRAFT_RULE = 8;

export interface CraftDetails {
  field?: string;
  expected?: number;
  /** Other layers with the same fault, reported in one go. */
  also?: Layer[];
}

export type CraftReport = (severity: "warning" | "info", rule: string, layer: Layer, message: string, suggestion: string, details?: CraftDetails) => void;

// --------------------------------------------------------------- helpers

/** Layers with corners and a face of their own; the corner radius of a vector is about its points. */
const SURFACES: Record<string, boolean> = { FRAME: true, COMPONENT: true, INSTANCE: true, RECTANGLE: true };

interface Axis {
  mode: "HORIZONTAL" | "VERTICAL";
  start: "x" | "y";
  size: "width" | "height";
  sizing: "layoutSizingHorizontal" | "layoutSizingVertical";
  padding: ["paddingLeft", "paddingRight"] | ["paddingTop", "paddingBottom"];
  border: ["strokeLeftWeight", "strokeRightWeight"] | ["strokeTopWeight", "strokeBottomWeight"];
  sides: [string, string];
  longer: string;
}

const X: Axis = {
  mode: "HORIZONTAL", start: "x", size: "width", sizing: "layoutSizingHorizontal",
  padding: ["paddingLeft", "paddingRight"], border: ["strokeLeftWeight", "strokeRightWeight"], sides: ["left", "right"], longer: "wider",
};
const Y: Axis = {
  mode: "VERTICAL", start: "y", size: "height", sizing: "layoutSizingVertical",
  padding: ["paddingTop", "paddingBottom"], border: ["strokeTopWeight", "strokeBottomWeight"], sides: ["top", "bottom"], longer: "taller",
};

const startOf = (layer: Layer, axis: Axis): number => layer.absoluteBoundingBox[axis.start];
const endOf = (layer: Layer, axis: Axis): number => startOf(layer, axis) + layer.absoluteBoundingBox[axis.size];

/** Its box on the canvas is its real size, with top and left where they belong: not rotated or mirrored. */
function isUpright(layer: Layer): boolean {
  const box = layer.absoluteBoundingBox;
  const turn = layer.absoluteTransform;
  if (turn && (turn[0][0] < 0 || turn[1][1] < 0)) return false;
  return !!box && Math.abs(box.width - layer.width) < 1 && Math.abs(box.height - layer.height) < 1;
}

const isStack = (layer: Layer): boolean => layer.layoutMode === "HORIZONTAL" || layer.layoutMode === "VERTICAL";
const wraps = (layer: Layer): boolean => layer.layoutWrap === "WRAP";
const numeric = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const px = (value: number): number => round(value, 1);

/** `"Save", "Cancel" and 3 more` */
function quoted(names: string[], shown = 3): string {
  const list = names.slice(0, shown).map((name) => `"${name.length > 40 ? name.slice(0, 40) + "…" : name}"`).join(", ");
  return names.length > shown ? `${list} and ${names.length - shown} more` : list;
}

/** How often each value occurs, most frequent first; the first one met wins a tie. */
function tally<T>(items: T[], valueOf: (item: T) => string | number): Array<{ value: string | number; items: T[] }> {
  // No prototype: a value may be a word from the design, such as "constructor".
  const groups: Record<string, { value: string | number; items: T[] }> = Object.create(null);
  const order: Array<{ value: string | number; items: T[] }> = [];
  for (const item of items) {
    const value = valueOf(item);
    if (!groups[value]) order.push((groups[value] = { value, items: [] }));
    groups[value].items.push(item);
  }
  return order.map((group, index) => ({ group, index })).sort((a, b) => b.group.items.length - a.group.items.length || a.index - b.index).map(({ group }) => group);
}

function weightOfFont(font: FontName): number {
  return weightOfStyle(font.style) || (/black|heavy/i.test(font.style) ? 900 : /bold/i.test(font.style) ? 700 : /medium/i.test(font.style) ? 500 : 400);
}

/** Size and weight of a text; of its largest part when it mixes several. */
function lettering(text: Layer): { size: number; weight: number } | undefined {
  if (typeof text.fontSize === "number" && text.fontName && typeof text.fontName.style === "string") return { size: text.fontSize, weight: weightOfFont(text.fontName) };
  const parts = safe(() => (text.node as TextNode).getStyledTextSegments(["fontSize", "fontName"])) || [];
  const largest = parts.reduce((best, part) => (!best || part.fontSize > best.fontSize ? part : best), parts[0]);
  return largest && { size: largest.fontSize, weight: weightOfFont(largest.fontName) };
}

/** The size, line height and spacing are the design system's decision. */
const hasTextStyle = (text: Layer): boolean => !!text.textStyleId;

/** Layers in order, from the top; the contents of instances are not in the tree. */
function layersIn(root: Layer, into: Layer[] = []): Layer[] {
  into.push(root);
  for (const child of root.children) layersIn(child, into);
  return into;
}

/** Texts of a screen. Variants repeat each other, so of a component set only the first one counts. */
function textsIn(layer: Layer, into: Layer[] = []): Layer[] {
  if (layer.type === "TEXT") into.push(layer);
  for (const child of layer.type === "COMPONENT_SET" ? layer.children.slice(0, 1) : layer.children) textsIn(child, into);
  return into;
}

/** A section on the canvas can hold several screens; each is judged by itself. */
function screensIn(root: Layer): Layer[] {
  return root.type === "SECTION" ? root.children.reduce((all: Layer[], child) => all.concat(screensIn(child)), []) : [root];
}

// --------------------------------------------------------- nested radius

export interface NestedRadius {
  outer: SceneNode;
  outerRadius: number;
  /** Distance between the two outlines at the corner. */
  inset: number;
  /** The radius that runs parallel to the outer corner: outer radius minus inset. */
  expected: number;
  /** Both corner insets are equal, so `expected` is the one certain answer. */
  even: boolean;
}

/** One radius for all four corners, or undefined (mixed, none, or not a node with corners). */
export function uniformRadius(node: SceneNode): number | undefined {
  const radius = (node as any).cornerRadius;
  return typeof radius === "number" && radius > 0 ? radius : undefined;
}

export function isPill(node: SceneNode, radius: number): boolean {
  return radius >= Math.min(node.width, node.height) / 2 - 0.5;
}

/**
 * The rounded surface around a rounded node, when the node sits close enough to its corner for the
 * two curves to be read together. Undefined when there is nothing to compare.
 */
export function nestedRadius(node: SceneNode, radiusOf = uniformRadius): NestedRadius | undefined {
  // A main component sits wherever it was put; what counts is where its instances are.
  const radius = SURFACES[node.type] && node.type !== "COMPONENT" ? uniformRadius(node) : undefined;
  if (radius === undefined || isPill(node, radius) || !isBounded(node)) return undefined;
  const box = node.absoluteBoundingBox;
  // The box of a tilted layer is not its outline.
  if (!box || Math.abs(box.width - node.width) >= 1 || Math.abs(box.height - node.height) >= 1) return undefined;
  for (let current = node.parent; current && current.type !== "PAGE" && current.type !== "DOCUMENT"; current = current.parent) {
    const outer = current as SceneNode;
    if (!SURFACES[outer.type] || !isBounded(outer)) continue;
    const outerRadius = radiusOf(outer);
    const around = outer.absoluteBoundingBox;
    if (outerRadius === undefined || !around || isPill(outer, outerRadius)) return undefined;
    const dx = Math.min(box.x - around.x, around.x + around.width - box.x - box.width);
    const dy = Math.min(box.y - around.y, around.y + around.height - box.y - box.height);
    // Outside, filling the parent edge to edge, or far enough from the corner to stand on its own.
    if (dx < -0.5 || dy < -0.5 || (dx < 0.5 && dy < 0.5) || dx >= outerRadius || dy >= outerRadius) return undefined;
    const inset = Math.min(dx, dy);
    return { outer, outerRadius, inset, expected: Math.max(0, Math.round(outerRadius - inset)), even: Math.abs(dx - dy) <= 0.5 };
  }
  return undefined;
}

/** A radius this little above the parallel one does not show. */
export const RADIUS_MARGIN = 3;

/** Halfway out of the corner, a smaller radius of the usual scale (16 → 12 inside → 8) reads fine. */
export const isTooRound = (radius: number, { outerRadius, inset, expected }: NestedRadius): boolean =>
  radius > expected + RADIUS_MARGIN && (radius >= outerRadius || inset <= outerRadius / 2);

/** With this much space between the corners, the parallel radius is nearly square and one step smaller looks as good. */
export const isFarIn = ({ inset, outerRadius }: NestedRadius): boolean => inset > outerRadius / 2;

/**
 * Layers of the same kind next to this one, when they are not all at such a corner: the first and the
 * last row of a list. A radius for these alone would make the list uneven.
 */
export function matesElsewhere(node: SceneNode, { expected }: NestedRadius, nestedIn = (other: SceneNode) => nestedRadius(other)): SceneNode[] {
  const parent = node.parent;
  const radius = uniformRadius(node);
  if (!parent || !("children" in parent)) return [];
  const mates = (parent.children as SceneNode[]).filter(
    (other) =>
      other.id !== node.id &&
      other.visible !== false &&
      SURFACES[other.type] &&
      (Math.abs(other.width - node.width) < 1 || Math.abs(other.height - node.height) < 1) &&
      uniformRadius(other) === radius,
  );
  const same = (nested: NestedRadius | undefined) => !!nested && nested.expected === expected;
  return mates.every((other) => same(nestedIn(other))) ? [] : mates;
}

function checkRadius(layer: Layer, report: CraftReport, told: Record<string, boolean>): void {
  const nested = isUpright(layer) && !told[layer.id] ? nestedRadius(asNode(layer)) : undefined;
  if (!nested) return;
  const { outer, outerRadius, inset, expected } = nested;
  const radius = layer.cornerRadius as number;
  if (!isTooRound(radius, nested)) return;
  const ids = matesElsewhere(asNode(layer), nested).map(({ id }) => id);
  const mates = layer.parent && ids.length ? layer.parent.children.filter(({ id }) => ids.indexOf(id) !== -1) : [];
  for (const mate of mates) told[mate.id] = true;
  const where = mates.length ? `on all ${mates.length + 1} layers of this kind, so that they stay alike` : "here";
  report(
    "info",
    "nested-radius",
    layer,
    `Radius ${px(radius)} sits ${px(inset)} px inside "${outer.name}", which has radius ${px(outerRadius)}, so the two corners do not run parallel.`,
    isFarIn(nested)
      ? `Use a clearly smaller radius ${where}, about ${Math.round(outerRadius / 2)} or less.`
      : `Use radius ${expected} ${where} (outer radius minus the distance), or ${px(radius + inset)} on "${outer.name}".`,
    { field: "cornerRadius", expected, also: mates },
  );
}

// --------------------------------------------------------- padding eaten

/** Less than this cannot be seen. */
const MIN_EATEN = 2;
const TOLERANCE = 1;

const scrolls = (layer: Layer, axis?: Axis): boolean =>
  !!layer.overflowDirection && layer.overflowDirection !== "NONE" && (!axis || layer.overflowDirection === "BOTH" || layer.overflowDirection === axis.mode);

function borderOf(frame: Layer, axis: Axis, side: 0 | 1): number {
  if (!Array.isArray(frame.strokes) || !frame.strokes.some((paint: Paint) => paint.visible !== false)) return 0;
  return numeric(frame.strokeWeight) ?? numeric(frame[axis.border[side]]) ?? 0;
}

interface Eaten {
  child?: Layer;
  side: 0 | 1;
  over: number;
  left: number;
}

/** Content that has grown into the padding on one side of a frame, and is still inside the frame. */
function eatenPadding(frame: Layer, axis: Axis): Eaten | undefined {
  if (frame[axis.sizing] === "HUG" || scrolls(frame, axis)) return undefined;
  // The rule default-size has asked for another size already.
  if (frame[axis.sizing] === "FIXED" && Math.abs(frame[axis.size] - 100) < 0.01) return undefined;
  const padding = [numeric(frame[axis.padding[0]]) || 0, numeric(frame[axis.padding[1]]) || 0];
  if (padding[0] <= 0 && padding[1] <= 0) return undefined;
  const kids = frame.flow.filter((child) => child.absoluteBoundingBox);
  if (!kids.length) return undefined;
  const [from, to] = [startOf(frame, axis), endOf(frame, axis)];
  const room = to - from - padding[0] - padding[1];
  // Children in a line share the room; across the line each has all of it.
  const together = frame.layoutMode === axis.mode || frame.layoutMode === "GRID" || wraps(frame);
  const last = kids.reduce((a, b) => (endOf(b, axis) > endOf(a, axis) ? b : a));
  const spans = together
    ? [{ child: undefined, start: Math.min(...kids.map((child) => startOf(child, axis))), end: endOf(last, axis) }]
    : kids.map((child) => ({ child, start: startOf(child, axis), end: endOf(child, axis) }));
  let worst: Eaten | undefined;
  for (const { child, start, end } of spans) {
    const free = [start - from, to - end];
    // Past the edge of the frame: overflow, clipped or outside-parent tells about it.
    if (free[0] < -TOLERANCE || free[1] < -TOLERANCE) continue;
    const over = end - start - room;
    if (over < MIN_EATEN || (worst && worst.over >= over)) continue;
    // On both sides, the content is centered and keeps its balance (a 24 px line in a 40 px button with 12 px padding).
    const eaten = [free[0] < padding[0] - TOLERANCE, free[1] < padding[1] - TOLERANCE];
    if (eaten[0] === eaten[1]) continue;
    const side = eaten[0] ? 0 : 1;
    // Exactly up to the edge: a picture, a divider or a strip of cards that bleeds on purpose.
    if (free[side] < TOLERANCE && (!together || bleeds(side ? last : kids[0], frame, axis))) continue;
    worst = { child, side, over, left: Math.max(0, free[side] - (frame.strokesIncludedInLayout === true ? borderOf(frame, axis, side) : 0)) };
  }
  return worst;
}

/** Also runs from edge to edge the other way, or scrolls. */
function bleeds(child: Layer, frame: Layer, axis: Axis): boolean {
  const other = axis === X ? Y : X;
  return scrolls(child) || (startOf(child, other) - startOf(frame, other) < TOLERANCE && endOf(frame, other) - endOf(child, other) < TOLERANCE);
}

function narrower(child: Layer, frame: Layer, room: number, over: number): string {
  if (child.layoutSizingHorizontal === "FILL") return `It fills "${frame.name}" but has a minimum width: lower that, or make "${frame.name}" ${px(over)} px wider.`;
  const inside = isStack(child) && child.layoutSizingHorizontal === "HUG" ? ", and let what is in it wrap or shrink" : "";
  return `Set its width to "fill", or to ${px(room)} px at most${inside}.`;
}

function checkPadding(layers: Layer[], report: CraftReport): void {
  const found: Record<string, { layer: Layer; message: string; suggestion: string; details: CraftDetails & { also: Layer[] } }> = {};
  for (const frame of layers) {
    // Variants are laid out by hand in their set, which is no part of the design.
    if ((!isStack(frame) && frame.layoutMode !== "GRID") || frame.type === "COMPONENT_SET" || frame.type === "INSTANCE" || !isUpright(frame)) continue;
    for (const axis of [X, Y]) {
      const eaten = eatenPadding(frame, axis);
      if (!eaten) continue;
      const { child, side, over } = eaten;
      const padding = frame[axis.padding[side]] as number;
      const room = frame[axis.size] - frame[axis.padding[0]] - frame[axis.padding[1]];
      const needed = Math.ceil(frame[axis.size] + over);
      const result = `the ${axis.sides[side]} padding is ${px(eaten.left)} px instead of ${px(padding)}`;
      const layer = child || frame;
      // The rows of a table or the cards of a list share one fault: one finding.
      const key = [axis.start, child ? "child" : "all", px(frame[axis.size]), px(room), px(over), side, px(padding), px(eaten.left), frame[axis.sizing]].join("|");
      if (found[key]) {
        found[key].details.also.push(layer);
        continue;
      }
      const grow = frame[axis.sizing] === "FILL" ? `Give "${frame.name}" ${px(over)} px more ${axis.size} (it fills its parent), or take something out.` : `Set its ${axis.size} to "hug", or to ${needed} px.`;
      const details = { field: axis.size, expected: child ? (axis === X ? px(room) : undefined) : frame[axis.sizing] === "FILL" ? undefined : needed, also: [] };
      if (!child) {
        found[key] = { layer, details, message: `Its content is ${px(over)} px ${axis.longer} than the room inside the padding, so ${result}.`, suggestion: grow };
      } else {
        found[key] = {
          layer,
          details,
          message: `Is ${px(over)} px ${axis.longer} than the room inside "${frame.name}", so ${result}.`,
          suggestion: axis === X ? narrower(child, frame, room, over) : `Let "${frame.name}" hug its height (${needed} px), or ${frame.counterAxisAlignItems === "MIN" ? 'center its content across (crossAlign: "center")' : "make this smaller"}.`,
        };
      }
    }
  }
  for (const key of Object.keys(found)) {
    const { layer, message, suggestion, details } = found[key];
    const more = details.also.length;
    report("warning", "padding-eaten", layer, more ? `${message} The same in ${more} more place${more > 1 ? "s" : ""}.` : message, suggestion, details);
  }
}

// ------------------------------------------- rows: an icon, then a text

/** A row that starts with something small (an icon, a picture, a checkbox) and goes on with text. */
interface Row {
  row: Layer;
  lead: Layer;
  size: number;
  weight: number;
  /** Where the letters begin. */
  x: number;
}

const MAX_LEAD = 48;

function readRow(row: Layer): Row | undefined {
  if (row.layoutMode !== "HORIZONTAL" || wraps(row) || row.type === "COMPONENT_SET" || !isUpright(row)) return undefined;
  // Centered rows start wherever their text length puts them.
  if (row.primaryAxisAlignItems && row.primaryAxisAlignItems !== "MIN" && !(row.primaryAxisAlignItems === "SPACE_BETWEEN" && row.flow.length > 2)) return undefined;
  const [lead, second] = row.flow;
  if (!lead || !second || lead.type === "TEXT" || lead.width > MAX_LEAD || lead.height > MAX_LEAD) return undefined;
  // A name with a line under it counts by its first line.
  const text = second.type === "TEXT" ? second : second.layoutMode === "VERTICAL" && !second.bounded ? second.flow[0] : undefined;
  if (!text || text.type !== "TEXT" || !isUpright(text) || !lead.absoluteBoundingBox) return undefined;
  // A tag is as wide as its word.
  if (lead.layoutSizingHorizontal === "HUG" && textsIn(lead).length) return undefined;
  if (text.textAutoResize !== "WIDTH_AND_HEIGHT" && (text.textAlignHorizontal === "CENTER" || text.textAlignHorizontal === "RIGHT")) return undefined;
  const size = numeric(text.fontSize);
  const letters = size === undefined ? undefined : lettering(text);
  return letters && { row, lead, size: letters.size, weight: letters.weight, x: text.absoluteBoundingBox.x };
}

/**
 * The column a row stands in: up through stacks, and through rows it is the first part of, to the surface around it.
 * Undefined when something on the way centers it, so that its left edge depends on its length.
 */
function columnOf(row: Layer, root: Layer): Layer | undefined {
  let current = row;
  while (current !== root && (current === row || !current.bounded)) {
    const parent: Layer | null = current.parent;
    if (!parent || !isStack(parent) || wraps(parent) || parent.type === "COMPONENT_SET" || current.layoutPositioning === "ABSOLUTE") break;
    const vertical = parent.layoutMode === "VERTICAL";
    if (!vertical && parent.flow[0] !== current) break;
    const align = vertical ? parent.counterAxisAlignItems : parent.primaryAxisAlignItems;
    if ((align === "CENTER" || align === "MAX") && current.layoutSizingHorizontal !== "FILL") return undefined;
    current = parent;
  }
  return current;
}

/** Rows a reader takes for the same kind: in one list, or as tall as each other; and not a heading among entries. */
function areAlike(a: Row, b: Row): boolean {
  const [low, high] = [a.row.height, b.row.height].sort((x, y) => x - y);
  // An icon and a checkbox differ in width by nature, and so do the avatars of one list and the logos of another.
  if (!a.lead.shapes !== !b.lead.shapes) return false;
  const together = a.row.parent === b.row.parent;
  if (!a.lead.shapes && !together && a.lead.width !== b.lead.width) return false;
  return Math.abs(a.weight - b.weight) < 200 && (together || high <= low * 1.25);
}

interface Kind {
  /** Where these texts start. */
  value: string | number;
  items: Row[];
}

/** Splits the rows that start at one x into those that are alike: a heading there says nothing about the entries. */
function byKind(kinds: Kind[], { value, items }: Kind): Kind[] {
  for (let left = items; left.length; ) {
    const [first] = left;
    kinds.push({ value, items: left.filter((row) => areAlike(row, first)) });
    left = left.filter((row) => !areAlike(row, first));
  }
  return kinds;
}

/** What the rows off the line do differently: "Its icon is 23 px wide and its gap 8 px; in the other rows 18 and 9 px." */
function rowDifference(off: Row, on: Row): string {
  const parts = ({ row, lead, x }: Row) => {
    const from = lead.absoluteBoundingBox;
    return [from.x - row.absoluteBoundingBox.x, from.width, x - from.x - from.width].map(px);
  };
  const [mine, theirs] = [parts(off), parts(on)];
  const labels = ["it starts", "the icon is", "the gap is"];
  const differing = [0, 1, 2].filter((i) => Math.abs(mine[i] - theirs[i]) >= 0.5);
  if (!differing.length) return "";
  return ` There ${differing.map((i) => `${labels[i]} ${mine[i]} px${i === 0 ? " in" : i === 1 ? " wide" : ""}`).join(" and ")}, in the others ${differing.map((i) => theirs[i]).join(" and ")} px.`;
}

/** Returns the rows it reported. */
function checkAlignment(rows: Row[], root: Layer, report: CraftReport): Row[] {
  const reported: Row[] = [];
  const columns: Record<string, Row[]> = {};
  for (const row of rows) {
    const column = columnOf(row.row, root);
    if (column && column !== row.row) (columns[`${column.id}|${row.size}`] = columns[`${column.id}|${row.size}`] || []).push(row);
  }
  for (const key of Object.keys(columns)) {
    const lines = tally(columns[key], (row) => Math.round(row.x * 2) / 2);
    const off: Record<string, boolean> = {};
    for (const { value, items } of lines.reduce(byKind, [])) {
      const line = lines
        .filter((other) => !off[other.value])
        .map((other) => ({ x: other.value as number, items: other.items.filter((row) => areAlike(row, items[0])) }))
        .filter((other) => Math.abs(other.x - (value as number)) >= 1 && Math.abs(other.x - (value as number)) <= 4 && other.items.length > Math.max(1, items.length))[0];
      if (!line) continue;
      off[value] = true;
      reported.push(...items);
      const offset = (value as number) - line.x;
      const names = items.map(({ row }) => row.name);
      const [first] = items;
      const lead = first.lead.absoluteBoundingBox;
      const inset = (row: Row) => row.lead.absoluteBoundingBox.x - row.row.absoluteBoundingBox.x;
      const gap = px(first.x - lead.x - lead.width - offset);
      let advice = `put the icons in boxes of one width${gap >= 2 ? `, or make the gap here ${gap} px` : ""}`;
      if (Math.abs(inset(first) - inset(line.items[0]) - offset) < 0.5) advice = `give the row the same left padding as the others (${px(Math.abs(offset))} px ${offset > 0 ? "less" : "more"})`;
      else if (first.row.primaryAxisAlignItems === "SPACE_BETWEEN") advice = "let the text fill the room between, with one gap in every row";
      report(
        "warning",
        "near-alignment",
        first.row,
        `The text of ${names.length > 1 ? `${names.length} rows (${quoted(names, 4)})` : quoted(names)} starts ${px(Math.abs(offset))} px ${offset > 0 ? "right" : "left"} of the line that ${line.items.length} similar rows share, such as ${quoted([line.items[0].row.name])}.${rowDifference(first, line.items[0])}`,
        `Start all these texts on one line: ${advice}.`,
        { also: items.slice(1).map(({ row }) => row) },
      );
    }
  }
  return reported;
}

/** A drawing in a box of its own, so that the box is its size. Tight vector outlines differ by nature. */
function isBoxedIcon(layer: Layer): boolean {
  return (layer.type === "FRAME" || layer.type === "INSTANCE" || layer.type === "COMPONENT") && !!layer.shapes && !layer.bounded;
}

function checkIconSizes(rows: Row[], report: CraftReport): void {
  const lists: Record<string, Row[]> = {};
  for (const row of rows) {
    const list = row.row.parent;
    if (!list || list.layoutMode !== "VERTICAL" || list.type === "COMPONENT_SET" || !isBoxedIcon(row.lead)) continue;
    // Entries further in are another level, which may have smaller icons.
    const key = [list.id, row.size, Math.round(row.lead.absoluteBoundingBox.x / 8)].join("|");
    (lists[key] = lists[key] || []).push(row);
  }
  for (const key of Object.keys(lists)) {
    const sizeOf = ({ lead }: Row) => px(Math.max(lead.width, lead.height));
    const [usual, next] = tally(lists[key], sizeOf);
    if (!next || usual.items.length < 2 || next.items.length === usual.items.length) continue;
    const others = lists[key].filter((row) => Math.abs(sizeOf(row) - (usual.value as number)) >= 2 && areAlike(row, usual.items[0]));
    if (!others.length) continue;
    report(
      "info",
      "icon-size",
      others[0].lead,
      `The icon of ${quoted(others.map(({ row }) => row.name))} is ${sizeOf(others[0])} px; ${usual.items.length} other rows in this list have ${usual.value} px icons.`,
      `Use ${usual.value} px for every icon in the list.`,
      { expected: usual.value as number, also: others.slice(1).map(({ lead }) => lead) },
    );
  }
}

// -------------------------------------------------------------- grouping

/** What a child looks like from afar, to tell a heading or picture from the entries after it. */
function lookOf(layer: Layer): string {
  if (layer.type !== "TEXT") return [layer.type, layer.layoutMode, Math.round(layer.height)].join("|");
  const letters = lettering(layer);
  return `TEXT|${letters ? `${letters.size}|${letters.weight}` : ""}`;
}

/** Two children or more, the first unlike the second: a label and its field, a title and its text. Rows of equals need no gap around them. */
function isGroup(layer: Layer, axis: Axis): boolean {
  return layer.layoutMode === axis.mode && !wraps(layer) && layer.flow.length > 1 && !layer.bounded && layer.flow.every((child) => child.absoluteBoundingBox) && lookOf(layer.flow[0]) !== lookOf(layer.flow[1]);
}

const gapBetween = (a: Layer, b: Layer, axis: Axis): number => startOf(b, axis) - endOf(a, axis);

function checkGrouping(parent: Layer, report: CraftReport): void {
  if (!isStack(parent) || wraps(parent) || parent.type === "COMPONENT_SET" || parent.flow.length < 2) return;
  const axis = parent.layoutMode === "VERTICAL" ? Y : X;
  const inside = (group: Layer) => Math.min(...group.flow.slice(1).map((child, i) => gapBetween(group.flow[i], child, axis)));
  const close: Array<{ names: string[]; outer: number; inner: number }> = [];
  for (let i = 1; i < parent.flow.length; i++) {
    const [a, b] = [parent.flow[i - 1], parent.flow[i]];
    if (!isGroup(a, axis) || !isGroup(b, axis) || lookOf(a.flow[0]) !== lookOf(b.flow[0])) continue;
    const inner = Math.min(inside(a), inside(b));
    const outer = gapBetween(a.flow[a.flow.length - 1], b.flow[0], axis);
    if (inner >= 2 && outer >= 0 && outer <= inner + 0.5) close.push({ names: [a.name, b.name], outer, inner });
  }
  if (!close.length) return;
  const [{ names, outer, inner }] = close;
  report(
    "info",
    "grouping",
    parent,
    `${quoted(names)} are ${px(outer)} px apart and the items inside them ${px(inner)} px, so nothing shows where one group ends${close.length > 1 ? ` (the same between ${close.length - 1} more)` : ""}.`,
    `Make the gap between the groups clearly larger than the gap inside them, about twice as large.`,
    { field: "itemSpacing" },
  );
}

// ------------------------------------------------------ sibling mismatch

const MIN_CARD = { width: 120, height: 60 };

const isCard = (layer: Layer): boolean =>
  (isStack(layer) || (layer.type === "INSTANCE" && layer.layoutMode !== "NONE")) && layer.width >= MIN_CARD.width && layer.height >= MIN_CARD.height && layer.bounded;

/** Cards that look alike and are equally wide. One in another color stands out on purpose. */
function cardKind(card: Layer): string {
  const fill = singleSolid(card.fills);
  return [card.layoutMode, Math.round(card.width), fill ? colorToHex(fill.color) + (fill.opacity ?? 1) : "", hasEdge(asNode(card))].join("|");
}

const contentsOf = (card: Layer): string => card.flow.map((child) => (child.type === "TEXT" ? "T" : child.layoutMode || child.type)).join(" ").replace(/(\S+)( \1)+/g, "$1");

const PADDINGS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;
type CardNumber = (typeof PADDINGS)[number] | "itemSpacing" | "cornerRadius";
const CARD_NUMBERS: Record<CardNumber, string> = {
  paddingTop: "top padding", paddingRight: "right padding", paddingBottom: "bottom padding", paddingLeft: "left padding", itemSpacing: "gap", cornerRadius: "radius",
};
/** Where the border of a side is, to count it in. */
const PADDING_SIDES: Partial<Record<CardNumber, [Axis, 0 | 1]>> = { paddingTop: [Y, 0], paddingRight: [X, 1], paddingBottom: [Y, 1], paddingLeft: [X, 0] };

function isBoundTo(layer: Layer, field: CardNumber): boolean {
  return !!(layer.boundVariables && layer.boundVariables[field === "cornerRadius" ? "topLeftRadius" : field]);
}

/** A thicker border with that much less padding is meant to come to the same, also where Figma does not count the border. */
function withBorder(card: Layer, field: CardNumber): number {
  const side = PADDING_SIDES[field];
  return card[field] + (side ? borderOf(card, side[0], side[1]) : 0);
}

/** What this card has otherwise than most of the cards like it, by a little. */
function oddNumbers(card: Layer, cards: Layer[], contents: Record<string, string>): Array<{ label: string; text: string; model: Layer }> {
  const out: Array<{ label: string; text: string; model: Layer }> = [];
  for (const field of Object.keys(CARD_NUMBERS) as CardNumber[]) {
    // What the gap should be depends on what is in the card.
    const comparable = cards.filter((other) => typeof other[field] === "number" && (field !== "itemSpacing" || (other.flow.length > 1 && other.primaryAxisAlignItems !== "SPACE_BETWEEN" && contents[other.id] === contents[card.id])));
    if (comparable.length < 2 || comparable.indexOf(card) === -1) continue;
    const [usual] = tally(comparable, (other) => px(other[field]));
    // Three cards with three values are a scale (small, medium, large), not one that is off.
    if (comparable.length > 2 && usual.items.length < 2) continue;
    const model = usual.items[0];
    const off = Math.abs(card[field] - model[field]);
    if (off < 1 || off > 6 || Math.abs(withBorder(card, field) - withBorder(model, field)) < 1) continue;
    // Two instances, or two tokens: someone decided this elsewhere.
    if ((card.type === "INSTANCE" && model.type === "INSTANCE") || (isBoundTo(card, field) && isBoundTo(model, field))) continue;
    out.push({ label: CARD_NUMBERS[field], text: `${px(card[field])} instead of ${px(model[field])}`, model });
  }
  return out;
}

function checkSiblings(parent: Layer, report: CraftReport): void {
  // Variants differ in size on purpose.
  if (parent.type === "COMPONENT_SET" || parent.flow.length < 2) return;
  for (const { items: cards } of tally(parent.flow.filter(isCard), cardKind)) {
    if (cards.length < 2) continue;
    const contents: Record<string, string> = {};
    for (const card of cards) contents[card.id] = contentsOf(card);
    for (const card of cards) {
      const odd = oddNumbers(card, cards, contents);
      if (!odd.length) continue;
      const sides = odd.filter(({ label }) => / padding$/.test(label));
      const same = sides.length === 4 && sides.every(({ text }) => text === sides[0].text);
      const list = same ? [`padding ${sides[0].text}`, ...odd.slice(4).map(({ label, text }) => `${label} ${text}`)] : odd.map(({ label, text }) => `${label} ${text}`);
      const models = tally(odd, ({ model }) => model.name).map(({ value }) => value as string);
      report("info", "sibling-mismatch", card, `Has ${list.join(", ")}, as in ${quoted(models)} next to it.`, "Give cards of one kind the same padding, gap and radius, or make the difference large enough to look intended.");
    }
  }
}

// ----------------------------------------------------- invisible surface

/** Something drawn earlier lies under this layer, so what is behind it is not the fill of its parent. */
function coversSibling(layer: Layer): boolean {
  for (let current: Layer | null = layer; current && current.parent && current.parent.type !== "PAGE"; current = current.parent) {
    const parent: Layer = current.parent;
    const box = layer.absoluteBoundingBox;
    if (!isStack(parent) || current.layoutPositioning === "ABSOLUTE") {
      for (const child of parent.children) {
        if (child.id === current.id) break;
        const other = child.absoluteBoundingBox;
        if (other && box && other.x < box.x + box.width && box.x < other.x + other.width && other.y < box.y + box.height && box.y < other.y + other.height) return true;
      }
    }
    if (singleSolid(parent.fills)) return false;
  }
  return false;
}

function checkSurfaces(layers: Layer[], root: Layer, report: CraftReport): void {
  const pairs: Record<string, { layers: Layer[]; fill: string; behind: string; ratio: number }> = {};
  for (const layer of layers) {
    const fill = layer !== root && SURFACES[layer.type] ? singleSolid(layer.fills) : undefined;
    if (!fill || fill.opacity === 0 || hasEdge(asNode(layer))) continue;
    const color = colorBehind(asNode(layer));
    if (!color) continue;
    const shown = blend(fill.color, fill.opacity ?? 1, color);
    const ratio = contrast(shown, color);
    // The very same color claims no surface; it only keeps the frame opaque.
    if (ratio >= SAME_SURFACE || colorToHex(shown) === colorToHex(color)) continue;
    // A wrapper that fills its parent, or most of the screen, is a background and not a surface on one.
    const parent = layer.parent as Layer;
    if ((layer.width >= parent.width - 2 && layer.height >= parent.height - 2) || layer.width * layer.height > (root.width * root.height) / 2 || coversSibling(layer)) continue;
    const key = colorToHex(shown) + colorToHex(color);
    (pairs[key] = pairs[key] || { layers: [], fill: colorToHex(shown), behind: colorToHex(color), ratio }).layers.push(layer);
  }
  for (const key of Object.keys(pairs)) {
    const { layers: [first, ...also], fill, behind, ratio } = pairs[key];
    report(
      "info",
      "invisible-surface",
      first,
      `Its fill ${fill} is all but the same as ${behind} behind it (${ratio.toFixed(2)}:1), and it has no border or shadow, so it cannot be seen${also.length ? `. The same for ${also.length} more` : ""}.`,
      "Use a fill that differs more, add a border, or remove the fill.",
      { also },
    );
  }
}

// ------------------------------------------------------------------ type

const SMALL = 12;
/** Smaller than this is a miniature of a screen, not text to read. */
const MINIATURE = 8;

/** The word under an icon in a tab bar, 10 or 11 px on every phone. */
function isIconCaption(text: Layer): boolean {
  const { flow, layoutMode } = text.parent as Layer;
  return layoutMode === "VERTICAL" && flow.length === 2 && flow[1] === text && !!flow[0].shapes;
}

/** Enough letters in a row to be words; a count in a badge is read as a shape. */
const LETTERS = /[^\d\s.,:%+–−-]{3}/;

function checkSmallText(texts: Layer[], report: CraftReport): void {
  const small: Array<{ text: Layer; size: number }> = [];
  for (const text of texts) {
    if (typeof text.fontSize === "number" && text.fontSize >= SMALL) continue;
    const letters = lettering(text);
    if (!letters || letters.size >= SMALL || letters.size < MINIATURE || hasTextStyle(text) || !LETTERS.test(text.characters || "") || isIconCaption(text)) continue;
    small.push({ text, size: letters.size });
  }
  if (!small.length) return;
  const sizes = tally(small, ({ size }) => px(size)).map(({ value }) => value as number).sort((a, b) => a - b);
  const one = small.length === 1;
  report(
    "info",
    "small-text",
    small[0].text,
    `${one ? "1 text is" : `${small.length} texts are`} smaller than ${SMALL} px (${sizes.join(", ")} px): ${quoted(small.map(({ text }) => text.characters))}.`,
    `Use ${SMALL} px or more for anything people have to read.`,
    { field: "fontSize", also: small.slice(1).map(({ text }) => text) },
  );
}

/** Letters or digits, not an emoji or a symbol used as a picture. */
const WORDS = /[0-9A-Za-z\u00AA-\u1FFF\u3040-\uD7FF\uF900-\uFDFF]/;

/** On top of the canvas and at least as large as a small phone. */
function isScreen(layer: Layer): boolean {
  return layer.width >= 320 && layer.height >= 480 && !!layer.parent && (layer.parent.type === "PAGE" || layer.parent.type === "SECTION");
}

/** Lines of one text block, layers with one name, or the same part of repeated blocks (the rows of a type scale). */
function haveOneRole(a: Layer, b: Layer): boolean {
  const [inA, inB] = [a.parent as Layer, b.parent as Layer];
  if (inA === inB || a.name.toLowerCase() === b.name.toLowerCase()) return true;
  if (!inA.parent || inA.parent !== inB.parent || inA.flow.indexOf(a) !== inB.flow.indexOf(b)) return false;
  const repeated = inA.parent.flow.filter((block) => contentsOf(block) === contentsOf(inA));
  return repeated.length > 2 && repeated.indexOf(inB) !== -1;
}

/** Further apart than this, two texts are not on screen at once. */
const SEEN_TOGETHER = 800;

function checkFocalPoint(screen: Layer, texts: Layer[], report: CraftReport): void {
  if (!isScreen(screen)) return;
  const sized: Array<{ text: Layer; size: number; weight: number }> = [];
  for (const text of texts) {
    const letters = lettering(text);
    if (!letters || letters.size < 20 || !text.absoluteBoundingBox || !WORDS.test(text.characters || "") || /logo|brand|wordmark/i.test(`${text.name} ${(text.parent as Layer).name}`)) continue;
    sized.push({ text, size: letters.size, weight: letters.weight });
  }
  sized.sort((a, b) => b.size - a.size);
  const [first, second] = sized;
  if (!first || !second || first.size === second.size || first.size / second.size >= 1.2) return;
  // Several texts of one size are a role (section titles, figures); two single ones compete.
  if (sized.some(({ text, size }) => text !== second.text && size === second.size)) return;
  const [a, b] = [first.text, second.text];
  if (Math.abs(first.weight - second.weight) > 100 || haveOneRole(a, b)) return;
  if (Math.abs(a.absoluteBoundingBox.y - b.absoluteBoundingBox.y) > SEEN_TOGETHER) return;
  const [colorA, colorB] = [singleSolid(a.fills), singleSolid(b.fills)];
  if (colorA && colorB && contrast(colorA.color, colorB.color) > 1.8) return;
  // What leads may be inside an instance, whose texts are not in the tree.
  const known: Record<string, boolean> = {};
  for (const text of texts) known[text.id] = true;
  const every = safe(() => (screen.node as FrameNode).findAllWithCriteria({ types: ["TEXT"] })) || [];
  if (every.some((text) => !known[text.id] && isShown(text) && (typeof text.fontSize !== "number" || text.fontSize >= second.size))) return;
  report(
    "info",
    "focal-point",
    a,
    `The two largest texts are nearly the same size: ${quoted([a.characters])} ${px(first.size)} px and ${quoted([b.characters])} ${px(second.size)} px (${round(first.size / second.size)}×), both about as bold. Neither leads.`,
    "Decide which one people should see first, and make it clearly larger or bolder, or the other one smaller.",
    { also: [b] },
  );
}

function isShown(node: BaseNode | null): boolean {
  for (let up = node; up && up.type !== "PAGE"; up = up.parent) if ((up as SceneNode).visible === false) return false;
  return true;
}

function isSpacedCaps(text: Layer): boolean {
  const characters: string = text.characters || "";
  const size = numeric(text.fontSize);
  const spacing = text.letterSpacing;
  if (size === undefined || size > 14 || !spacing || typeof spacing.value !== "number" || hasTextStyle(text)) return false;
  if ((spacing.unit === "PERCENT" ? spacing.value / 100 : spacing.value / size) < 0.03) return false;
  const letters = characters.replace(/[^A-Za-z\u00AA-\u1FFF]/g, "");
  // Three letters are more likely a code: USD, PDF, NEW.
  if (letters.length < 4) return false;
  return text.textCase === "UPPER" || (characters === characters.toUpperCase() && characters !== characters.toLowerCase());
}

/** Labels side by side in one row, such as the head of a table, are one line of labels. */
function lineOfLabels(text: Layer): string {
  let current = text;
  while (current.parent && current.parent.type !== "PAGE" && current.parent.flow.length === 1) current = current.parent;
  const { parent } = current;
  return parent && (parent.layoutMode === "HORIZONTAL" || parent.layoutMode === "GRID") ? parent.id : text.id;
}

function checkUppercase(texts: Layer[], report: CraftReport): void {
  const labels = texts.filter(isSpacedCaps);
  if (tally(labels, lineOfLabels).length < 3) return;
  const shown = labels.map(({ characters }) => (characters as string).toUpperCase());
  const example = shown[0].charAt(0) + shown[0].slice(1).toLowerCase();
  report(
    "info",
    "uppercase-labels",
    labels[0],
    `${labels.length} small labels are in spaced-out capitals: ${quoted(shown)}. That is a common default of generated designs, and capitals are harder to read; it can also be on purpose.`,
    `Unless the brand asks for it, write them normally ("${example}") without letter spacing, and let size, weight or color set them apart.`,
    { also: labels.slice(1) },
  );
}

// --------------------------------------------------------------- content

const HEADING_NAME = /\b(title|label|heading|headline|header)\b/i;
/** "sectionLabel" and "section_label" as words. */
const asWords = (name: string): string => name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");

/** The heading a section opens with: a text, alone or in a row with a small icon before or something after it. */
function headingOf(section: Layer): Layer | undefined {
  if (section.layoutMode !== "VERTICAL" || section.flow.length < 2) return undefined;
  const [first, ...rest] = section.flow;
  let text: Layer | undefined = first;
  if (isStack(first) && !first.bounded) text = first.layoutMode === "HORIZONTAL" && first.flow[0] && first.flow[0].shapes ? first.flow[1] : first.flow[0];
  if (!text || text.type !== "TEXT" || !text.characters || !isSectionContent(rest)) return undefined;
  if (HEADING_NAME.test(asWords(first.name)) || (text.name !== text.characters && HEADING_NAME.test(asWords(text.name)))) return text;
  const next = rest.reduce((all: Layer[], layer) => textsIn(layer, all), [])[0];
  const [mine, following] = [lettering(text), next && lettering(next)];
  return !following || (mine && (mine.size > following.size || mine.weight > following.weight)) ? text : undefined;
}

/** A list, a grid or several blocks. One line of text or one field makes an entry, not a section. */
function isSectionContent(layers: Layer[]): boolean {
  const blocks = layers.filter((layer) => layer.type !== "TEXT" && layer.height >= 8);
  return blocks.length > 1 || blocks.some((block) => (block.flow.length > 0 && (block.layoutMode === "VERTICAL" || block.layoutMode === "GRID")) || block.height >= 64);
}

/** Two cards built the same way, one perhaps with a part more: entries of a list. */
function areEntries(a: Layer, b: Layer): boolean {
  const [partsA, partsB] = [a, b].map((card) => contentsOf(card).split(" "));
  return partsA.every((part) => partsB.indexOf(part) !== -1) || partsB.every((part) => partsA.indexOf(part) !== -1);
}

/** More sections than this side by side are a list of data, where two entries may share a name. */
const MAX_SECTIONS = 5;

function checkHeadings(parent: Layer, report: CraftReport): void {
  // Columns next to each other repeat their headings to be compared: plans, boards.
  if (parent.layoutMode === "HORIZONTAL" || parent.type === "COMPONENT_SET" || parent.type === "SECTION" || parent.children.length < 2) return;
  // Without a layout around them, tall frames are screens: the steps of one flow, or one screen in two sizes.
  const isScreen = (layer: Layer) => !isStack(parent) && layer.width >= 320 && layer.height >= 480;
  const sections: Array<{ section: Layer; heading: Layer }> = [];
  for (const section of parent.children) {
    const heading = isScreen(section) ? undefined : headingOf(section);
    if (heading) sections.push({ section, heading });
  }
  if (sections.length > MAX_SECTIONS) return;
  for (const { items } of tally(sections, ({ heading }) => (heading.characters as string).trim().toLowerCase())) {
    if (items.length < 2) continue;
    const [first, second] = items;
    if (first.section.bounded && second.section.bounded && areEntries(first.section, second.section)) continue;
    report(
      "info",
      "duplicate-heading",
      second.heading,
      `${quoted([second.heading.characters])} is the heading of ${items.length} sections: ${quoted(items.map(({ section }) => section.name))}.`,
      "Name each section after what is in it, or ask if that is not clear.",
      { also: items.filter((item) => item !== second).map(({ heading }) => heading) },
    );
  }
}

/** '26, but not '26' in quotes, 5'10 or '90s. */
const SHORT_YEAR = /(^|[^\w'’])['’]\d\d(?![\w'’])/;
/** 2026 after a word or as part of a date; not #2026, $2026 or 2026 at the start of a count. */
const FULL_YEAR = /(^|[\w,.)]\s|\d[-/.])(19|20)\d\d(?=$|[\s,.;:)/–—-])/;

function writesFullYear(characters: string): boolean {
  if (/[©®]|copyright/i.test(characters)) return false;
  return FULL_YEAR.test(characters) && !/^\s*(19|20)\d\d\s+\S/.test(characters);
}

function checkFormats(texts: Layer[], report: CraftReport): void {
  // The marks under a chart are short because there is no room.
  const isMark = (text: Layer) => (text.parent as Layer).layoutMode === "HORIZONTAL" && (text.parent as Layer).flow.filter(({ type }) => type === "TEXT").length > 3;
  const short: Layer[] = [];
  const full: Layer[] = [];
  for (const text of texts) {
    const characters: string = text.characters || "";
    if (!/\d\d/.test(characters)) continue;
    if (SHORT_YEAR.test(characters)) short.push(text);
    else if (writesFullYear(characters)) full.push(text);
  }
  const [a, b] = [short.filter((text) => !isMark(text)), full.filter((text) => !isMark(text))];
  if (!a.length || !b.length) return;
  const few = a.length > b.length ? b : a;
  report(
    "info",
    "mixed-formats",
    few[0],
    `Years are written in two ways: ${quoted([a[0].characters])} (${a.length}×) and ${quoted([b[0].characters])} (${b.length}×).`,
    "Write years one way on the whole screen.",
    { also: few.slice(1) },
  );
}

// ------------------------------------------------------------------- all

/** Measures the craft of a design. Without `info`, only what counts as a warning is worked out. */
export function checkCraft(root: Layer, report: CraftReport, info: boolean): void {
  const layers = layersIn(root);
  checkPadding(layers, report);
  const rows = layers.map(readRow).filter((row): row is Row => !!row);
  const reported = checkAlignment(rows, root, report);
  if (!info) return;
  const told: Record<string, boolean> = {};
  for (const layer of layers) {
    if (layer !== root) checkRadius(layer, report, told);
    checkGrouping(layer, report);
    checkSiblings(layer, report);
  }
  // An icon of another size often is why a text is off the line; that has been said then.
  checkIconSizes(rows.filter((row) => reported.indexOf(row) === -1), report);
  checkSurfaces(layers, root, report);
  for (const screen of screensIn(root)) {
    const texts = textsIn(screen);
    checkFocalPoint(screen, texts, report);
    checkSmallText(texts, report);
    checkUppercase(texts, report);
    checkFormats(texts, report);
  }
  for (const layer of layers) checkHeadings(layer, report);
}

/** Values listed per kind. */
const MAX_VALUES = 8;

/** The numbers in use, most frequent first ("16×9, 12×6"): the rhythm of a screen without a screenshot. */
export function measure(root: Layer): Json {
  const seen: Record<string, Array<string | number>> = { gaps: [], paddings: [], radii: [], textSizes: [], iconSizes: [] };
  const visit = (layer: Layer, inIcon: boolean) => {
    const icon = !inIcon && !!layer.shapes && (layer.type === "VECTOR" || !layer.bounded);
    if (icon) seen.iconSizes.push(px(Math.max(layer.width, layer.height)));
    if (!inIcon && !icon && layer.type !== "INSTANCE" && layer.type !== "COMPONENT_SET") {
      if (layer.type === "TEXT") {
        const letters = lettering(layer);
        if (letters) seen.textSizes.push(px(letters.size));
      }
      if (isStack(layer) || layer.layoutMode === "GRID") {
        const grid = layer.layoutMode === "GRID";
        const gaps = grid ? [layer.gridColumnGap, layer.gridRowGap] : [layer.primaryAxisAlignItems === "SPACE_BETWEEN" ? 0 : layer.itemSpacing, wraps(layer) ? layer.counterAxisSpacing : 0];
        if (layer.flow.length > 1) seen.gaps.push(...gaps.filter((gap, i) => gap > 0 && gap !== gaps[i - 1]).map(px));
        const [top, right, bottom, left] = PADDINGS.map((field) => px(layer[field] || 0));
        if (top || right || bottom || left) seen.paddings.push(top !== bottom || left !== right ? [top, right, bottom, left].join(" ") : top === left ? top : `${top} ${left}`);
      }
      const radius = uniformRadius(asNode(layer));
      if (radius !== undefined && SURFACES[layer.type] && layer.bounded) seen.radii.push(isPill(asNode(layer), radius) ? "pill" : px(radius));
    }
    for (const child of layer.children) visit(child, inIcon || icon);
  };
  visit(root, false);
  const out: Json = {};
  for (const kind of Object.keys(seen)) {
    const values = tally(seen[kind], (value) => value);
    if (!values.length) continue;
    const list = values.slice(0, MAX_VALUES).map(({ value, items }) => `${value}×${items.length}`).join(", ");
    out[kind] = values.length > MAX_VALUES ? `${list}, and ${values.length - MAX_VALUES} more` : list;
  }
  return out;
}
