// check_design: finds common problems in a design, so the agent does not
// have to rely on reading screenshots alone.

import { checkCraft, CRAFT_RULES, MAX_PER_CRAFT_RULE, measure, type CraftDetails } from "./craft";
import { checkNumbers } from "./numbers";
import { asNode, Layer } from "./reader";
import { blend, contrast, singleSolid } from "./surfaces";
import { colorToHex, round, safe, type Json } from "./util";

export type Severity = "error" | "warning" | "info";

export interface Issue {
  severity: Severity;
  rule: string;
  nodeId: string;
  name: string;
  path: string;
  message: string;
  suggestion?: string;
  /** The property the finding is about: fills or strokes for colors, otherwise the number field ("itemSpacing", "cornerRadius"). */
  field?: string;
  /** For numbers: the value that would be right. */
  expected?: number;
  /** Other layers this finding is about, for rules that report several in one go. */
  alsoNodeIds?: string[];
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
const MAX_PER_RULE = 30;
/** Ids listed next to the first in a finding about several layers. */
const MAX_ALSO = 20;
const TOLERANCE = 1;
const DEFAULT_NAME = /^(Frame|Group|Rectangle|Ellipse|Vector|Line|Polygon|Star|Text|Component|Instance|Section) \d+$/;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Tokens {
  /** Hex → names of paint styles and color variables with that value. */
  colors: Record<string, string[]>;
  hasColorTokens: boolean;
  hasTextStyles: boolean;
  /** Local color variables by id, to compare what a paint shows with what its variable resolves to. */
  variables: Record<string, Variable>;
}

async function loadTokens(): Promise<Tokens> {
  const colors: Record<string, string[]> = {};
  const add = (hex: string, label: string) => {
    (colors[hex] = colors[hex] || []).push(label);
  };
  const paintStyles = await figma.getLocalPaintStylesAsync();
  for (const style of paintStyles) {
    const paint = style.paints[0];
    if (style.paints.length === 1 && paint.type === "SOLID") add(colorToHex(paint.color), `style "${style.name}"`);
  }
  const variables = await figma.variables.getLocalVariablesAsync("COLOR");
  const byId: Record<string, Variable> = {};
  for (const variable of variables) {
    byId[variable.id] = variable;
    const value = variable.valuesByMode[Object.keys(variable.valuesByMode)[0]] as any;
    if (value && typeof value.r === "number") add(colorToHex({ r: value.r, g: value.g, b: value.b }), `variable "${variable.name}"`);
  }
  const textStyles = await figma.getLocalTextStylesAsync();
  return { colors, hasColorTokens: paintStyles.length + variables.length > 0, hasTextStyles: textStyles.length > 0, variables: byId };
}

/**
 * How far letters may reach out of the box of their text, in font sizes. Measured in Figma with 14
 * typefaces: a "j" or an italic up to 0.14 sideways, script faces up to 0.4; up and down up to 0.25
 * where the line height is 100%. Sideways that is all there is, since Figma also breaks long words:
 * only a box narrower than one letter is too narrow. Up and down, more than this is a line without
 * room, but only in a box with a height of its own; otherwise the box has room for every line.
 */
const LETTER_REACH = { sideways: 0.5, upright: 0.25 };

/** Whether a text does not fit its own box, and where. Letters that merely reach out of it do fit. */
export function textOverflow(node: TextNode): "sideways" | "upright" | undefined {
  const drawn = (node as any).absoluteRenderBounds as Box | null;
  const box = node.absoluteBoundingBox;
  if (!drawn || !box) return undefined;
  const sideways = Math.max(box.x - drawn.x, drawn.x + drawn.width - box.x - box.width);
  const upright = node.textAutoResize === "NONE" ? Math.max(box.y - drawn.y, drawn.y + drawn.height - box.y - box.height) : 0;
  if (sideways <= TOLERANCE && upright <= TOLERANCE) return undefined;
  const size = node.fontSize === figma.mixed ? Math.max(...node.getStyledTextSegments(["fontSize"]).map((part) => part.fontSize)) : node.fontSize;
  if (sideways > Math.max(TOLERANCE, size * LETTER_REACH.sideways)) return "sideways";
  return upright > Math.max(TOLERANCE, size * LETTER_REACH.upright) ? "upright" : undefined;
}

/** Scripts and symbols that may break after every character, so that running downwards is normal for them. */
const BREAKS_ANYWHERE = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u2190-\u2bff\u2e80-\uffff]/g;

/** The letters in each piece of a text that Figma keeps on one line if it can, and the most lines without a break inside one. */
function wordsOf(characters: string): { longest: number; lines: number } {
  let longest = 0;
  let lines = 0;
  for (const line of characters.split(/[\n\u2028]/)) {
    const words = line.replace(BREAKS_ANYWHERE, " x ").replace(/[-\u2010-\u2015\u2026/|]/g, "- ").split(/[\s\u00ad\u200b]+/).filter((word) => word !== "");
    longest = Math.max(longest, ...words.map((word) => word.length));
    lines += Math.max(1, words.length);
  }
  return { longest, lines };
}

/** From the top of the highest letter to the bottom of the lowest. Unlike the render bounds without shadows, rotation or clipping. */
function letterHeight(node: TextNode): number {
  let top = Infinity;
  let bottom = -Infinity;
  for (const { data } of node.fillGeometry) {
    const numbers = data.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) || [];
    for (let i = 1; i < numbers.length; i += 2) {
      top = Math.min(top, +numbers[i]);
      bottom = Math.max(bottom, +numbers[i]);
    }
  }
  return Math.max(0, bottom - top);
}

/**
 * Whether the box of a text is so narrow, under three font sizes, that its words come apart. Figma
 * breaks them without a sign: the box grows along and nothing sticks out of it. The number of lines is
 * not to be had, so this takes the fewest the letters can stand on: those on one line are at most 1.5
 * font sizes high. An automatic line height is taken as 2 font sizes (it is 0.9 to 1.9 in 95% of the
 * typefaces measured in Figma), or more where the box leaves that much room above and below. It is
 * certain only with more lines than that; two letters in an unusual typeface can go unnoticed.
 */
export function comesApart(node: TextNode): boolean {
  const words = wordsOf(node.characters);
  if (words.longest < 2 || node.textAutoResize === "WIDTH_AND_HEIGHT") return false;
  const parts = node.getStyledTextSegments(["fontSize", "lineHeight", "paragraphSpacing"]);
  const size = Math.max(...parts.map((part) => part.fontSize));
  // Room for the longest word, or for a few letters. Reading the outlines of a long text takes 0.1 s.
  if (node.width > size * Math.min(3, words.longest * 0.75)) return false;
  const apart = (node.characters.split("\n").length - 1) * Math.max(...parts.map((part) => part.paragraphSpacing));
  const height = letterHeight(node) - apart;
  const box = node.textAutoResize === "HEIGHT" ? node.height - apart : Infinity;
  const oneLine = size * 1.5;
  const automatic = Math.max(size * 2, box < Infinity ? box - height + oneLine : 0);
  const lineHeight = Math.max(
    1,
    ...parts.map(({ lineHeight: own, fontSize }) => (own.unit === "PIXELS" ? own.value : own.unit === "PERCENT" ? (fontSize * own.value) / 100 : automatic)),
  );
  return Math.min(1 + (height - oneLine) / lineHeight, box / lineHeight) > words.lines;
}

/** The box of a layer; for a text that does not fit its box, the area its letters take up. */
function boxOf(layer: Layer, drawn = false): Box | null {
  return (drawn && textOverflow(layer.node as TextNode) && (layer.node as any).absoluteRenderBounds) || layer.absoluteBoundingBox || null;
}

function sticksOut(child: Box, parent: Box): boolean {
  return (
    child.x < parent.x - TOLERANCE ||
    child.y < parent.y - TOLERANCE ||
    child.x + child.width > parent.x + parent.width + TOLERANCE ||
    child.y + child.height > parent.y + parent.height + TOLERANCE
  );
}

/** No part of the child is inside the parent. A zero-size side (a line) may sit on the far edge. */
function liesOutside(child: Box, parent: Box): boolean {
  return (
    child.x + Math.max(child.width, 1) <= parent.x ||
    child.y + Math.max(child.height, 1) <= parent.y ||
    (child.width > 0 ? child.x >= parent.x + parent.width : child.x > parent.x + parent.width) ||
    (child.height > 0 ? child.y >= parent.y + parent.height : child.y > parent.y + parent.height)
  );
}

function isBold(text: Layer): boolean {
  const font = text.fontName;
  return font !== figma.mixed && /bold|black|heavy|semi/i.test(font.style);
}

/** A fill or stroke color typed in by hand: one solid paint, not tied to a style or variable. */
export function unlinkedColor(node: SceneNode, field: "fills" | "strokes"): SolidPaint | undefined {
  const n = node as any;
  if (!(field in n)) return undefined;
  const styleId = field === "fills" ? n.fillStyleId : n.strokeStyleId;
  if (styleId && styleId !== figma.mixed) return undefined;
  const bound = safe(() => n.boundVariables) || {};
  if (bound[field] && bound[field].length) return undefined;
  const solid = singleSolid(n[field]);
  return solid && !(solid.boundVariables && solid.boundVariables.color) ? solid : undefined;
}

const CONTROL = /\b(input|text ?field|text ?area|select|dropdown|combo ?box|search ?(bar|field|box|input)|checkbox|radio|toggle|switch|slider|stepper)\b/i;
const TARGET = /\b(button|btn|icon ?button|fab|link|chip|tab|menu ?item|close)\b/i;
/** "Button group", "Tab bar" and the like hold controls; they are not one. */
const GROUPING = /\b(group|bar|list|row|container|wrapper|section|area|set|stack|label|text|title)\b/i;
const MIN_TARGET = 24;
const TOUCH_TARGET = 44;
/** Frames up to this width are taken to be phone screens. */
const PHONE_WIDTH = 480;

function roleName(node: SceneNode): string {
  return node.type === "COMPONENT" && node.parent && node.parent.type === "COMPONENT_SET" ? node.parent.name : node.name;
}

/** By name ("Button / Primary", "Input"), or because a prototype link starts here. */
function controlKind(node: SceneNode): "control" | "target" | undefined {
  if (node.type !== "FRAME" && node.type !== "INSTANCE" && node.type !== "COMPONENT" && node.type !== "GROUP") return undefined;
  const name = roleName(node);
  const last = name.split("/").pop() as string;
  for (const [pattern, kind] of [[CONTROL, "control"], [TARGET, "target"]] as const) {
    if (pattern.test(name) && !GROUPING.test(last.replace(pattern, ""))) return kind;
  }
  const reactions = safe(() => (node as FrameNode).reactions);
  return reactions && reactions.some((r) => !!r.trigger && r.trigger.type === "ON_CLICK") && node.parent && node.parent.type !== "PAGE" ? "target" : undefined;
}

class Checker {
  readonly issues: Issue[] = [];
  readonly counts: Record<string, number> = {};
  readonly tree: Layer;
  /** Layers with a nested-radius finding, listed or not. */
  readonly wrongRadius: Record<string, boolean> = {};
  checked = 0;

  constructor(
    private readonly root: SceneNode,
    private readonly tokens: Tokens,
    private readonly options: CheckOptions,
  ) {
    this.tree = new Layer(root);
  }

  private pathOf(layer: Layer): string {
    const names: string[] = [];
    for (let current: Layer | null = layer; current; current = current.parent) {
      names.unshift(current.name);
      if (current === this.tree) break;
    }
    return names.join(" / ");
  }

  private add(severity: Severity, rule: string, layer: Layer, message: string, suggestion?: string, field?: Issue["field"], more?: CraftDetails): void {
    if (rule === "nested-radius") for (const { id } of [layer, ...((more && more.also) || [])]) this.wrongRadius[id] = true;
    const issue: Issue = { severity, rule, nodeId: layer.id, name: layer.name, path: this.pathOf(layer), message, suggestion, ...(field ? { field } : {}) };
    if (more && more.expected !== undefined) issue.expected = more.expected;
    if (more && more.also && more.also.length) issue.alsoNodeIds = more.also.slice(0, this.options.maxPerRule || MAX_ALSO).map(({ id }) => id);
    this.push(issue);
  }

  /** Counts every finding, and lists the first few of a rule. */
  push(issue: Issue): void {
    this.counts[issue.rule] = (this.counts[issue.rule] || 0) + 1;
    if (this.counts[issue.rule] <= this.limitOf(issue.rule)) this.issues.push(issue);
  }

  limitOf(rule: string): number {
    return this.options.maxPerRule || (rule === "unlinked-number" || CRAFT_RULES.indexOf(rule) !== -1 ? MAX_PER_CRAFT_RULE : MAX_PER_RULE);
  }

  run(): void {
    // A hidden root is not checked, like any hidden layer.
    if (this.root.visible === false) return;
    this.visit(this.tree, { stale: false, control: false, icon: false });
    checkCraft(this.tree, (severity, rule, layer, message, suggestion, details = {}) => this.add(severity, rule, layer, message, suggestion, details.field, details), this.options.info !== false);
  }

  /** `above`: what was already reported for something this layer is part of. */
  private visit(layer: Layer, above: { stale: boolean; control: boolean; icon: boolean }): void {
    this.checked++;
    this.checkNode(layer);
    const kind = above.control ? undefined : controlKind(asNode(layer));
    if (kind) this.checkControl(layer, kind);
    const icon = !above.icon && layer.type !== "INSTANCE" && !!layer.shapes;
    if (icon) this.checkIcon(layer);
    // One report per stale subtree: refreshing the top node fixes everything under it.
    const stale = above.stale || (this.options.stale !== false && this.checkStale(layer));
    // Contents of instances come from their main component, which is checked where it is defined.
    const inside = { stale, control: above.control || !!kind, icon: above.icon || icon };
    for (const child of layer.children) this.visit(child, inside);
  }

  /**
   * Found in Figma: a node cloned into a frame with another variable mode keeps the
   * colors of the mode it came from, in `fills` and on screen, although the binding is intact.
   */
  private checkStale(layer: Layer): boolean {
    for (const field of ["fills", "strokes"] as const) {
      const paints = layer[field];
      if (!Array.isArray(paints)) continue;
      for (const paint of paints as Paint[]) {
        const id = paint.type === "SOLID" && paint.visible !== false && paint.boundVariables && paint.boundVariables.color ? paint.boundVariables.color.id : undefined;
        const variable = id ? this.tokens.variables[id] : undefined;
        if (!variable || paint.type !== "SOLID") continue;
        const resolved = safe(() => variable.resolveForConsumer(layer.node).value) as RGBA | undefined;
        if (!resolved || typeof resolved.r !== "number") continue;
        const shown = paint.color;
        const off = Math.max(Math.abs(shown.r - resolved.r), Math.abs(shown.g - resolved.g), Math.abs(shown.b - resolved.b));
        if (off <= 0.02) continue;
        this.add(
          "warning",
          "stale-variable",
          layer,
          `${field === "fills" ? (layer.type === "TEXT" ? "Text color" : "Fill") : "Stroke"} is bound to variable "${variable.name}" but still shows ${colorToHex(shown)}; in this frame's mode the variable is ${colorToHex(resolved)}.`,
          "Run `await h.refreshVariables(node)` on it in execute_code. Copies made with node.clone() keep the colors of the mode they came from; h.clone avoids that.",
        );
        return true;
      }
    }
    return false;
  }

  private checkNode(layer: Layer): void {
    if (layer.type === "TEXT") this.checkText(layer);
    const automatic = !!layer.layoutMode && layer.layoutMode !== "NONE";

    // Auto-layout frames still at Figma's 100 px default size on a fixed axis.
    if (automatic && (safe(() => (layer.node as FrameNode).children.length) || 0) > 0) {
      for (const [side, size, mode] of [["width", layer.width, layer.layoutSizingHorizontal], ["height", layer.height, layer.layoutSizingVertical]] as const) {
        if (mode === "FIXED" && Math.abs(size - 100) < 0.01) {
          this.add(
            "warning",
            "default-size",
            layer,
            `${side === "width" ? "Width" : "Height"} is still Figma's default 100 px on a fixed axis.`,
            `Set ${side} to "hug" or "fill" (or the intended number).`,
          );
        }
      }
    }

    // Children cut off by a clipping frame, sticking out of an auto-layout parent, or not inside their frame at all.
    if (layer.children.length) {
      const box = boxOf(layer);
      const clips = layer.clipsContent === true;
      const isFrame = layer.type === "FRAME" || layer.type === "COMPONENT" || layer.type === "COMPONENT_SET";
      const outside: Record<string, boolean> = {};
      if (box && isFrame) {
        for (const child of layer.children) {
          if (child.isMask === true) continue;
          const childBox = boxOf(child);
          if (!childBox || !liesOutside(childBox, box)) continue;
          outside[child.id] = true;
          if (clips) {
            this.add("warning", "clipped", child, `Hidden: it lies completely outside "${layer.name}", which clips its content.`, "Move it inside the frame, or out of this frame if it belongs elsewhere.");
          } else {
            this.add("warning", "outside-parent", child, `Lies completely outside its parent "${layer.name}".`, "Move it inside the frame, or out of this frame if it belongs elsewhere.");
          }
        }
      }
      if (box && (clips || automatic)) {
        for (const child of layer.children) {
          if (outside[child.id]) continue;
          if (!clips && child.layoutPositioning === "ABSOLUTE") continue;
          // Render bounds include shadows and other effects, which may extend past
          // a parent by design; only for text can they show real overflow.
          const childBox = boxOf(child, child.type === "TEXT");
          if (!childBox || !sticksOut(childBox, box)) continue;
          if (clips) {
            this.add("warning", "clipped", child, `Partly hidden: it extends past "${layer.name}", which clips its content.`, "Make the parent hug its content, enlarge it, or let the child fill it.");
          } else {
            this.add("warning", "overflow", child, `Sticks out of its auto-layout parent "${layer.name}".`, "Let the parent hug its content, or make this child fill or shrink.");
          }
        }
      }
    }

    if (DEFAULT_NAME.test(layer.name)) {
      this.add("info", "default-name", layer, `Layer still has the default name "${layer.name}".`, "Name layers after their role, e.g. \"Header\" or \"Primary button\".");
    }
    if (this.tokens.hasColorTokens && layer.type !== "INSTANCE") this.checkColors(layer);
  }

  private checkText(text: Layer): void {
    const node = text.node as TextNode;
    if (node.hasMissingFont) {
      this.add("error", "missing-font", text, "Uses a font that is not installed, so it cannot be edited and may render differently.", "Switch to an installed font.");
      return;
    }
    // Render bounds show glyphs past the box, except where a clipping frame
    // already hides them; overflow exactly at a clipping edge goes unnoticed.
    if (safe(() => comesApart(node))) {
      this.add(
        "error",
        "text-overflow",
        text,
        `Its words come apart, with a few letters on each line: the box is only ${round(node.width)} px wide.`,
        'Give it more room: a wider box, width "hug", or less beside it in the row. For text that is meant to run downwards, put a line break after each letter.',
      );
    } else if (text.textAutoResize === "NONE" && safe(() => (node as any).textTruncation) !== "ENDING") {
      const box = boxOf(text);
      if (box && textOverflow(node)) {
        this.add("error", "text-overflow", text, `Text does not fit its fixed ${round(box.width)}×${round(box.height)} box.`, 'Set height to "hug" (auto height) or make the box larger.');
      }
    }
    if (this.tokens.hasTextStyles && !text.textStyleId) {
      this.add("info", "unstyled-text", text, "Text is not using a text style.", "Apply one of the file's text styles (textStyle).");
    }
    this.checkContrast(text);
  }

  private checkContrast(text: Layer): void {
    const fill = singleSolid(text.fills);
    if (!fill) return;
    const background = this.backgroundOf(text);
    if (!background) return;
    const ratio = this.ratioOf(fill, text, background);
    const size = text.fontSize === figma.mixed ? 16 : text.fontSize;
    const large = size >= 24 || (size >= 18.66 && isBold(text));
    const needed = large ? 3 : 4.5;
    if (ratio < needed) {
      this.add(
        "warning",
        "contrast",
        text,
        `Contrast ${round(ratio, 2)}:1 against ${colorToHex(background)} is below WCAG AA (${needed}:1 for ${large ? "large" : "normal"} text).`,
        "Darken the text or lighten the background (or the reverse on dark backgrounds).",
      );
    }
  }

  /** Size of something people tap, and whether the edge of an input or switch can be seen (WCAG 2.5.8, 1.4.11). */
  private checkControl(layer: Layer, kind: "control" | "target"): void {
    const [w, h] = [layer.width, layer.height];
    const size = `${round(w)}×${round(h)} px`;
    if (w < MIN_TARGET || h < MIN_TARGET) {
      this.add("warning", "target-size", layer, `Is ${size}; targets need at least ${MIN_TARGET}×${MIN_TARGET} px (WCAG 2.5.8).`, "Add padding, or put it in a larger frame that is the tappable area.");
    } else if (this.root.width <= PHONE_WIDTH && (w < TOUCH_TARGET || h < TOUCH_TARGET)) {
      this.add("info", "target-size", layer, `Is ${size}; on a phone, ${TOUCH_TARGET}×${TOUCH_TARGET} px is easier to hit.`, "Add padding, or make sure the tappable area in code is larger.");
    }
    if (kind !== "control") return;
    const background = this.backgroundOf(layer);
    if (!background) return;
    const ratios: number[] = [];
    for (const field of ["strokes", "fills"] as const) {
      const paint = singleSolid(layer[field]);
      if (paint && (field === "fills" || layer.strokeWeight !== 0)) ratios.push(this.ratioOf(paint, layer, background));
    }
    // One visible edge is enough: a clear border, or a fill that stands out.
    if (ratios.length && Math.max(...ratios) < 3) {
      this.add(
        "warning",
        "non-text-contrast",
        layer,
        `Its edge has ${Math.floor(Math.max(...ratios) * 100) / 100}:1 contrast against ${colorToHex(background)}; the outline of a control needs 3:1 (WCAG 1.4.11).`,
        "Use a stronger border color.",
      );
    }
  }

  /**
   * An icon is seen against what lies directly behind its shapes, which in a tile is the fill of
   * the tile. One shape that stands out is enough (a pale area with a dark outline).
   */
  private checkIcon(icon: Layer): void {
    let best: { ratio: number; background: RGB } | undefined;
    for (const shape of icon.shapes || []) {
      const paints = [shape.strokeWeight !== 0 ? shape.strokes : [], shape.fills].map((list) => (Array.isArray(list) ? list.filter((p: Paint) => p.visible !== false) : []));
      if (!paints[0].length && !paints[1].length) continue;
      const background = this.backgroundOf(shape);
      // A picture or gradient, in the icon or behind it, cannot be measured.
      if (!background) return;
      for (const list of paints) {
        const paint = singleSolid(list);
        if (!paint && list.length) return;
        const ratio = paint ? this.ratioOf(paint, shape, background) : 0;
        if (paint && (!best || ratio > best.ratio)) best = { ratio, background };
      }
    }
    if (!best || best.ratio >= 3) return;
    // The drawing itself, not the tile it sits in: that is where the color is set.
    let drawing = icon;
    while (drawing.children.length === 1 && drawing.children[0].children.length) drawing = drawing.children[0];
    this.add(
      "info",
      "non-text-contrast",
      drawing,
      `Icon has ${Math.floor(best.ratio * 100) / 100}:1 contrast against ${colorToHex(best.background)}; an icon that carries meaning needs 3:1 (WCAG 1.4.11).`,
      "Use a stronger color, unless the icon is only decoration.",
    );
  }

  /** The color a paint shows. For test copies: what its variable is in the copy's mode, which Figma stores a moment later. */
  private colorOf(paint: SolidPaint, layer: Layer): RGB {
    if (!this.options.resolve || !paint.boundVariables || !paint.boundVariables.color) return paint.color;
    const variable = this.tokens.variables[paint.boundVariables.color.id];
    const value = variable && (safe(() => variable.resolveForConsumer(layer.node).value) as RGBA | undefined);
    return value && typeof value.r === "number" ? value : paint.color;
  }

  private ratioOf(paint: SolidPaint, layer: Layer, background: RGB): number {
    return contrast(blend(this.colorOf(paint, layer), paint.opacity !== undefined ? paint.opacity : 1, background), background);
  }

  /** The solid color behind a layer: the nearest ancestor with a single opaque solid fill. */
  private backgroundOf(layer: Layer): RGB | undefined {
    for (let current = layer.parent; current && current.type !== "PAGE" && current.type !== "DOCUMENT"; current = current.parent) {
      const fills = current.fills;
      if (!Array.isArray(fills) || fills.filter((p: Paint) => p.visible !== false).length === 0) continue;
      const solid = singleSolid(fills);
      if (!solid || (solid.opacity !== undefined && solid.opacity < 0.99)) return undefined;
      return this.colorOf(solid, current);
    }
    return { r: 1, g: 1, b: 1 };
  }

  private checkColors(layer: Layer): void {
    for (const field of ["fills", "strokes"] as const) {
      const solid = unlinkedColor(asNode(layer), field);
      if (!solid) continue;
      const hex = colorToHex(solid.color);
      const matches = this.tokens.colors[hex];
      const what = field === "fills" ? (layer.type === "TEXT" ? "Text color" : "Fill") : "Stroke";
      if (matches) {
        this.add("warning", "unlinked-token", layer, `${what} ${hex} equals ${matches[0]} but is not linked to it.`, `Use ${matches[0]} so it follows design-system changes.`, field);
      } else {
        this.add("info", "off-palette", layer, `${what} ${hex} is not one of the file's color styles or variables.`, "Use a color from the design system, or add this one as a token.", field);
      }
    }
  }
}

export interface CheckOptions {
  /**
   * Compare variable-bound paints with what their variable resolves to. Off for checks
   * that run in the same call as a build: Figma stores the resolved color a moment later.
   */
  stale?: boolean;
  /** Also work out the craft rules that are only information. */
  info?: boolean;
  /** Measure contrast with what variables are in the node's mode, instead of the stored colors. */
  resolve?: boolean;
  maxPerRule?: number;
}

/** Problems attached to the result of a tool that changed something. */
const MAX_QUICK = 10;

export interface CheckResult {
  summary: { errors: number; warnings: number; infos: number };
  issues: Issue[];
  json: Json;
}

const CRAFT_HINT = 'get_skill "polish-screen" has the order to work on the findings about spacing, corners, alignment, type and content.';

export async function checkDesign(root: SceneNode, maxIssues = 50, minSeverity: Severity = "info", options: CheckOptions = {}): Promise<CheckResult> {
  const full = minSeverity === "info";
  const checker = new Checker(root, await loadTokens(), { info: full, ...options });
  checker.run();
  if (full) {
    // Listed last, so these never push out other findings.
    const numbers = await checkNumbers(root, checker.wrongRadius);
    for (const issue of options.maxPerRule ? numbers : oncePerMessage(numbers)) checker.push(issue);
  }
  const all = checker.issues
    .filter((issue) => SEVERITY_ORDER[issue.severity] <= SEVERITY_ORDER[minSeverity])
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const count = (severity: Severity) => checker.issues.filter((issue) => issue.severity === severity).length;
  const summary = { errors: count("error"), warnings: count("warning"), infos: count("info") };
  const issues = all.slice(0, maxIssues);
  const json: Json = { root: { id: root.id, name: root.name }, nodesChecked: checker.checked, summary: full ? summary : { errors: summary.errors, warnings: summary.warnings }, issues };
  if (all.length > issues.length) {
    json.issuesOmitted = all.length - issues.length;
    json.omittedPerRule = perRule(all.slice(maxIssues));
  }
  const capped = Object.keys(checker.counts).filter((rule) => checker.counts[rule] > checker.limitOf(rule) && all.some((issue) => issue.rule === rule));
  if (capped.length) json.note = `Not every finding of these rules is listed: ${capped.map((rule) => `${rule} (${checker.limitOf(rule)} of ${checker.counts[rule]})`).join(", ")}.`;
  if (full) json.measured = measure(checker.tree);
  if (all.some((issue) => CRAFT_RULES.indexOf(issue.rule) !== -1)) json.hint = CRAFT_HINT;
  return { summary, issues, json };
}

/** Twenty menu items with the same padding are one finding. */
function oncePerMessage(issues: Issue[]): Issue[] {
  const first: Record<string, Issue> = {};
  return issues.filter((issue) => {
    const known = first[issue.message];
    if (!known) return (first[issue.message] = issue);
    known.alsoNodeIds = [...(known.alsoNodeIds || []), issue.nodeId].slice(0, MAX_ALSO);
    return false;
  });
}

function perRule(issues: Issue[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { rule } of issues) out[rule] = (out[rule] || 0) + 1;
  return out;
}

/** Errors and warnings only, compact, for attaching to build_design / update_nodes results. */
export async function quickCheck(roots: SceneNode[]): Promise<Json | undefined> {
  const issues: Issue[] = [];
  const seen: Record<string, boolean> = {};
  for (const root of roots) {
    if (seen[root.id] || root.removed) continue;
    seen[root.id] = true;
    issues.push(...(await checkDesign(root, Infinity, "warning", { stale: false })).issues);
  }
  if (issues.length === 0) return undefined;
  const listed = issues.slice(0, MAX_QUICK);
  return {
    problems: listed.map(({ severity, rule, nodeId, path, message, suggestion, alsoNodeIds }) => ({ severity, rule, nodeId, path, message, suggestion, alsoNodeIds })),
    ...(issues.length > listed.length ? { omittedPerRule: perRule(issues.slice(MAX_QUICK)) } : {}),
    hint: "Fix these with update_nodes, or run check_design for the full report.",
  };
}
