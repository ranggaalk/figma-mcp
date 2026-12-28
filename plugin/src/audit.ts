// audit_design_system: tokens nobody uses, duplicate values, and components
// without a description or the states they need. Changes nothing.

import { ensureAllPagesLoaded, localComponents } from "./library";
import { searchRoots, walk } from "./layers";
import { serializeEffect, serializePaints, serializeTextCase, serializeVariableValue } from "./serialize";
import type { Json } from "./util";

const LISTED = 50;

const INTERACTIVE: Array<{ pattern: RegExp; states: string[] }> = [
  { pattern: /\b(input|text ?field|text ?area|select|dropdown|combo ?box|search)\b/i, states: ["Focus", "Disabled", "Error"] },
  { pattern: /\b(button|btn|link|tab|chip|checkbox|radio|toggle|switch|slider|menu ?item)\b/i, states: ["Hover", "Focus", "Disabled"] },
];
const STATE_WORDS: Record<string, RegExp> = {
  Hover: /hover/i,
  Focus: /focus/i,
  Disabled: /disabled|inactive/i,
  Error: /error|invalid|danger/i,
};

/** Every variable id a set of bindings mentions. */
function idsIn(bound: any, into: Record<string, boolean>): void {
  if (!bound || typeof bound !== "object") return;
  if (bound.type === "VARIABLE_ALIAS") into[bound.id] = true;
  else for (const key of Object.keys(bound)) idsIn(bound[key], into);
}

function section(items: Json[]): Json {
  return items.length > LISTED ? { count: items.length, items: items.slice(0, LISTED), omitted: items.length - LISTED } : { count: items.length, items };
}

function duplicates(entries: Array<{ key: string; name: string; value: unknown }>): Json[] {
  const groups: Record<string, { names: string[]; value: unknown }> = {};
  for (const { key, name, value } of entries) (groups[key] = groups[key] || { names: [], value }).names.push(name);
  return Object.keys(groups).filter((key) => groups[key].names.length > 1).map((key) => ({ names: groups[key].names, value: groups[key].value }));
}

export async function auditDesignSystem(): Promise<Json> {
  await ensureAllPagesLoaded();
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const variables = await figma.variables.getLocalVariablesAsync();
  const paintStyles = await figma.getLocalPaintStylesAsync();
  const textStyles = await figma.getLocalTextStylesAsync();
  const effectStyles = await figma.getLocalEffectStylesAsync();
  const components = await localComponents();
  const collectionName: Record<string, string> = {};
  for (const collection of collections) collectionName[collection.id] = collection.name;
  const label = (variable: Variable) => (collections.length > 1 ? `${collectionName[variable.variableCollectionId]}/${variable.name}` : variable.name);

  // ------------------------------------------------ what is used
  const used: Record<string, boolean> = {};
  let layers = 0;
  let unreadable = 0;
  const countBindings = (source: { readonly boundVariables?: unknown }) => {
    try {
      idsIn(source.boundVariables, used);
    } catch {
      unreadable++;
    }
  };
  for (const root of await searchRoots(undefined, true)) {
    walk(root, (node) => {
      layers++;
      countBindings(node);
    }, true); // Library overrides can be the only consumers in this file.
  }
  for (const style of paintStyles) for (const paint of style.paints) idsIn((paint as any).boundVariables, used);
  for (const style of effectStyles) for (const effect of style.effects) idsIn((effect as any).boundVariables, used);
  for (const style of textStyles) countBindings(style);
  // A primitive counts as used when a token that takes its value from it exists.
  const byId: Record<string, Variable> = {};
  for (const variable of variables) byId[variable.id] = variable;
  const broken: Json[] = [];
  const aliased: Record<string, boolean> = {};
  for (const variable of variables) {
    for (const mode of Object.keys(variable.valuesByMode)) {
      const value = variable.valuesByMode[mode] as any;
      if (!value || value.type !== "VARIABLE_ALIAS") continue;
      aliased[value.id] = true;
      if (!byId[value.id] && !(await figma.variables.getVariableByIdAsync(value.id))) broken.push({ name: label(variable), reason: "Takes its value from a variable that no longer exists" });
    }
  }
  const unusedVariables = unreadable ? [] : variables.filter((variable) => !used[variable.id] && !aliased[variable.id]);

  const unusedStyles: Json[] = [];
  for (const style of ([] as BaseStyle[]).concat(paintStyles, textStyles, effectStyles)) {
    if ((await style.getStyleConsumersAsync()).length === 0) unusedStyles.push({ name: style.name, type: style.type });
  }

  // ------------------------------------------------ same value twice
  const raw = variables.filter((variable) => !Object.keys(variable.valuesByMode).some((mode) => ((variable.valuesByMode[mode] as any) || {}).type === "VARIABLE_ALIAS"));
  const duplicateVariables = duplicates(
    raw.map((variable) => {
      const values = Object.keys(variable.valuesByMode).map((mode) => serializeVariableValue(variable.valuesByMode[mode]));
      // "space/8" and "radius/md" may both be 8; two spacings of 8 may not.
      const group = variable.resolvedType === "COLOR" ? "" : variable.name.split("/")[0];
      return { key: [variable.variableCollectionId, variable.resolvedType, group, JSON.stringify(values)].join("|"), name: label(variable), value: values.length === 1 ? values[0] : values };
    }),
  );
  const textKey = (style: TextStyle) => ({ font: `${style.fontName.family} ${style.fontName.style}`, size: style.fontSize, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, textCase: serializeTextCase(style.textCase) });
  const duplicateStyles = duplicates([
    ...paintStyles.map((style) => ({ key: "p" + JSON.stringify(serializePaints(style.paints)), name: style.name, value: serializePaints(style.paints) })),
    ...textStyles.map((style) => ({ key: "t" + JSON.stringify(textKey(style)), name: style.name, value: textKey(style) as unknown })),
    ...effectStyles.map((style) => ({ key: "e" + JSON.stringify(style.effects.map(serializeEffect)), name: style.name, value: style.effects.map(serializeEffect) as unknown })),
  ]);

  // ------------------------------------------------ components
  const undescribed: Json[] = [];
  const missingStates: Json[] = [];
  const unusedComponents: Json[] = [];
  for (const component of components) {
    const item: Json = { id: component.id, name: component.name };
    if (!component.description.trim()) undescribed.push(item);
    const kind = INTERACTIVE.filter(({ pattern }) => pattern.test(component.name))[0];
    if (kind) {
      const names = component.type === "COMPONENT_SET" ? component.children.map((variant) => variant.name).join("\n") : "";
      const missing = kind.states.filter((state) => !STATE_WORDS[state].test(names));
      if (missing.length) missingStates.push({ ...item, missing });
    }
    let instances = 0;
    for (const variant of component.type === "COMPONENT_SET" ? (component.children as ComponentNode[]) : [component]) instances += (await variant.getInstancesAsync()).length;
    if (instances === 0) unusedComponents.push(item);
  }

  const out: Json = {
    totals: { variables: variables.length, paintStyles: paintStyles.length, textStyles: textStyles.length, effectStyles: effectStyles.length, components: components.length, layersScanned: layers },
    unusedVariables: section(unusedVariables.map((variable) => ({ name: label(variable), type: variable.resolvedType }))),
    unusedStyles: section(unusedStyles),
    unusedComponents: section(unusedComponents),
    duplicateVariables: section(duplicateVariables),
    duplicateStyles: section(duplicateStyles),
    componentsWithoutDescription: section(undescribed),
    componentsMissingStates: section(missingStates),
  };
  if (broken.length) out.brokenAliases = section(broken);
  out.note = (unreadable ? `Could not read bindings on ${unreadable} item(s). Unused variable candidates are withheld. ` : "") +
    "Unused means no use was found in this file. Other files may use these, so ask before deleting anything. Merge duplicates with replace_usages first.";
  return out;
}
