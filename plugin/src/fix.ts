// fix_design: applying the fixes for check_design findings that have one certain
// answer. Everything else is handed back with the options, for the agent or the
// user to decide.

import type { CommandParams } from "../../src/protocol";
import { updateNodes } from "./builder";
import { checkDesign, unlinkedColor, type Issue } from "./checks";
import { loadFonts } from "./fonts";
import { refreshVariables } from "./helpers";
import { targetNode } from "./layers";
import { colorToHex, errorMessage, round, safe, type Json } from "./util";

export const FIXABLE = ["unlinked-token", "stale-variable", "unstyled-text", "text-overflow"];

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

  /** Links a color to its token. Returns what was done, or why not. */
  async linkColor(node: SceneNode, field: "fills" | "strokes", dryRun: boolean): Promise<{ done?: string; undecided?: Json }> {
    const paint = unlinkedColor(node, field);
    if (!paint) return {};
    const hex = colorToHex(paint.color);
    const what = `${field === "strokes" ? "Stroke" : node.type === "TEXT" ? "Text color" : "Fill"} ${hex}`;
    if (!opaque(paint.opacity)) return { undecided: { reason: `${what} is partly transparent, so it is not the token's color.` } };
    const tokens = this.tokensFor(node, field, hex);
    if (!tokens.length) return { undecided: { reason: `${what} equals a token, but none that is meant for this use in this mode.` } };
    if (tokens.length > 1) return { undecided: { reason: `${what} matches several tokens.`, options: tokens.map((token) => token.label) } };
    const [token] = tokens;
    if (!dryRun) {
      const n = node as any;
      if (token.variable) {
        const variable = token.variable;
        n[field] = n[field].map((p: Paint) => (p.type === "SOLID" && p.visible !== false ? figma.variables.setBoundVariableForPaint(p, "color", variable) : p));
      } else if (field === "fills") await n.setFillStyleIdAsync((token.style as PaintStyle).id);
      else await n.setStrokeStyleIdAsync((token.style as PaintStyle).id);
    }
    return { done: `${what} → ${token.label}` };
  }

  async linkTextStyle(node: TextNode, dryRun: boolean): Promise<{ done?: string; reason?: string; options?: string[] }> {
    const { fontName, fontSize, lineHeight, letterSpacing } = node;
    if (fontName === figma.mixed || fontSize === figma.mixed || lineHeight === figma.mixed || letterSpacing === figma.mixed) return { reason: "Mixes several fonts or sizes in one text." };
    const unit = (value: any) => (value.unit === "AUTO" ? "AUTO" : `${value.unit} ${round(value.value, 1)}`);
    // 0 px and 0 % letter spacing are the same thing.
    const spacing = (value: LetterSpacing) => (Math.abs(value.value) < 0.01 ? "0" : unit(value));
    const matches = this.textStyles.filter(
      (style) =>
        style.fontName.family === fontName.family &&
        style.fontName.style === fontName.style &&
        Math.abs(style.fontSize - fontSize) < 0.01 &&
        unit(style.lineHeight) === unit(lineHeight) &&
        spacing(style.letterSpacing) === spacing(letterSpacing),
    );
    if (matches.length !== 1) {
      const label = `${fontName.family} ${fontName.style} ${round(fontSize)} px, line height ${unit(lineHeight)}`;
      return matches.length ? { reason: `${label} matches several text styles.`, options: matches.map((style) => style.name) } : { reason: `No text style is exactly ${label}.` };
    }
    if (!dryRun) {
      await loadFonts([matches[0].fontName, fontName]);
      await node.setTextStyleIdAsync(matches[0].id);
    }
    return { done: `Text style "${matches[0].name}"` };
  }
}

export interface FixResult {
  json: Json;
  root: SceneNode;
}

export async function fixDesign(params: CommandParams["fix_design"]): Promise<FixResult> {
  const root = await targetNode(params.nodeId, "a frame");
  const rules = params.rules && params.rules.length ? params.rules : FIXABLE;
  const dryRun = params.dryRun === true;
  const { issues } = await checkDesign(root, Infinity, "info", { maxPerRule: Infinity });
  const fixer = new Fixer();
  await fixer.load();

  const fixed: Json[] = [];
  const undecided: Json[] = [];
  const describe = (issue: Issue): Json => ({ rule: issue.rule, nodeId: issue.nodeId, path: issue.path });
  const seen: Record<string, boolean> = {};
  for (const issue of issues) {
    if (FIXABLE.indexOf(issue.rule) === -1) {
      if (issue.severity !== "info") undecided.push({ ...describe(issue), reason: issue.message, suggestion: issue.suggestion });
      continue;
    }
    const key = `${issue.rule}|${issue.nodeId}|${issue.field}`;
    if (rules.indexOf(issue.rule) === -1 || seen[key]) continue;
    seen[key] = true;
    const node = (await figma.getNodeByIdAsync(issue.nodeId)) as SceneNode;
    try {
      if (issue.rule === "unlinked-token") {
        const result = await fixer.linkColor(node, issue.field || "fills", dryRun);
        if (result.done) fixed.push({ ...describe(issue), change: result.done });
        if (result.undecided) undecided.push({ ...describe(issue), ...result.undecided });
      } else if (issue.rule === "stale-variable") {
        if (!dryRun) await refreshVariables(node);
        fixed.push({ ...describe(issue), change: "Colors refreshed for this frame's variable mode" });
      } else if (issue.rule === "unstyled-text") {
        const result = await fixer.linkTextStyle(node as TextNode, dryRun);
        if (result.done) fixed.push({ ...describe(issue), change: result.done });
        else if (result.options) undecided.push({ ...describe(issue), reason: result.reason, options: result.options });
      } else {
        const render = (node as any).absoluteRenderBounds;
        const box = node.absoluteBoundingBox;
        if (render && box && render.width > box.width + 1) {
          undecided.push({ ...describe(issue), reason: "A word is wider than the text box; make the box wider or shorten the text." });
          continue;
        }
        if (!dryRun) await updateNodes([{ nodeId: node.id, props: { height: "hug" } }], () => "text-overflow");
        fixed.push({ ...describe(issue), change: "Height now fits the text" });
      }
    } catch (err) {
      undecided.push({ ...describe(issue), reason: errorMessage(err) });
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
