// fix_design: applying the fixes for check_design findings that have one certain
// answer. Everything else is handed back with the options, for the agent or the
// user to decide.

import type { CommandParams } from "../../src/protocol";
import { updateNodes } from "./builder";
import { checkDesign, unlinkedColor, type Issue } from "./checks";
import { isFarIn, isTooRound, matesElsewhere, nestedRadius, RADIUS_MARGIN, uniformRadius, type NestedRadius } from "./craft";
import { loadFonts } from "./fonts";
import { refreshVariables } from "./helpers";
import { instanceAround, layerPath, targetNode, walk } from "./layers";
import { CORNERS, hasBoundRadius, isCertain, NumberTokens, sentence, type NumberToken } from "./numbers";
import { Run } from "./run";
import { colorToHex, errorMessage, round, safe, type Json } from "./util";

export const FIXABLE = ["unlinked-token", "stale-variable", "unstyled-text", "text-overflow", "nested-radius", "unlinked-number"];

/** What a finding comes down to. The document stays as it is until `apply`. */
interface Fix {
  /** What changes. */
  change?: string;
  apply?: () => unknown;
  /** What is left to decide, with the options. */
  undecided?: Json[];
}

interface ColorToken {
  label: string;
  name: string;
  variable?: Variable;
  style?: PaintStyle;
}

const ROLES: Array<{ pattern: RegExp; role: "text" | "stroke" | "fill" }> = [
  { pattern: /(^|\/)(text|fg|foreground|content|on)(\/|-|$)|\/(on|text)$/i, role: "text" },
  { pattern: /(^|\/)(border|stroke|outline|divider|ring)(\/|-|$)/i, role: "stroke" },
  { pattern: /(^|\/)(bg|background|surface|canvas)(\/|-|$)/i, role: "fill" },
];

const opaque = (value: number | undefined) => value === undefined || value >= 0.99;

/** Whether a token is meant for this use, going by its scopes and its name ("text/primary" is not for borders). */
function suits(token: ColorToken, node: SceneNode, field: "fills" | "strokes"): boolean {
  const use = field === "strokes" ? "stroke" : node.type === "TEXT" ? "text" : "fill";
  const named = ROLES.filter(({ pattern }) => pattern.test(token.name))[0];
  if (named && named.role !== use) return false;
  if (!token.variable) return true;
  const scopes = token.variable.scopes as string[];
  const wanted = use === "stroke" ? ["STROKE_COLOR"] : use === "text" ? ["ALL_FILLS", "TEXT_FILL"] : ["ALL_FILLS", "FRAME_FILL", "SHAPE_FILL"];
  return scopes.indexOf("ALL_SCOPES") !== -1 || wanted.some((scope) => scopes.indexOf(scope) !== -1);
}

class Fixer {
  private styles: PaintStyle[] = [];
  private variables: Variable[] = [];
  private textStyles: TextStyle[] = [];

  async load(): Promise<void> {
    this.styles = await figma.getLocalPaintStylesAsync();
    this.variables = await figma.variables.getLocalVariablesAsync("COLOR");
    this.textStyles = await figma.getLocalTextStylesAsync();
  }

  /** Tokens that show exactly this color on this node, in the node's own mode. */
  private tokensFor(node: SceneNode, field: "fills" | "strokes", hex: string): ColorToken[] {
    const out: ColorToken[] = [];
    for (const style of this.styles) {
      const paint = style.paints.length === 1 ? style.paints[0] : undefined;
      if (paint && paint.type === "SOLID" && opaque(paint.opacity) && colorToHex(paint.color) === hex) out.push({ label: `style "${style.name}"`, name: style.name, style });
    }
    for (const variable of this.variables) {
      const value = safe(() => variable.resolveForConsumer(node).value) as RGBA | undefined;
      if (value && typeof value.r === "number" && opaque(value.a) && colorToHex({ r: value.r, g: value.g, b: value.b }) === hex) {
        out.push({ label: `variable "${variable.name}"`, name: variable.name, variable });
      }
    }
    const suitable = out.filter((token) => suits(token, node, field));
    // "accent/default" → "blue/500": screens use the semantic token, not the raw one behind it.
    const behind: Record<string, boolean> = {};
    for (const { variable } of suitable) {
      if (!variable) continue;
      for (const mode of Object.keys(variable.valuesByMode)) {
        const value = variable.valuesByMode[mode] as any;
        if (value && value.type === "VARIABLE_ALIAS") behind[value.id] = true;
      }
    }
    return suitable.filter((token) => !(token.variable && behind[token.variable.id]));
  }

  /** Links a color to its token, or says why not. */
  linkColor(node: SceneNode, field: "fills" | "strokes"): Fix {
    const paint = unlinkedColor(node, field);
    if (!paint) return {};
    const hex = colorToHex(paint.color);
    const what = `${field === "strokes" ? "Stroke" : node.type === "TEXT" ? "Text color" : "Fill"} ${hex}`;
    if (!opaque(paint.opacity)) return { undecided: [{ reason: `${what} is partly transparent, so it is not the token's color.` }] };
    const tokens = this.tokensFor(node, field, hex);
    if (!tokens.length) return { undecided: [{ reason: `${what} equals a token, but none that is meant for this use in this mode.` }] };
    if (tokens.length > 1) return { undecided: [{ reason: `${what} matches several tokens.`, options: tokens.map((token) => token.label) }] };
    const [token] = tokens;
    return {
      change: `${what} → ${token.label}`,
      apply: () => {
        const n = node as any;
        if (token.variable) {
          const variable = token.variable;
          n[field] = n[field].map((p: Paint) => (p.type === "SOLID" && p.visible !== false ? figma.variables.setBoundVariableForPaint(p, "color", variable) : p));
        } else if (field === "fills") return Run.write(n.setFillStyleIdAsync((token.style as PaintStyle).id));
        else return Run.write(n.setStrokeStyleIdAsync((token.style as PaintStyle).id));
      },
    };
  }

  linkTextStyle(node: TextNode): Fix {
    const { fontName, fontSize, lineHeight, letterSpacing, textDecoration } = node;
    // Several fonts or sizes in one text are no single style.
    if (fontName === figma.mixed || fontSize === figma.mixed || lineHeight === figma.mixed || letterSpacing === figma.mixed || textDecoration === figma.mixed) return {};
    const unit = (value: any) => (value.unit === "AUTO" ? "AUTO" : `${value.unit} ${round(value.value, 1)}`);
    // 0 px and 0 % letter spacing are the same thing.
    const spacing = (value: LetterSpacing) => (Math.abs(value.value) < 0.01 ? "0" : unit(value));
    const matches = this.textStyles.filter(
      (style) =>
        style.fontName.family === fontName.family &&
        style.fontName.style === fontName.style &&
        Math.abs(style.fontSize - fontSize) < 0.01 &&
        unit(style.lineHeight) === unit(lineHeight) &&
        spacing(style.letterSpacing) === spacing(letterSpacing) &&
        style.textCase === node.textCase &&
        // The style would take these away.
        (style.textDecoration || "NONE") === textDecoration &&
        (style.paragraphSpacing || 0) === (node.paragraphSpacing || 0) &&
        (style.paragraphIndent || 0) === (node.paragraphIndent || 0),
    );
    if (matches.length !== 1) {
      const label = `${fontName.family} ${fontName.style} ${round(fontSize)} px, line height ${unit(lineHeight)}`;
      return matches.length ? { undecided: [{ reason: `${label} matches several text styles.`, options: matches.map((style) => style.name) }] } : {};
    }
    return {
      change: `Text style "${matches[0].name}"`,
      apply: async () => {
        await loadFonts([matches[0].fontName, fontName]);
        await Run.write(node.setTextStyleIdAsync(matches[0].id));
      },
    };
  }

  growText(node: SceneNode): Fix {
    const render = (node as any).absoluteRenderBounds;
    const box = node.absoluteBoundingBox;
    if (render && box && render.width > box.width + 1) return { undecided: [{ reason: "A word is wider than the text box; make the box wider or shorten the text." }] };
    return { change: "Height now fits the text", apply: () => updateNodes([{ nodeId: node.id, props: { height: "hug" } }], () => "text-overflow") };
  }
}

/** The main component this layer belongs to. */
function componentAround(node: SceneNode): SceneNode | undefined {
  for (let up: BaseNode | null = node; up; up = up.parent) if (up.type === "COMPONENT") return up as SceneNode;
  return undefined;
}

/** Gaps, paddings and radii: linked to their token, or made to fit the corner around them. */
class NumberFixer {
  /** Layers whose radius does not fit the corner around it, so it is not worth linking as it is. */
  readonly wrongRadius: Record<string, boolean> = {};
  /** Those of them that wait for a decision. */
  private readonly open: Record<string, boolean> = {};
  /** New radii by layer. A dry run changes no layer, but has to work with them. */
  private readonly planned: Record<string, number> = {};
  private linksRadii?: boolean;

  constructor(
    private readonly root: SceneNode,
    private readonly tokens: NumberTokens | undefined,
    /** Numbers get linked in this run. */
    private readonly linking: boolean,
  ) {}

  link(node: SceneNode): Fix {
    const numbers = this.tokens && !instanceAround(node) ? this.tokens.unlinked(node, this.wrongRadius[node.id]) : [];
    const component = componentAround(node);
    const certain = numbers.filter((number) => number.certain && !(component && number.tokens[0].varies));
    const reason = ({ what, tokens, certain: fits }: (typeof numbers)[number]) =>
      tokens.length > 1
        ? `${sentence(what)} matches several tokens.`
        : fits
          ? `${sentence(what)} equals a token that has other values in other modes, so instances of "${(component as SceneNode).name}" there would change.`
          : `${sentence(what)} equals a token whose name does not say that it is for this.`;
    const fix: Fix = {
      undecided: numbers.filter((number) => certain.indexOf(number) === -1).map((number) => ({ reason: reason(number), options: number.tokens.map((token) => `variable "${token.name}"`) })),
    };
    if (!certain.length) return fix;
    fix.change = sentence(certain.map((number) => `${number.what} → variable "${number.tokens[0].name}"`).join(", "));
    fix.apply = () => {
      for (const { fields, tokens } of certain) for (const field of fields) node.setBoundVariable(field, tokens[0].variable);
    };
    return fix;
  }

  /** The rounded surface around a layer, with the radius it has when this run is done. */
  private around(node: SceneNode): NestedRadius | undefined {
    return nestedRadius(node, (outer) => (this.planned[outer.id] !== undefined ? this.planned[outer.id] : uniformRadius(outer)));
  }

  /** Whether radii in this design, or around it, were linked to variables before this run changed any. */
  private radiiAreLinked(): boolean {
    if (this.linksRadii !== undefined) return this.linksRadii;
    let linked = false;
    for (let up = this.root.parent; up; up = up.parent) linked = linked || hasBoundRadius(up as SceneNode);
    walk(this.root, (node) => {
      linked = linked || hasBoundRadius(node);
      return !linked;
    });
    return (this.linksRadii = linked);
  }

  fitRadius(node: SceneNode): Fix {
    const radius = uniformRadius(node);
    const nested = this.around(node);
    if (radius === undefined || !nested || radius <= nested.expected) return {};
    const { outer, outerRadius, inset, expected, even } = nested;
    // It is fine by now, because the corner around it changed.
    if (this.planned[outer.id] !== undefined && !isTooRound(radius, nested)) return {};
    const linked = this.radiiAreLinked();
    const place = `Radius ${round(radius)}, ${round(inset)} px inside "${outer.name}" (radius ${round(outerRadius)})`;
    const decide = (reason: string, options?: string[]): Fix => {
      this.open[node.id] = true;
      return { undecided: [{ reason, ...(options ? { options } : {}) }] };
    };
    const nearby = () =>
      (this.tokens ? this.tokens.radiiNear(node, expected, expected + RADIUS_MARGIN) : [])
        .map(({ token, value }) => `variable "${token.name}" (${value})`)
        .concat(`radius ${expected} without a variable`);

    if (node.type === "INSTANCE" || instanceAround(node)) {
      return decide(`${place}, comes from the main component.`, [`radius ${expected} in the main component`, `radius ${expected} on this instance only`]);
    }
    if (this.open[outer.id]) return decide(`${place}, depends on "${outer.name}", whose own radius needs a decision first.`);
    const mates = matesElsewhere(node, nested, (other) => this.around(other));
    if (mates.length) {
      return decide(`${place}, is one of ${mates.length + 1} layers of a kind, and the others are not all at such a corner.`, [
        `radius ${expected} on all ${mates.length + 1}`,
        `radius ${round(radius + inset)} on "${outer.name}"`,
      ]);
    }
    if (!even) {
      return decide(`${place}, is not equally far from both edges, so no single radius runs parallel.`, [
        `radius ${expected}, which follows the nearer edge`,
        `the same distance to both edges, then fix_design again`,
      ]);
    }
    if (expected < 2 || isFarIn(nested)) {
      return decide(`${place}, would have to be ${expected} to run parallel, which looks almost square.`, [`a smaller radius, up to ${Math.round(outerRadius / 2)}`, `a larger radius on "${outer.name}"`, "less space between the two"]);
    }
    if (hasBoundRadius(node)) return decide(`${place}, should be ${expected} to run parallel, but is linked to a variable.`, nearby());
    const tokens = this.tokens ? this.tokens.find(node, "radius", expected) : [];
    if (linked && !tokens.length) return decide(`${place}, should be ${expected} to run parallel, but radii here are linked to variables and none is ${expected}.`, nearby());

    this.planned[node.id] = expected;
    const fits = (token: NumberToken) => !(token.varies && componentAround(node));
    const token = isCertain(tokens, "radius") && fits(tokens[0]) && (linked || this.linking) ? tokens[0] : undefined;
    return {
      change: `Radius ${round(radius)} → ${token ? `variable "${token.name}" (${expected})` : expected}, parallel to "${outer.name}" (radius ${round(outerRadius)}, ${round(inset)} px away)`,
      apply: () => {
        // Still open if Figma refuses.
        this.open[node.id] = true;
        (node as FrameNode).cornerRadius = expected;
        if (token) for (const corner of CORNERS) node.setBoundVariable(corner, token.variable);
        this.open[node.id] = false;
      },
      undecided: tokens.length > 1 ? [{ reason: `Radius ${expected} matches several tokens.`, options: tokens.map(({ name }) => `variable "${name}"`) }] : [],
    };
  }

  /** Rounded layers right inside this one: its corner just became smaller, so theirs may be too large now. */
  inside(node: SceneNode): SceneNode[] {
    const out: SceneNode[] = [];
    walk(node, (inner) => {
      if (inner.visible === false) return false;
      const nested = inner.id === node.id ? undefined : this.around(inner);
      if (nested && nested.outer.id === node.id) out.push(inner);
    });
    return out;
  }
}

export interface FixResult {
  json: Json;
  root: SceneNode;
}

export async function fixDesign(params: CommandParams["fix_design"], beginWrite?: () => void): Promise<FixResult> {
  const root = await targetNode(params.nodeId, "a frame");
  const rules = params.rules && params.rules.length ? params.rules : FIXABLE;
  const dryRun = params.dryRun === true;
  // In layer order, so a radius comes after the one around it that it follows from. Unlinked
  // numbers come last: a radius is linked once it is right.
  const { issues } = await checkDesign(root, Infinity, "info", { maxPerRule: Infinity });
  const fixer = new Fixer();
  await fixer.load();
  const numbers = new NumberFixer(root, await NumberTokens.load(), rules.indexOf("unlinked-number") !== -1);
  for (const issue of issues) if (issue.rule === "nested-radius") for (const id of [issue.nodeId, ...(issue.alsoNodeIds || [])]) numbers.wrongRadius[id] = true;

  const plan = (issue: Issue, node: SceneNode): Fix => {
    switch (issue.rule) {
      case "unlinked-token":
        return fixer.linkColor(node, (issue.field || "fills") as "fills" | "strokes");
      case "stale-variable":
        return { change: "Colors refreshed for this frame's variable mode", apply: () => refreshVariables(node) };
      case "unstyled-text":
        return fixer.linkTextStyle(node as TextNode);
      case "text-overflow":
        return fixer.growText(node);
      case "nested-radius":
        return numbers.fitRadius(node);
      default:
        return numbers.link(node);
    }
  };

  const fixed: Json[] = [];
  const undecided: Json[] = [];
  const describe = (issue: Issue): Json => ({ rule: issue.rule, nodeId: issue.nodeId, path: issue.path });
  const seen: Record<string, boolean> = {};
  // Correcting a radius can add layers to the list.
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i];
    if (FIXABLE.indexOf(issue.rule) === -1) {
      if (issue.severity !== "info") undecided.push({ ...describe(issue), reason: issue.message, suggestion: issue.suggestion });
      continue;
    }
    const key = `${issue.rule}|${issue.nodeId}|${issue.rule === "unlinked-token" ? issue.field : ""}`;
    if (rules.indexOf(issue.rule) === -1 || seen[key]) continue;
    seen[key] = true;
    const node = (await figma.getNodeByIdAsync(issue.nodeId)) as SceneNode | null;
    if (!node) continue;

    let fix: Fix;
    try {
      fix = plan(issue, node);
    } catch (err) {
      fix = { undecided: [{ reason: errorMessage(err) }] };
    }
    if (fix.apply && !dryRun) {
      // Outside the catch: a deadline that has passed or a failed undo boundary ends the whole run.
      beginWrite?.();
      try {
        await fix.apply();
      } catch (err) {
        fix = { undecided: [{ reason: `${errorMessage(err)} (while applying: ${fix.change}; part of it may be done)` }] };
      }
    }
    if (fix.change) fixed.push({ ...describe(issue), change: fix.change });
    for (const question of fix.undecided || []) undecided.push({ ...describe(issue), ...question });

    if (issue.rule !== "nested-radius") continue;
    if (fix.change) {
      const inside = numbers.inside(node);
      for (const inner of inside) numbers.wrongRadius[inner.id] = true;
      issues.splice(i + 1, 0, ...inside.map((inner) => ({ ...issue, nodeId: inner.id, name: inner.name, path: layerPath(inner, root) })));
    } else if (!fix.undecided) {
      // Nothing wrong with this radius any more, so it can be linked.
      delete numbers.wrongRadius[node.id];
      issues.push({ ...issue, rule: "unlinked-number" });
    }
  }

  const json: Json = { ...(dryRun ? { dryRun: true } : {}), root: { id: root.id, name: root.name }, fixed: fixed.length, fixes: fixed.slice(0, 100) };
  if (fixed.length > 100) json.fixesOmitted = fixed.length - 100;
  if (undecided.length) {
    json.needsDecision = undecided.slice(0, 40);
    if (undecided.length > 40) json.needsDecisionOmitted = undecided.length - 40;
  }
  return { json, root };
}
