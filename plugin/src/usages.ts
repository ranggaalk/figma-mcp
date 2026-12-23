// find_usages and replace_usages: where a variable, style or component is used,
// and swapping it for another one everywhere.

import type { CommandParams, UsageKind } from "../../src/protocol";
import { fontsOfTextNode, loadFonts } from "./fonts";
import { instanceAround, layerPath, pageNodeOf, searchRoots, walk } from "./layers";
import { ensureAllPagesLoaded, findComponent, findStyle, findVariable, type ComponentLike, type StyleKind } from "./library";
import { errorMessage, safe, type Json } from "./util";

interface Usage {
  node: SceneNode;
  fields: string[];
}

const isAlias = (value: any, id: string) => !!value && typeof value === "object" && value.type === "VARIABLE_ALIAS" && value.id === id;

/** Properties of a node (or style) bound to a variable; "fills", "paddingTop", "componentProperties.Label"… */
export function fieldsBoundTo(bound: any, id: string): string[] {
  const out: string[] = [];
  for (const key of Object.keys(bound || {})) {
    const value = bound[key];
    if (Array.isArray(value) ? value.some((alias) => isAlias(alias, id)) : isAlias(value, id)) out.push(key);
    else if (key === "componentProperties" && value) {
      for (const name of Object.keys(value)) if (isAlias(value[name], id)) out.push(`componentProperties.${name}`);
    }
  }
  return out;
}

export async function findStyleOfAnyKind(ref: string): Promise<BaseStyle> {
  const found: BaseStyle[] = [];
  let message = "";
  for (const kind of ["PAINT", "TEXT", "EFFECT"] as StyleKind[]) {
    try {
      found.push(await findStyle(ref, kind));
    } catch (err) {
      message = message || errorMessage(err);
    }
  }
  if (found.length > 1) throw new Error(`"${ref}" is the name of ${found.map((style) => `a ${style.type.toLowerCase()} style (${style.id})`).join(" and ")}. Pass the id`);
  if (!found.length) throw new Error(message.replace("no local paint style", "no local style"));
  return found[0];
}

/** Component nodes behind a component or a component set. */
const variantsOf = (component: ComponentLike) => (component.type === "COMPONENT_SET" ? (component.children as ComponentNode[]) : [component]);

type Scope = (node: BaseNode) => boolean;

function scopeOf(withinNodeId: string | undefined, allPages: boolean): Scope {
  if (withinNodeId) {
    return (node) => {
      for (let up: BaseNode | null = node; up; up = up.parent) if (up.id === withinNodeId) return true;
      return false;
    };
  }
  return allPages ? () => true : (node) => pageNodeOf(node) === figma.currentPage;
}

async function variableUsages(variable: Variable, roots: SceneNode[], insideInstances: boolean): Promise<Usage[]> {
  const out: Usage[] = [];
  for (const root of roots) {
    walk(
      root,
      (node) => {
        const fields = fieldsBoundTo(safe(() => (node as any).boundVariables), variable.id);
        if (fields.length) out.push({ node, fields });
      },
      insideInstances,
    );
  }
  return out;
}

async function styleUsages(style: BaseStyle, inScope: Scope): Promise<Usage[]> {
  await ensureAllPagesLoaded();
  return (await style.getStyleConsumersAsync()).filter(({ node }) => inScope(node)).map(({ node, fields }) => ({ node, fields: fields as string[] }));
}

async function componentUsages(component: ComponentLike, inScope: Scope): Promise<Usage[]> {
  await ensureAllPagesLoaded();
  const out: Usage[] = [];
  for (const variant of variantsOf(component)) {
    for (const node of await variant.getInstancesAsync()) {
      if (inScope(node)) out.push({ node, fields: component.type === "COMPONENT_SET" ? [variant.name] : [] });
    }
  }
  return out;
}

/** Variables whose value is an alias of this one, and styles bound to it. */
async function tokensUsing(variable: Variable): Promise<{ variables: Variable[]; styles: BaseStyle[] }> {
  const variables = (await figma.variables.getLocalVariablesAsync()).filter((v) => Object.keys(v.valuesByMode).some((mode) => isAlias(v.valuesByMode[mode], variable.id)));
  const styles: BaseStyle[] = [];
  const paintUses = (paints: ReadonlyArray<Paint>) => paints.some((paint: any) => paint.boundVariables && isAlias(paint.boundVariables.color, variable.id));
  for (const style of await figma.getLocalPaintStylesAsync()) if (paintUses(style.paints)) styles.push(style);
  for (const style of await figma.getLocalTextStylesAsync()) if (fieldsBoundTo(safe(() => style.boundVariables), variable.id).length) styles.push(style);
  for (const style of await figma.getLocalEffectStylesAsync()) {
    if (style.effects.some((effect: any) => fieldsBoundTo(effect.boundVariables, variable.id).length)) styles.push(style);
  }
  return { variables, styles };
}

async function resolveTarget(kind: UsageKind, ref: string): Promise<Variable | BaseStyle | ComponentLike> {
  if (kind === "variable") return findVariable(ref);
  if (kind === "style") return findStyleOfAnyKind(ref);
  return findComponent(ref);
}

const describeTarget = (kind: UsageKind, target: any): Json => ({
  kind,
  id: target.id,
  name: target.name,
  type: kind === "variable" ? target.resolvedType : target.type,
});

export async function findUsages(params: CommandParams["find_usages"]): Promise<Json> {
  const target = await resolveTarget(params.kind, params.name);
  const inScope = scopeOf(params.withinNodeId, params.allPages);
  let usages: Usage[];
  const out: Json = { target: describeTarget(params.kind, target) };
  if (params.kind === "variable") {
    usages = await variableUsages(target as Variable, await searchRoots(params.withinNodeId, params.allPages), params.insideInstances);
    const { variables, styles } = await tokensUsing(target as Variable);
    if (variables.length) out.aliasedBy = variables.map((v) => v.name);
    if (styles.length) out.usedByStyles = styles.map((s) => s.name);
  } else if (params.kind === "style") {
    usages = await styleUsages(target as BaseStyle, inScope);
  } else {
    usages = await componentUsages(target as ComponentLike, inScope);
  }

  if (!params.insideInstances && params.kind !== "variable") {
    const all = usages.length;
    usages = usages.filter(({ node }) => !instanceAround(node));
    if (all > usages.length) out.insideInstances = `${all - usages.length} more inside instances, which follow their main component`;
  }
  const limit = Math.max(1, Math.min(500, params.limit || 50));
  out.total = usages.length;
  out.nodes = usages.slice(0, limit).map(({ node, fields }) => {
    const item: Json = { id: node.id, name: node.name, type: node.type, path: layerPath(node) };
    if (params.allPages) item.page = safe(() => (pageNodeOf(node) as PageNode).name);
    if (fields.length) item[params.kind === "component" ? "variant" : "fields"] = params.kind === "component" ? fields[0] : fields;
    return item;
  });
  if (usages.length > limit) out.omitted = usages.length - limit;
  return out;
}

// ------------------------------------------------------------- replacing

const TEXT_PAINT_FIELDS: Record<string, boolean> = { textRangeFills: true };

function rebindPaints(paints: ReadonlyArray<Paint>, from: Variable, to: Variable): Paint[] {
  return paints.map((paint) => {
    const p = paint as any;
    if (p.boundVariables && isAlias(p.boundVariables.color, from.id)) return figma.variables.setBoundVariableForPaint(p, "color", to);
    if (!p.gradientStops) return paint;
    return {
      ...p,
      gradientStops: p.gradientStops.map((stop: any) =>
        stop.boundVariables && isAlias(stop.boundVariables.color, from.id) ? { ...stop, boundVariables: { color: figma.variables.createVariableAlias(to) } } : stop,
      ),
    };
  });
}

function rebindEffects(effects: ReadonlyArray<Effect>, from: Variable, to: Variable): Effect[] {
  return effects.map((effect) => {
    let next = effect;
    for (const field of fieldsBoundTo((effect as any).boundVariables, from.id)) next = figma.variables.setBoundVariableForEffect(next, field as VariableBindableEffectField, to);
    return next;
  });
}

async function replaceVariableOn(node: SceneNode, from: Variable, to: Variable, fields: string[]): Promise<string[]> {
  const n = node as any;
  const failed: string[] = [];
  if (node.type === "TEXT") await loadFonts(fontsOfTextNode(node));
  for (const field of fields) {
    try {
      if (field === "fills" || field === "strokes") {
        if (Array.isArray(n[field])) n[field] = rebindPaints(n[field], from, to);
        else if (node.type === "TEXT") replaceRangeFills(node, from, to);
      } else if (TEXT_PAINT_FIELDS[field]) {
        replaceRangeFills(node as TextNode, from, to);
      } else if (field === "effects") {
        n.effects = rebindEffects(n.effects, from, to);
      } else if (field.indexOf("componentProperties.") === 0) {
        (node as InstanceNode).setProperties({ [field.slice("componentProperties.".length)]: figma.variables.createVariableAlias(to) as any });
      } else if (node.type === "TEXT" && Array.isArray(n.boundVariables[field])) {
        for (const segment of node.getStyledTextSegments(["boundVariables"])) {
          if (isAlias((segment.boundVariables as any || {})[field], from.id)) node.setRangeBoundVariable(segment.start, segment.end, field as VariableBindableTextField, to);
        }
      } else {
        n.setBoundVariable(field, to);
      }
    } catch (err) {
      failed.push(`${field}: ${errorMessage(err)}`);
    }
  }
  return failed;
}

function replaceRangeFills(node: TextNode, from: Variable, to: Variable): void {
  for (const segment of node.getStyledTextSegments(["fills"])) {
    if (segment.fills.some((paint: any) => paint.boundVariables && isAlias(paint.boundVariables.color, from.id))) {
      node.setRangeFills(segment.start, segment.end, rebindPaints(segment.fills, from, to));
    }
  }
}

/** True when the value of `variable` depends on `target`, directly or through other aliases. */
function dependsOn(variable: Variable, target: Variable, all: Variable[], depth = 0): boolean {
  if (variable.id === target.id) return true;
  if (depth > 10) return false;
  return Object.keys(variable.valuesByMode).some((mode) => {
    const value = variable.valuesByMode[mode] as any;
    if (!value || value.type !== "VARIABLE_ALIAS") return false;
    const next = all.filter((v) => v.id === value.id)[0];
    return !!next && dependsOn(next, target, all, depth + 1);
  });
}

async function replaceInTokens(from: Variable, to: Variable, dryRun: boolean): Promise<{ changed: string[]; skipped: Json[] }> {
  const { variables, styles } = await tokensUsing(from);
  const all = await figma.variables.getLocalVariablesAsync();
  const changed: string[] = [];
  const skipped: Json[] = [];
  for (const variable of variables) {
    if (dependsOn(to, variable, all)) {
      skipped.push({ name: variable.name, reason: `"${to.name}" itself takes its value from this token` });
      continue;
    }
    changed.push(variable.name);
    if (dryRun) continue;
    for (const mode of Object.keys(variable.valuesByMode)) {
      if (isAlias(variable.valuesByMode[mode], from.id)) variable.setValueForMode(mode, figma.variables.createVariableAlias(to));
    }
  }
  for (const style of styles as any[]) {
    changed.push(style.name);
    if (dryRun) continue;
    if (style.type === "PAINT") style.paints = rebindPaints(style.paints, from, to);
    else if (style.type === "EFFECT") style.effects = rebindEffects(style.effects, from, to);
    else {
      await loadFonts([style.fontName]);
      for (const field of fieldsBoundTo(style.boundVariables, from.id)) style.setBoundVariable(field, to);
    }
  }
  return { changed, skipped };
}

async function replaceStyleOn(node: SceneNode, from: BaseStyle, to: BaseStyle, fields: string[]): Promise<string[]> {
  const n = node as any;
  const failed: string[] = [];
  if (node.type === "TEXT") await loadFonts(fontsOfTextNode(node).concat(to.type === "TEXT" ? [(to as TextStyle).fontName] : []));
  for (const field of fields) {
    try {
      if (field === "backgroundStyleId") continue; // The old name of fillStyleId; Figma lists both.
      if (n[field] === figma.mixed) {
        const text = node as TextNode;
        for (const segment of text.getStyledTextSegments([field as "textStyleId" | "fillStyleId"]) as any[]) {
          if (segment[field] !== from.id) continue;
          if (field === "textStyleId") await text.setRangeTextStyleIdAsync(segment.start, segment.end, to.id);
          else await text.setRangeFillStyleIdAsync(segment.start, segment.end, to.id);
        }
      } else if (field === "fillStyleId") await n.setFillStyleIdAsync(to.id);
      else if (field === "strokeStyleId") await n.setStrokeStyleIdAsync(to.id);
      else if (field === "textStyleId") await n.setTextStyleIdAsync(to.id);
      else if (field === "effectStyleId") await n.setEffectStyleIdAsync(to.id);
      else failed.push(`${field}: not supported`);
    } catch (err) {
      failed.push(`${field}: ${errorMessage(err)}`);
    }
  }
  return failed;
}

const friendly = (name: string) => (name.lastIndexOf("#") > 0 ? name.slice(0, name.lastIndexOf("#")) : name);

/** The variant of `to` that has most in common with the one an instance shows now. */
function matchingVariant(current: ComponentNode | null, to: ComponentLike): ComponentNode {
  if (to.type === "COMPONENT") return to;
  const wanted = (current && current.variantProperties) || {};
  let best = to.defaultVariant as ComponentNode;
  let bestScore = 0;
  for (const variant of to.children as ComponentNode[]) {
    const own = variant.variantProperties || {};
    const score = Object.keys(wanted).filter((key) => own[key] === wanted[key]).length;
    if (score > bestScore) {
      best = variant;
      bestScore = score;
    }
  }
  return best;
}

/** Swaps an instance's component and carries over the properties that exist in both. */
async function swapInstance(instance: InstanceNode, to: ComponentLike): Promise<void> {
  const main = await instance.getMainComponentAsync();
  const before = safe(() => instance.componentProperties) || {};
  instance.swapComponent(matchingVariant(main, to));
  const now = safe(() => instance.componentProperties) || {};
  const values: Record<string, string | boolean> = {};
  for (const name of Object.keys(now)) {
    if (now[name].type === "VARIANT") continue;
    const old = Object.keys(before).filter((key) => friendly(key) === friendly(name) && before[key].type === now[name].type)[0];
    if (old && before[old].value !== now[name].value) values[name] = before[old].value;
  }
  if (!Object.keys(values).length) return;
  for (const text of instance.findAllWithCriteria({ types: ["TEXT"] })) await loadFonts(safe(() => fontsOfTextNode(text)) || []);
  instance.setProperties(values);
}

/** Whether a layer shows what a library component says, which cannot be changed from this file. */
async function followsLibrary(node: SceneNode): Promise<boolean> {
  const instance = instanceAround(node) || (node.type === "INSTANCE" ? node : undefined);
  if (!instance) return false;
  const main = await instance.getMainComponentAsync();
  return !main || main.remote;
}

export async function replaceUsages(params: CommandParams["replace_usages"]): Promise<{ json: Json; touched: SceneNode[] }> {
  const { kind, dryRun } = params;
  const from = await resolveTarget(kind, params.from);
  const to = await resolveTarget(kind, params.to);
  if (from.id === to.id) throw new Error(`"${params.from}" and "${params.to}" are the same ${kind}`);
  if (kind === "variable" && (from as Variable).resolvedType !== (to as Variable).resolvedType) {
    throw new Error(`"${from.name}" is a ${(from as Variable).resolvedType} variable and "${to.name}" a ${(to as Variable).resolvedType} one, so they cannot replace each other`);
  }
  if (kind === "style" && (from as BaseStyle).type !== (to as BaseStyle).type) {
    throw new Error(`"${from.name}" is a ${(from as BaseStyle).type.toLowerCase()} style and "${to.name}" a ${(to as BaseStyle).type.toLowerCase()} style, so they cannot replace each other`);
  }

  const inScope = scopeOf(params.withinNodeId, params.allPages);
  const usagesNow = async (insideInstances: boolean): Promise<Usage[]> => {
    if (kind === "variable") {
      const found = await variableUsages(from as Variable, await searchRoots(params.withinNodeId, params.allPages), insideInstances);
      return insideInstances ? found.filter(({ node }) => instanceAround(node)) : found;
    }
    const found = kind === "style" ? await styleUsages(from as BaseStyle, inScope) : await componentUsages(from as ComponentLike, inScope);
    return found.filter(({ node }) => !!instanceAround(node) === insideInstances);
  };

  const replaced: Json[] = [];
  const skipped: Json[] = [];
  const touched: SceneNode[] = [];
  const replaceIn = async (usages: Usage[]) => {
    for (const { node, fields } of usages) {
      if (node.removed) continue;
      // An instance of A inside the main component of B would end up containing itself.
      if (kind === "component") {
        let inside = false;
        for (let up: BaseNode | null = node.parent; up; up = up.parent) if (up.id === to.id) inside = true;
        if (inside) {
          skipped.push({ id: node.id, name: node.name, reason: `is part of "${to.name}" itself` });
          continue;
        }
      }
      let failed: string[] = [];
      if (!dryRun) {
        try {
          if (kind === "variable") failed = await replaceVariableOn(node, from as Variable, to as Variable, fields);
          else if (kind === "style") failed = await replaceStyleOn(node, from as BaseStyle, to as BaseStyle, fields);
          else await swapInstance(node as InstanceNode, to as ComponentLike);
        } catch (err) {
          failed = [errorMessage(err)];
        }
      }
      if (failed.length) skipped.push({ id: node.id, name: node.name, reason: failed.join("; ") });
      else {
        replaced.push({ id: node.id, name: node.name, type: node.type, path: layerPath(node), ...(kind !== "component" && fields.length ? { fields } : {}) });
        touched.push(node);
      }
    }
  };

  // Main components and plain layers first: instances follow them. What still shows
  // the old one afterwards is an override, or comes from a library.
  const follows = ({ node }: Usage) => kind !== "component" && node.type === "INSTANCE";
  await replaceIn((await usagesNow(false)).filter((usage) => !follows(usage)));
  let tokens: { changed: string[]; skipped: Json[] } | undefined;
  if (kind === "variable" && params.inTokens) tokens = await replaceInTokens(from as Variable, to as Variable, dryRun);
  let fromLibrary = 0;
  if (!dryRun) {
    const overrides: Usage[] = [];
    for (const usage of (await usagesNow(false)).filter(follows).concat(await usagesNow(true))) {
      if (await followsLibrary(usage.node)) fromLibrary++;
      else overrides.push(usage);
    }
    await replaceIn(overrides);
  }

  const out: Json = {
    ...(dryRun ? { dryRun: true } : {}),
    from: describeTarget(kind, from),
    to: describeTarget(kind, to),
    replaced: replaced.length,
    nodes: replaced.slice(0, 50),
  };
  if (replaced.length > 50) out.omitted = replaced.length - 50;
  if (tokens && tokens.changed.length) out.tokens = tokens.changed;
  if (tokens && tokens.skipped.length) out.tokensSkipped = tokens.skipped;
  if (skipped.length) out.skipped = skipped.slice(0, 50);
  if (fromLibrary) out.fromLibrary = `${fromLibrary} use(s) are inside instances of library components; change those in the library file.`;
  return { json: out, touched };
}
