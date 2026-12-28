// define_tokens: creating and updating variables and styles from one spec, and
// get_tokens: reading them back in a form export_tokens can write to a file.
//
// Everything is matched by name, so running the same spec again changes nothing.

import type { CommandParams } from "../../src/protocol";
import { isItalicStyle, loadFonts, resolveFont, weightOfStyle, checkWeight } from "./fonts";
import { parseColor, shadowEffect, solid, SHADOW_KEYS, type RGBAColor, type ShadowSpec } from "./paint";
import { serializeEffect, serializePaints, serializeTextCase } from "./serialize";
import { colorToHex, errorMessage, similarNames, type Json } from "./util";
import { boolean, checkKeys, fail, isObject, letterSpacing, lineHeight, number, string } from "./validate";

type TokenType = VariableResolvedDataType;
type RawValue = RGBAColor | number | string | boolean;
type ValuePlan = { alias: string; path: string } | { value: RawValue; type: TokenType };

interface VariablePlan {
  path: string;
  name: string;
  collection: CollectionPlan;
  /** By mode name; "*" is the value for every mode that has none of its own. */
  values: Record<string, ValuePlan>;
  type?: TokenType;
  scopes?: VariableScope[];
  codeSyntax?: Record<string, string>;
  description?: string;
  variable?: Variable;
}

interface CollectionPlan {
  path: string;
  name: string;
  modes?: string[];
  existing?: VariableCollection;
  variables: VariablePlan[];
}

const TYPES: Record<string, TokenType> = { color: "COLOR", number: "FLOAT", string: "STRING", boolean: "BOOLEAN" };
const PLATFORMS: Record<string, CodeSyntaxPlatform> = { web: "WEB", android: "ANDROID", ios: "iOS" };
const SCOPES: Record<string, string[]> = {
  COLOR: ["ALL_SCOPES", "ALL_FILLS", "FRAME_FILL", "SHAPE_FILL", "TEXT_FILL", "STROKE_COLOR", "EFFECT_COLOR"],
  FLOAT: [
    "ALL_SCOPES", "CORNER_RADIUS", "WIDTH_HEIGHT", "GAP", "STROKE_FLOAT", "EFFECT_FLOAT", "OPACITY", "FONT_WEIGHT", "FONT_SIZE",
    "LINE_HEIGHT", "LETTER_SPACING", "PARAGRAPH_SPACING", "PARAGRAPH_INDENT",
  ],
  STRING: ["ALL_SCOPES", "TEXT_CONTENT", "FONT_FAMILY", "FONT_STYLE"],
  BOOLEAN: ["ALL_SCOPES"],
};
const VARIABLE_KEYS = ["value", "type", "scopes", "codeSyntax", "description"];
const TEXT_STYLE_KEYS = ["font", "weight", "italic", "size", "lineHeight", "letterSpacing", "description"];

const typeLabel = (type: TokenType) => Object.keys(TYPES).filter((key) => TYPES[key] === type)[0];

// -------------------------------------------------------------- planning

function planValue(value: unknown, path: string, type: TokenType | undefined): ValuePlan {
  if (typeof value === "number") return { value: number(value, path), type: "FLOAT" };
  if (typeof value === "boolean") return { value, type: "BOOLEAN" };
  if (isObject(value) && "variable" in value) {
    checkKeys(value, ["variable"], path, "an alias");
    return { alias: string(value.variable, `${path}.variable`), path };
  }
  if (typeof value === "string") {
    const reference = /^\{(.+)\}$/.exec(value.trim());
    if (reference) return { alias: reference[1].trim(), path };
    if (type === "STRING") return { value, type };
    try {
      return { value: parseColor(value), type: "COLOR" };
    } catch (_) {
      // Explained below, with the other things a string can be.
    }
  }
  fail(path, `${JSON.stringify(value)} is not a token value. Use a color "#0969DA", a number, true/false, an alias "{blue/500}", or { "value": "Inter", "type": "string" } for text`);
}

function planVariable(name: string, spec: unknown, collection: CollectionPlan): VariablePlan {
  const path = `${collection.path}.variables[${JSON.stringify(name)}]`;
  if (/[.{}]/.test(name)) fail(path, 'names cannot contain ".", "{" or "}"; group with slashes, e.g. "space/1-5"');
  const plan: VariablePlan = { path, name, collection, values: {} };
  const modes = collection.modes || (collection.existing ? collection.existing.modes.map((mode) => mode.name) : []);
  const byMode = (value: unknown) => isObject(value) && Object.keys(value).length > 0 && Object.keys(value).every((key) => modes.indexOf(key) !== -1);

  let value = spec;
  let at = path;
  if (isObject(spec) && !byMode(spec) && !("variable" in spec)) {
    if (!("value" in spec)) {
      fail(path, `must be a value, one value per mode (${modes.map((mode) => JSON.stringify(mode)).join(", ") || "this collection has no named modes"}), or { "value": …, "scopes": … }. Got keys: ${Object.keys(spec).join(", ")}`);
    }
    checkKeys(spec, VARIABLE_KEYS, path, "a variable");
    value = spec.value;
    at = `${path}.value`;
    if (spec.type !== undefined) {
      if (!TYPES[spec.type]) fail(`${path}.type`, `must be one of ${Object.keys(TYPES).join(", ")}`);
      plan.type = TYPES[spec.type];
    }
    if (spec.description !== undefined) plan.description = string(spec.description, `${path}.description`);
    if (spec.codeSyntax !== undefined) {
      if (!isObject(spec.codeSyntax)) fail(`${path}.codeSyntax`, 'must be an object such as { "web": "var(--bg-surface)" }');
      checkKeys(spec.codeSyntax, Object.keys(PLATFORMS), `${path}.codeSyntax`, "codeSyntax");
      for (const platform of Object.keys(spec.codeSyntax)) string(spec.codeSyntax[platform], `${path}.codeSyntax.${platform}`);
      plan.codeSyntax = spec.codeSyntax;
    }
    if (spec.scopes !== undefined) {
      if (!Array.isArray(spec.scopes)) fail(`${path}.scopes`, 'must be a list such as ["TEXT_FILL"]');
      plan.scopes = spec.scopes.map((scope: unknown) => String(scope).toUpperCase()) as VariableScope[];
    }
  }
  if (byMode(value)) {
    for (const mode of Object.keys(value as Json)) plan.values[mode] = planValue((value as Json)[mode], `${at}.${mode}`, plan.type);
  } else {
    plan.values["*"] = planValue(value, at, plan.type);
  }
  return plan;
}

function planCollections(specs: unknown, existing: VariableCollection[], variables: Variable[]): CollectionPlan[] {
  if (specs === undefined) return [];
  if (!Array.isArray(specs)) fail("collections", 'must be a list such as [{ "name": "Primitives", "variables": { "blue/500": "#0969DA" } }]');
  const seen: Record<string, boolean> = {};
  return specs.map((spec: unknown, i: number) => {
    const path = `collections[${i}]`;
    if (!isObject(spec)) fail(path, "must be an object with a name and variables");
    checkKeys(spec, ["name", "modes", "variables"], path, "a collection");
    const name = string(spec.name, `${path}.name`);
    if (seen[name]) fail(`${path}.name`, `"${name}" is listed twice`);
    seen[name] = true;
    const matches = existing.filter((collection) => collection.name === name);
    if (matches.length > 1) fail(`${path}.name`, `this file has ${matches.length} collections named "${name}"; rename one first`);
    const plan: CollectionPlan = { path, name, existing: matches[0], variables: [] };
    if (spec.modes !== undefined) {
      if (!Array.isArray(spec.modes) || spec.modes.length === 0) fail(`${path}.modes`, 'must be a list such as ["Light", "Dark"]');
      plan.modes = spec.modes.map((mode: unknown, m: number) => string(mode, `${path}.modes[${m}]`));
    }
    if (spec.variables !== undefined) {
      if (!isObject(spec.variables)) fail(`${path}.variables`, 'must be an object such as { "blue/500": "#0969DA" }');
      for (const key of Object.keys(spec.variables)) {
        const variable = planVariable(key, spec.variables[key], plan);
        const current = plan.existing && variables.filter((v) => v.name === key && v.variableCollectionId === (plan.existing as VariableCollection).id)[0];
        if (current) variable.variable = current;
        plan.variables.push(variable);
      }
    }
    return plan;
  });
}

/** Finds what aliases point at: a variable of this spec first, otherwise one already in the file. */
class References {
  private readonly planned: VariablePlan[] = [];
  private readonly collectionNames: Record<string, string> = {};

  constructor(
    plans: CollectionPlan[],
    private readonly existing: Variable[],
    collections: VariableCollection[],
  ) {
    for (const plan of plans) this.planned.push(...plan.variables);
    for (const collection of collections) this.collectionNames[collection.id] = collection.name;
  }

  find(ref: string, path: string, self?: VariablePlan): VariablePlan | Variable {
    // "{blue.500}" is how token files write "blue/500".
    for (const name of [ref, ref.replace(/\./g, "/")]) {
      const planned = this.planned.filter((plan) => plan !== self && (plan.name === name || `${plan.collection.name}/${plan.name}` === name));
      if (planned.length > 1) fail(path, `"${ref}" is in several collections: ${planned.map((p) => `${p.collection.name}/${p.name}`).join(", ")}. Write the collection too`);
      if (planned.length === 1) return planned[0];
      const taken = this.planned.map((plan) => plan.variable && plan.variable.id);
      const local = this.existing.filter(
        (v) => taken.indexOf(v.id) === -1 && (v.name === name || v.id === name || `${this.collectionNames[v.variableCollectionId]}/${v.name}` === name),
      );
      if (local.length > 1) fail(path, `"${ref}" is in several collections: ${local.map((v) => `${this.collectionNames[v.variableCollectionId]}/${v.name}`).join(", ")}. Write the collection too`);
      if (local.length === 1) return local[0];
    }
    const names = this.planned.map((plan) => plan.name).concat(this.existing.map((v) => v.name));
    const similar = similarNames(ref, names);
    fail(path, `there is no variable "${ref}" in this spec or this file.` + (similar.length ? ` Similar: ${similar.map((s) => JSON.stringify(s)).join(", ")}` : ""));
  }

  typeOf(plan: VariablePlan, trail: VariablePlan[] = []): TokenType {
    if (trail.indexOf(plan) !== -1) fail(plan.path, `its aliases go in a circle: ${trail.concat(plan).map((p) => p.name).join(" → ")}`);
    let type = plan.type;
    for (const mode of Object.keys(plan.values)) {
      const value = plan.values[mode];
      let own: TokenType;
      if ("alias" in value) {
        const target = this.find(value.alias, value.path, plan);
        own = "values" in target ? this.typeOf(target as VariablePlan, trail.concat(plan)) : (target as Variable).resolvedType;
      } else own = value.type;
      if (type && own !== type) fail(plan.path, `mixes types: it is a ${typeLabel(type)} token, but ${mode === "*" ? "its value" : `"${mode}"`} is a ${typeLabel(own)}`);
      type = own;
    }
    plan.type = type as TokenType;
    if (plan.variable && plan.variable.resolvedType !== plan.type) {
      fail(plan.path, `already exists as a ${typeLabel(plan.variable.resolvedType)} variable, and Figma cannot change a variable's type. Use another name, or ask the user to delete the old one`);
    }
    for (const scope of plan.scopes || []) {
      if ((SCOPES[plan.type] || []).indexOf(scope) === -1) fail(`${plan.path}.scopes`, `"${scope}" does not apply to ${typeLabel(plan.type)} tokens. Options: ${(SCOPES[plan.type] || []).join(", ")}`);
    }
    return plan.type;
  }
}

// ------------------------------------------------------------- comparing

const near = (a: number, b: number, tolerance = 0.0001) => Math.abs(a - b) <= tolerance;

function sameValue(a: any, b: any): boolean {
  if (a && b && typeof a === "object" && typeof b === "object") {
    if (a.type === "VARIABLE_ALIAS" || b.type === "VARIABLE_ALIAS") return a.type === b.type && a.id === b.id;
    const alpha = (c: any) => (c.a === undefined ? 1 : c.a);
    return near(a.r, b.r, 0.002) && near(a.g, b.g, 0.002) && near(a.b, b.b, 0.002) && near(alpha(a), alpha(b), 0.002);
  }
  return typeof a === "number" && typeof b === "number" ? near(a, b) : a === b;
}

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => a.length === b.length && a.every((item) => b.indexOf(item) !== -1);

interface Report {
  created: string[];
  updated: Array<{ name: string; changed: string[] }>;
  unchanged: number;
}
const newReport = (): Report => ({ created: [], updated: [], unchanged: 0 });
const note = (report: Report, name: string, changed: string[]) => {
  if (changed.length) report.updated.push({ name, changed });
  else report.unchanged++;
};

// -------------------------------------------------------------- applying

/** Gives a collection the modes the spec names. Plans that allow fewer modes keep what they can. */
function applyModes(plan: CollectionPlan, collection: VariableCollection, isNew: boolean, skipped: Json[]): boolean {
  let changed = false;
  for (const name of plan.modes || []) {
    if (collection.modes.some((mode) => mode.name === name)) continue;
    const only = collection.modes.length === 1 ? collection.modes[0] : undefined;
    // Figma starts every collection with one mode, called "Mode 1" (or translated).
    const untouched = only && (plan.modes || []).indexOf(only.name) === -1 && (isNew || /^\S+ 1$/.test(only.name));
    if (only && untouched) {
      collection.renameMode(only.modeId, name);
      changed = true;
      continue;
    }
    try {
      collection.addMode(name);
      changed = true;
    } catch (err) {
      const message = errorMessage(err);
      if (!/limited to/i.test(message)) throw err;
      skipped.push({ collection: plan.name, mode: name, reason: message.replace(/^in \w+: /, "") });
    }
  }
  return changed;
}

async function applyCollections(plans: CollectionPlan[], references: References, dryRun: boolean): Promise<Json> {
  const skipped: Json[] = [];
  const reports: Json[] = [];
  const isNew: Record<string, boolean> = {};

  // Every variable has to exist before aliases can point at it.
  for (const plan of plans) {
    if (dryRun) continue;
    let collection = plan.existing;
    if (!collection) {
      collection = figma.variables.createVariableCollection(plan.name);
      isNew[plan.name] = true;
      plan.existing = collection;
    }
    if (applyModes(plan, collection, isNew[plan.name] === true, skipped)) plan.existing = (await figma.variables.getVariableCollectionByIdAsync(collection.id)) || collection;
  }
  const fresh: VariablePlan[] = [];
  for (const plan of plans) {
    for (const item of plan.variables) {
      if (item.variable) continue;
      fresh.push(item);
      if (!dryRun) item.variable = figma.variables.createVariable(item.name, plan.existing as VariableCollection, item.type as TokenType);
    }
  }

  const resolve = (value: ValuePlan, item: VariablePlan): VariableValue | undefined => {
    if (!("alias" in value)) return value.value as VariableValue;
    const target = references.find(value.alias, value.path, item);
    const variable = "values" in target ? (target as VariablePlan).variable : (target as Variable);
    // Only in a dry run: the target does not exist yet.
    return variable ? { type: "VARIABLE_ALIAS", id: variable.id } : undefined;
  };

  for (const plan of plans) {
    const report = newReport();
    const modes = plan.existing ? plan.existing.modes : [];
    for (const item of plan.variables) {
      const created = fresh.indexOf(item) !== -1;
      const variable = item.variable;
      const changed: string[] = [];
      if (!variable) {
        report.created.push(item.name);
        continue;
      }
      const given = Object.keys(item.values);
      for (const mode of modes) {
        const own = item.values[mode.name] || item.values["*"] || (created ? item.values[given[0]] : undefined);
        if (!own) continue;
        const value = resolve(own, item);
        if (value !== undefined && sameValue(variable.valuesByMode[mode.modeId], value)) continue;
        changed.push(modes.length > 1 ? mode.name : "value");
        if (!dryRun && value !== undefined) variable.setValueForMode(mode.modeId, value);
      }
      if (item.scopes && !sameList(variable.scopes, item.scopes)) {
        changed.push("scopes");
        if (!dryRun) variable.scopes = item.scopes;
      }
      if (item.description !== undefined && variable.description !== item.description) {
        changed.push("description");
        if (!dryRun) variable.description = item.description;
      }
      for (const platform of Object.keys(item.codeSyntax || {})) {
        const wanted = (item.codeSyntax as Record<string, string>)[platform];
        if ((variable.codeSyntax || {})[PLATFORMS[platform]] === wanted) continue;
        changed.push(`codeSyntax.${platform}`);
        if (!dryRun) variable.setVariableCodeSyntax(PLATFORMS[platform], wanted);
      }
      if (created) report.created.push(item.name);
      else note(report, item.name, changed);
    }
    const missing = plan.existing ? (plan.modes || []).filter((mode) => !modes.some((m) => m.name === mode)) : [];
    reports.push({
      name: plan.name,
      id: plan.existing ? plan.existing.id : undefined,
      status: !plan.existing || isNew[plan.name] ? "created" : "existing",
      modes: modes.length ? modes.map((mode) => mode.name) : plan.modes,
      ...(dryRun && missing.length ? { modesToAdd: missing } : {}),
      ...report,
    });
  }
  return { collections: reports, ...(skipped.length ? { skippedModes: skipped } : {}) };
}

function namedSpecs(specs: unknown, key: string): Array<{ name: string; spec: any; path: string }> {
  if (specs === undefined) return [];
  if (!isObject(specs)) fail(key, "must be an object of style name → definition");
  return Object.keys(specs).map((name) => ({ name, spec: specs[name], path: `${key}[${JSON.stringify(name)}]` }));
}

function existingStyle<T extends BaseStyle>(styles: T[], name: string, path: string): T | undefined {
  const matches = styles.filter((style) => style.name === name);
  if (matches.length > 1) fail(path, `this file has ${matches.length} styles named "${name}"; rename one first`);
  return matches[0];
}

async function applyTextStyles(specs: unknown, dryRun: boolean): Promise<Report> {
  const report = newReport();
  const current = await figma.getLocalTextStylesAsync();
  const items = [];
  // Look at everything before changing anything.
  for (const { name, spec, path } of namedSpecs(specs, "textStyles")) {
    if (!isObject(spec)) fail(path, 'must be an object such as { "weight": 600, "size": 28, "lineHeight": 36 }');
    checkKeys(spec, TEXT_STYLE_KEYS, path, "a text style");
    const style = existingStyle(current, name, path);
    if (!style && spec.size === undefined) fail(path, 'a new text style needs a "size"');
    const problem = checkWeight(spec.weight);
    if (problem) fail(`${path}.weight`, problem);
    const old = style && style.fontName;
    let font: FontName | undefined;
    if (!style || spec.font !== undefined || spec.weight !== undefined || spec.italic !== undefined) {
      const oldWeight = old && weightOfStyle(old.style);
      try {
        font = await resolveFont({
          family: spec.font !== undefined ? string(spec.font, `${path}.font`) : old && old.family,
          weight: spec.weight !== undefined ? spec.weight : old && (oldWeight !== undefined ? oldWeight : old.style),
          italic: spec.italic !== undefined ? boolean(spec.italic, `${path}.italic`) : !!old && isItalicStyle(old.style),
        });
      } catch (err) {
        fail(path, errorMessage(err));
      }
    }
    items.push({
      name,
      style,
      font,
      size: spec.size !== undefined ? number(spec.size, `${path}.size`, 1, 1000) : undefined,
      lineHeight: spec.lineHeight !== undefined ? lineHeight(spec.lineHeight, `${path}.lineHeight`) : undefined,
      letterSpacing: spec.letterSpacing !== undefined ? letterSpacing(spec.letterSpacing, `${path}.letterSpacing`) : undefined,
      description: spec.description !== undefined ? string(spec.description, `${path}.description`) : undefined,
    });
  }
  // Both the font a style has and the one it gets, so every change below is allowed.
  const fonts: FontName[] = [];
  for (const item of items) {
    if (item.font) fonts.push(item.font);
    if (item.style) fonts.push(item.style.fontName);
  }
  // In a dry run too: a font that cannot be loaded has to show up before the first write.
  if (items.some((item) => !item.style)) fonts.push({ family: "Inter", style: "Regular" });
  await loadFonts(fonts);

  const sameUnit = (a: any, b: any) => a.unit === b.unit && (a.value === undefined || near(a.value, b.value, 0.01));
  for (const item of items) {
    if (!item.style && dryRun) {
      report.created.push(item.name);
      continue;
    }
    const style = item.style || figma.createTextStyle();
    if (!item.style) style.name = item.name;
    const changed: string[] = [];
    const change = (what: string, differs: boolean, apply: () => void) => {
      if (!differs) return;
      changed.push(what);
      if (!dryRun) apply();
    };
    const { font, size } = item;
    if (font) change("font", font.family !== style.fontName.family || font.style !== style.fontName.style, () => (style.fontName = font));
    if (size !== undefined) change("size", !near(style.fontSize, size, 0.01), () => (style.fontSize = size));
    if (item.lineHeight) change("lineHeight", !sameUnit(item.lineHeight, style.lineHeight), () => (style.lineHeight = item.lineHeight as LineHeight));
    if (item.letterSpacing) change("letterSpacing", !sameUnit(item.letterSpacing, style.letterSpacing), () => (style.letterSpacing = item.letterSpacing as LetterSpacing));
    if (item.description !== undefined) change("description", style.description !== item.description, () => (style.description = item.description as string));
    if (!item.style) report.created.push(item.name);
    else note(report, item.name, changed);
  }
  return report;
}

async function applyPaintStyles(specs: unknown, references: References, dryRun: boolean): Promise<Report> {
  const report = newReport();
  const current = await figma.getLocalPaintStylesAsync();
  for (const { name, spec, path } of namedSpecs(specs, "paintStyles")) {
    const style = existingStyle(current, name, path);
    const value = planValue(spec, path, undefined);
    let paint: SolidPaint | undefined;
    if ("alias" in value) {
      const target = references.find(value.alias, path);
      const variable = "values" in target ? (target as VariablePlan).variable : (target as Variable);
      const type = "values" in target ? (target as VariablePlan).type : (target as Variable).resolvedType;
      if (type !== "COLOR") fail(path, `"${value.alias}" is not a color variable`);
      if (variable) paint = figma.variables.setBoundVariableForPaint(solid(parseColor("#000000")), "color", variable);
    } else if (value.type === "COLOR") paint = solid(value.value as RGBAColor);
    else fail(path, 'must be a color such as "#0969DA" or an alias such as "{accent/default}"');

    const now = style && style.paints.length === 1 && style.paints[0].type === "SOLID" ? (style.paints[0] as SolidPaint) : undefined;
    const bound = (p: SolidPaint) => (p.boundVariables && p.boundVariables.color ? p.boundVariables.color.id : undefined);
    const same =
      now && paint && bound(now) === bound(paint) && (bound(now) !== undefined || sameValue({ ...now.color, a: now.opacity }, { ...paint.color, a: paint.opacity }));
    if (style) note(report, name, same ? [] : ["color"]);
    else report.created.push(name);
    if (same || dryRun || !paint) continue;
    const target = style || figma.createPaintStyle();
    target.name = name;
    target.paints = [paint];
  }
  return report;
}

async function applyEffectStyles(specs: unknown, dryRun: boolean): Promise<Report> {
  const report = newReport();
  const current = await figma.getLocalEffectStylesAsync();
  for (const { name, spec, path } of namedSpecs(specs, "effectStyles")) {
    const style = existingStyle(current, name, path);
    const list: unknown[] = Array.isArray(spec) ? spec : [spec];
    const effects = list.map((shadow, i) => {
      const at = Array.isArray(spec) ? `${path}[${i}]` : path;
      if (!isObject(shadow)) fail(at, 'must be a shadow such as { "y": 4, "blur": 12, "color": "#0000001F" }, or a list of them');
      checkKeys(shadow, SHADOW_KEYS, at, "a shadow");
      for (const key of ["x", "y", "blur", "spread"]) if (shadow[key] !== undefined) number(shadow[key], `${at}.${key}`);
      try {
        return shadowEffect(shadow as ShadowSpec);
      } catch (err) {
        fail(`${at}.color`, errorMessage(err));
      }
    });
    const same = style && JSON.stringify(style.effects.map(serializeEffect)) === JSON.stringify(effects.map(serializeEffect));
    if (style) note(report, name, same ? [] : ["effects"]);
    else report.created.push(name);
    if (same || dryRun) continue;
    const target = style || figma.createEffectStyle();
    target.name = name;
    target.effects = effects;
  }
  return report;
}

/**
 * Goes through the whole spec without writing first. Styles are applied after
 * variables, so a mistake in one would otherwise only show once those changed.
 */
export async function defineTokens(params: CommandParams["define_tokens"], beginWrite: () => void = () => {}): Promise<Json> {
  const plan = await applyTokens(params, true);
  if (params.dryRun) return plan;
  const reports = [...(plan.collections as unknown[]), plan.textStyles, plan.paintStyles, plan.effectStyles]
    .filter(Boolean) as Array<Report & { status?: string; modesToAdd?: string[] }>;
  if (!reports.some((report) => report.status === "created" || report.modesToAdd || report.created.length || report.updated.length)) {
    delete plan.dryRun;
    return plan;
  }
  beginWrite();
  return applyTokens(params, false);
}

async function applyTokens(params: CommandParams["define_tokens"], dryRun: boolean): Promise<Json> {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const variables = await figma.variables.getLocalVariablesAsync();
  const plans = planCollections(params.collections, collections, variables);
  const references = new References(plans, variables, collections);
  for (const plan of plans) for (const variable of plan.variables) references.typeOf(variable);

  const out: Json = dryRun ? { dryRun: true } : {};
  Object.assign(out, await applyCollections(plans, references, dryRun));
  if (params.textStyles !== undefined) out.textStyles = await applyTextStyles(params.textStyles, dryRun);
  if (params.paintStyles !== undefined) out.paintStyles = await applyPaintStyles(params.paintStyles, references, dryRun);
  if (params.effectStyles !== undefined) out.effectStyles = await applyEffectStyles(params.effectStyles, dryRun);
  if (out.skippedModes) {
    out.note = "This Figma plan does not allow more modes in a collection, so the skipped modes and their values were left out. Tell the user; the rest was applied.";
  }
  return out;
}

// --------------------------------------------------------------- reading

/** Variables and styles with names instead of ids, for writing them to a file. */
export async function getTokens(): Promise<Json> {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const variables = await figma.variables.getLocalVariablesAsync();
  const collectionOf: Record<string, string> = {};
  for (const collection of collections) collectionOf[collection.id] = collection.name;
  const label = async (id: string) => {
    const variable = variables.filter((v) => v.id === id)[0] || (await figma.variables.getVariableByIdAsync(id));
    return variable ? { name: variable.name, collection: collectionOf[variable.variableCollectionId] } : undefined;
  };

  const out: Json[] = [];
  for (const collection of collections) {
    const items: Json[] = [];
    for (const variable of variables.filter((v) => v.variableCollectionId === collection.id)) {
      const values: Json = {};
      for (const mode of collection.modes) {
        const value = variable.valuesByMode[mode.modeId] as any;
        if (value === undefined) continue;
        if (value && value.type === "VARIABLE_ALIAS") values[mode.name] = { alias: await label(value.id) };
        else values[mode.name] = value && typeof value.r === "number" ? colorToHex(value) : value;
      }
      items.push({
        name: variable.name,
        type: variable.resolvedType,
        description: variable.description || undefined,
        scopes: variable.scopes,
        webSyntax: (variable.codeSyntax || {}).WEB,
        values,
      });
    }
    const first = collection.modes.filter((mode) => mode.modeId === collection.defaultModeId)[0] || collection.modes[0];
    out.push({ name: collection.name, defaultMode: first.name, modes: collection.modes.map((mode) => mode.name), variables: items });
  }

  const paintStyles: Json[] = [];
  for (const style of await figma.getLocalPaintStylesAsync()) {
    const paint = style.paints[0];
    const only = style.paints.length === 1 && paint.type === "SOLID" ? paint : undefined;
    const bound = only && only.boundVariables && only.boundVariables.color;
    paintStyles.push({
      name: style.name,
      description: style.description || undefined,
      color: only ? colorToHex({ ...only.color, a: only.opacity }) : undefined,
      alias: bound ? await label(bound.id) : undefined,
      paints: only ? undefined : serializePaints(style.paints),
    });
  }
  const textStyles = (await figma.getLocalTextStylesAsync()).map((style) => ({
    name: style.name,
    description: style.description || undefined,
    family: style.fontName.family,
    fontStyle: style.fontName.style,
    weight: weightOfStyle(style.fontName.style),
    italic: isItalicStyle(style.fontName.style),
    size: style.fontSize,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    textCase: serializeTextCase(style.textCase),
  }));
  const effectStyles = (await figma.getLocalEffectStylesAsync()).map((style) => ({
    name: style.name,
    description: style.description || undefined,
    effects: style.effects.map(serializeEffect),
  }));
  return { fileName: figma.root.name, collections: out, paintStyles, textStyles, effectStyles };
}
