// Gaps, paddings and corner radii that equal a number variable but are not linked
// to it: the rule unlinked-number, and the choice of the right token for fix_design.

import type { Issue } from "./checks";
import { instanceAround, layerPath, walk } from "./layers";
import { round, safe } from "./util";

type Use = "gap" | "padding" | "radius";
type Axis = "x" | "y";

/** Figma binds the four corners one by one. */
export const CORNERS: VariableBindableNodeField[] = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"];
const CORNER_NAMES = ["top left", "top right", "bottom right", "bottom left"];

// ------------------------------------------------- what a token is for

const set = (words: string) => words.split(" ").reduce((all: Record<string, boolean>, word) => ({ ...all, [word]: true }), {});

// Checked in this order: "letter-spacing" is no gap, "border-radius" no border and "size/space/16" no size.
const TYPE_AND_EFFECTS = set("letter line paragraph font typography type tracking leading shadow blur elevation effect opacity alpha weight");
const NAMES: Array<{ words: Record<string, boolean>; uses: Use[] }> = [
  { words: set("radius radii rounded rounding round corner corners sudut lengkung"), uses: ["radius"] },
  { words: set("gap gaps gutter stack sela celah"), uses: ["gap"] },
  { words: set("padding paddings pad inset margin"), uses: ["padding"] },
  { words: set("space spaces spacing spacings spacer jarak spasi"), uses: ["gap", "padding"] },
];
const OTHER = set(
  "size sizes sizing width height text border stroke outline ring breakpoint breakpoints viewport columns duration delay motion z index ratio count min max " +
    "ukuran lebar tinggi teks huruf garis durasi",
);
/** Words for how large, not for what: "space/md", "radius/full". */
const SCALE = set(
  "none zero xxs xs sm md lg xl xxl xxxl tiny small medium large huge full pill half base default px core global primitive primitives semantic token tokens scale all both " +
    "tight compact normal regular comfortable loose kecil sedang besar",
);
/** Parts of an interface. "radius/button" is for buttons only, also when every token here is about buttons. */
const PARTS = set(
  "button btn card input field select dropdown checkbox switch toggle chip tag badge avatar icon modal dialog sheet drawer popover tooltip toast alert banner " +
    "tab nav navbar sidebar toolbar header footer hero menu table row cell list item form section page screen container",
);
const AXES: Record<Axis, Record<string, boolean>> = { x: set("x horizontal inline left right"), y: set("y vertical block top bottom") };

/** "Button/paddingX" → button, padding, x. */
function wordsOf(name: string): string[] {
  return name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).map((word) => word.replace(/^([a-z]{3,})\d+$/, "$1"));
}

/** The uses a name speaks of; none for "size/icon", undefined for a name that does not say ("md"). */
function usesNamed(name: string, isCollection = false): Use[] | undefined {
  const words = wordsOf(name);
  const has = (list: Record<string, boolean>) => words.some((word) => list[word]);
  if (has(TYPE_AND_EFFECTS)) return [];
  const named = NAMES.filter((entry) => has(entry.words));
  // "Radius & spacing" holds both, so it does not say what its token "16" is.
  if (isCollection && named.length > 1) return undefined;
  return named.length ? named[0].uses : has(OTHER) ? [] : undefined;
}

/** The words of a name that say which part it is for: "button", "pricing", "kartu". */
function partsNamed(name: string): string[] {
  return wordsOf(name).filter((word) => !(word.length < 2 || /^\d/.test(word) || SCALE[word] || AXES.x[word] || AXES.y[word] || OTHER[word] || NAMES.some((entry) => entry.words[word])));
}

export interface NumberToken {
  /** As { "variable": … } takes it: with the collection when the name alone is not unique. */
  name: string;
  variable: Variable;
  /** What it may be used for, going by its scopes and its name. */
  uses: Use[];
  /** The uses among them that its name, its collection or a scope states. "md" for everything states none. */
  stated: Use[];
  axis?: Axis;
  /** Words that all have to be in the name of the layer. */
  parts: string[];
  /** Its value depends on the mode. */
  varies: boolean;
}

function tokenOf(variable: Variable, name: string, collection: string): NumberToken {
  const scopes = variable.scopes as string[];
  const named = usesNamed(variable.name) || usesNamed(collection, true);
  const uses: Use[] = [];
  const stated: Use[] = [];
  for (const use of ["gap", "padding", "radius"] as Use[]) {
    // Figma has one scope for gaps and paddings.
    const scoped = scopes.indexOf(use === "radius" ? "CORNER_RADIUS" : "GAP") !== -1;
    if (!scoped && scopes.indexOf("ALL_SCOPES") === -1) continue;
    // A scope for exactly this use outweighs a name that speaks of something else, such as "size/16".
    if (named && named.indexOf(use) === -1 && !(scoped && !named.length)) continue;
    uses.push(use);
    if (named || scoped) stated.push(use);
  }
  const words = wordsOf(variable.name);
  const axis = (["x", "y"] as Axis[]).filter((a) => words.some((word) => AXES[a][word]))[0];
  const values = Object.keys(variable.valuesByMode).map((mode) => JSON.stringify(variable.valuesByMode[mode]));
  return { name, variable, uses, stated, axis, parts: partsNamed(variable.name), varies: values.some((value) => value !== values[0]) };
}

// ------------------------------------------------- the numbers of a layer

interface Slot {
  field: VariableBindableNodeField;
  use: Use;
  /** "top", "row"; empty when there is only one. */
  side: string;
  axis?: Axis;
  value: unknown;
}

/** The gaps, paddings and radii that show on this layer. Instances take theirs from the main component. */
function slotsOf(node: SceneNode): Slot[] {
  if (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "RECTANGLE") return [];
  const n = node as any;
  const slots: Slot[] = [];
  const add = (field: VariableBindableNodeField, use: Use, side: string, axis?: Axis, value = safe(() => n[field])) => slots.push({ field, use, side, axis, value });

  const layout = node.type === "RECTANGLE" ? "NONE" : node.layoutMode;
  if (layout !== "NONE") {
    add("paddingTop", "padding", "top", "y");
    add("paddingRight", "padding", "right", "x");
    add("paddingBottom", "padding", "bottom", "y");
    add("paddingLeft", "padding", "left", "x");
    // A gap needs two layers to lie between.
    if ((n.children as SceneNode[]).filter((child) => child.visible !== false && (child as FrameNode).layoutPositioning !== "ABSOLUTE").length > 1) {
      if (layout === "GRID") {
        add("gridColumnGap", "gap", "column", "x");
        add("gridRowGap", "gap", "row", "y");
      } else {
        const [along, across]: Axis[] = layout === "HORIZONTAL" ? ["x", "y"] : ["y", "x"];
        if (n.primaryAxisAlignItems !== "SPACE_BETWEEN") add("itemSpacing", "gap", "", along);
        if (n.layoutWrap === "WRAP" && n.counterAxisAlignContent !== "SPACE_BETWEEN") add("counterAxisSpacing", "gap", "row", across);
      }
    }
  }
  const radius = n.cornerRadius;
  if (radius !== 0) CORNERS.forEach((corner, i) => add(corner, "radius", CORNER_NAMES[i], undefined, typeof radius === "number" ? radius : n[corner]));
  return slots;
}

/** Numbers of a layer that are the same thing: one use, one value, the same tokens to choose from. */
export interface UnlinkedNumber {
  /** "padding 16", "top left and top right radius 8". */
  what: string;
  fields: VariableBindableNodeField[];
  tokens: NumberToken[];
  /** There is one token, and its name or scope says that it is for this. */
  certain: boolean;
}

export const isCertain = (tokens: NumberToken[], use: Use): boolean => tokens.length === 1 && tokens[0].stated.indexOf(use) !== -1;

const list = (parts: string[], last = "and") => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${last} ${parts[parts.length - 1]}`);
export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const OPPOSITE: Record<string, string> = { "right and left": "horizontal", "top and bottom": "vertical" };

function nameSlots(slots: Slot[], all: Slot[]): string {
  const { use, value } = slots[0];
  const whole = slots.length === all.filter((slot) => slot.use === use).length;
  const sides = whole ? "" : list(slots.map((slot) => slot.side));
  return `${OPPOSITE[sides] || sides} ${use} ${round(value as number)}`.trim();
}

/** In "acme/space/16", "acme/radius/8", … the first word is the name of the system, not of a part. */
function dropPrefixes(tokens: NumberToken[]): void {
  const byCollection: Record<string, NumberToken[]> = {};
  for (const token of tokens) (byCollection[token.variable.variableCollectionId] = byCollection[token.variable.variableCollectionId] || []).push(token);
  for (const id of Object.keys(byCollection)) {
    const all = byCollection[id];
    if (all.length < 3) continue;
    const shared = all[0].parts.filter((word) => !PARTS[word] && all.every((token) => token.parts.indexOf(word) !== -1));
    for (const token of all) token.parts = token.parts.filter((word) => shared.indexOf(word) === -1);
  }
}

/** Values are stored with float precision: 13.6 reads as 13.600000381. */
const keyOf = (value: number) => String(round(value));

export class NumberTokens {
  private readonly byModes: Record<string, Record<string, NumberToken[]>> = {};

  private constructor(private readonly tokens: NumberToken[]) {}

  /** Undefined when the file has no number variables for gaps, paddings or radii, so nothing else needs to be read. */
  static async load(): Promise<NumberTokens | undefined> {
    const variables = await figma.variables.getLocalVariablesAsync("FLOAT");
    if (!variables.length) return undefined;
    const collections: Record<string, string> = {};
    for (const { id, name } of await figma.variables.getLocalVariableCollectionsAsync()) collections[id] = name;
    const count: Record<string, number> = {};
    for (const { name } of variables) count[name] = (count[name] || 0) + 1;
    const tokens = variables
      .map((variable) => {
        const collection = collections[variable.variableCollectionId] || "";
        return tokenOf(variable, count[variable.name] > 1 ? `${collection}/${variable.name}` : variable.name, collection);
      })
      .filter((token) => token.uses.length > 0);
    dropPrefixes(tokens);
    return tokens.length ? new NumberTokens(tokens) : undefined;
  }

  /** The tokens by value, as this layer sees them. That depends on the modes alone, so Figma is asked once for each combination. */
  private valuesFor(node: SceneNode): Record<string, NumberToken[]> {
    const modes = JSON.stringify(safe(() => node.resolvedVariableModes) || node.id);
    if (!this.byModes[modes]) {
      const values: Record<string, NumberToken[]> = {};
      for (const token of this.tokens) {
        const value = safe(() => token.variable.resolveForConsumer(node).value);
        if (typeof value === "number" && value > 0) (values[keyOf(value)] = values[keyOf(value)] || []).push(token);
      }
      this.byModes[modes] = values;
    }
    return this.byModes[modes];
  }

  /** Tokens meant for this use on this layer that are worth exactly this much there. */
  find(node: SceneNode, use: Use, value: number, axis?: Axis, values = this.valuesFor(node)): NumberToken[] {
    const equal = values[keyOf(value)];
    if (!equal) return [];
    const suitable = equal.filter((token) => token.uses.indexOf(use) !== -1 && !(axis && token.axis && token.axis !== axis) && this.isForLayer(token, node));
    // "space/card" → "space/16": layers use the semantic token, not the raw one behind it.
    const behind: Record<string, boolean> = {};
    for (const { variable } of suitable) {
      for (const mode of Object.keys(variable.valuesByMode)) {
        const source = variable.valuesByMode[mode] as any;
        if (source && source.type === "VARIABLE_ALIAS") behind[source.id] = true;
      }
    }
    const front = suitable.filter((token) => !behind[token.variable.id]);
    // "space/16" says what it is for, "scale/16" does not.
    const stated = front.filter((token) => token.stated.indexOf(use) !== -1);
    return stated.length ? stated : front;
  }

  /** "radius/button" fits a "Submit button", "padding/checkout" only what is called that. */
  private isForLayer(token: NumberToken, node: SceneNode): boolean {
    if (!token.parts.length) return true;
    const named = node.type === "COMPONENT" && node.parent && node.parent.type === "COMPONENT_SET" ? node.parent : node;
    const singular = (word: string) => word.replace(/s$/, "");
    const words = wordsOf(named.name).map(singular);
    return token.parts.every((part) => words.indexOf(singular(part)) !== -1);
  }

  /** The radius tokens closest to a value, nearest first, none above `most`. */
  radiiNear(node: SceneNode, value: number, most: number): Array<{ token: NumberToken; value: number }> {
    const out: Array<{ token: NumberToken; value: number }> = [];
    const values = this.valuesFor(node);
    for (const near of Object.keys(values).map(Number)) {
      if (near <= most) for (const token of this.find(node, "radius", near, undefined, values)) out.push({ token, value: near });
    }
    return out.sort((a, b) => Math.abs(a.value - value) - Math.abs(b.value - value)).slice(0, 3);
  }

  /** `skipRadius`: the radius itself is wrong, so linking it would only set the mistake in stone. */
  unlinked(node: SceneNode, skipRadius = false): UnlinkedNumber[] {
    const slots = slotsOf(node);
    const groups: Record<string, { slots: Slot[]; tokens: NumberToken[] }> = {};
    let values: Record<string, NumberToken[]> | undefined;
    let bound: Record<string, unknown> | undefined;
    for (const slot of slots) {
      // Mixed values and rows that follow the column gap (null) are not numbers.
      if (typeof slot.value !== "number" || slot.value <= 0 || (skipRadius && slot.use === "radius")) continue;
      values = values || this.valuesFor(node);
      const tokens = this.find(node, slot.use, slot.value, slot.axis, values);
      if (!tokens.length) continue;
      bound = bound || (safe(() => (node as any).boundVariables) as Record<string, unknown>) || {};
      if (bound[slot.field]) continue;
      const key = [slot.use, keyOf(slot.value)].concat(tokens.map((token) => token.variable.id)).join("|");
      (groups[key] = groups[key] || { slots: [], tokens }).slots.push(slot);
    }
    return Object.keys(groups).map((key) => ({ what: nameSlots(groups[key].slots, slots), fields: groups[key].slots.map((slot) => slot.field), tokens: groups[key].tokens, certain: isCertain(groups[key].tokens, groups[key].slots[0].use) }));
  }
}

/** Whether a radius of this layer is linked to a variable. */
export function hasBoundRadius(node: SceneNode): boolean {
  const bound = (safe(() => (node as any).boundVariables) as Record<string, unknown>) || {};
  return CORNERS.some((corner) => !!bound[corner]) || !!bound.cornerRadius;
}

/** unlinked-number: one finding per layer. `wrongRadius`: layers whose radius has to change first. */
export async function checkNumbers(root: SceneNode, wrongRadius: Record<string, boolean>): Promise<Issue[]> {
  const found: Issue[] = [];
  const tokens = instanceAround(root) ? undefined : await NumberTokens.load();
  if (!tokens) return found;
  walk(root, (node) => {
    if (node.visible === false) return false;
    const numbers = tokens.unlinked(node, wrongRadius[node.id]);
    if (numbers.length) {
      const names = numbers.map((number) => list(number.tokens.map((token) => token.name), "or")).filter((name, i, all) => all.indexOf(name) === i);
      const several = numbers.length > 1;
      const open = numbers.filter((number) => !number.certain)[0];
      found.push({
        severity: "info",
        rule: "unlinked-number",
        nodeId: node.id,
        name: node.name,
        path: layerPath(node, root),
        message: `${sentence(list(numbers.map((number) => number.what)))} equal${several ? "" : "s"} ${list(names)} but ${several ? "are" : "is"} not linked${names.length > 1 || open ? "" : " to it"}.`,
        suggestion: open
          ? `Pick the token that is meant here and set it with update_nodes, e.g. { "variable": "${open.tokens[0].name}" }.`
          : `Run fix_design to link ${several ? "them" : "it"}, or pass { "variable": "${numbers[0].tokens[0].name}" } instead of the number in update_nodes.`,
      });
    }
  });
  return found;
}
