// create_component_set: turning layers into a component with variants and
// properties, or adding variants and properties to one that exists.

import type { CommandParams } from "../../src/protocol";
import { freeSpot } from "./builder";
import { fontsOfTextNode, loadFonts } from "./fonts";
import { instanceAround } from "./layers";
import { describeComponent, findComponent, type ComponentLike } from "./library";
import { errorMessage, safe, type Json } from "./util";
import { fail } from "./validate";

type Params = CommandParams["create_component_set"];
type Property = NonNullable<Params["properties"]>[number];

const FIELDS = { text: "characters", boolean: "visible", swap: "mainComponent" } as const;
const TYPES = { text: "TEXT", boolean: "BOOLEAN", swap: "INSTANCE_SWAP" } as const;
const GAP = 16;

const friendly = (name: string) => (name.lastIndexOf("#") > 0 ? name.slice(0, name.lastIndexOf("#")) : name);
const variantName = (props: Record<string, string>) => Object.keys(props).map((key) => `${key}=${props[key]}`).join(", ");

type Source = ComponentNode | FrameNode | GroupNode;

async function componentSource(nodeId: string, path: string): Promise<Source> {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) fail(path, `no node with id "${nodeId}" exists in this file`);
  if (instanceAround(node)) fail(path, "is inside an instance, so it cannot become a component");
  if (node.type === "COMPONENT") {
    if (node.parent && node.parent.type === "COMPONENT_SET") fail(path, `"${node.name}" is already a variant of "${node.parent.name}"; pass that set as componentId`);
    return node;
  }
  if (node.type !== "FRAME" && node.type !== "GROUP") {
    fail(path, `a ${node.type} cannot become a component; use a frame, a group or a component` + (node.type === "INSTANCE" ? " (or place the instance in a frame)" : ""));
  }
  return node;
}

function toComponent(node: Source, ids: string[]): ComponentNode {
  const original = node.id;
  const component = node.type === "COMPONENT" ? node : figma.createComponentFromNode(node);
  ids.push(original === component.id ? original : `${original} -> ${component.id}`);
  return component;
}

/** Variants need the same property names everywhere and a different combination each. */
function checkVariants(variants: NonNullable<Params["variants"]>, existing: ComponentNode[]): void {
  const keysOf = (props: Record<string, string>) => Object.keys(props).sort().join(", ");
  const taken: Record<string, string> = {};
  const combination = (props: Record<string, string>) => Object.keys(props).sort().map((key) => `${key}=${props[key]}`).join(", ");
  let expected: string | undefined;
  for (const variant of existing) {
    const props = variant.variantProperties || {};
    expected = expected || keysOf(props);
    taken[combination(props)] = `the existing variant "${variant.name}"`;
  }
  variants.forEach((variant, i) => {
    const path = `variants[${i}].props`;
    const props = variant.props || {};
    if (Object.keys(props).length === 0) fail(path, 'each variant needs its property values, e.g. { "Kind": "Primary", "State": "Default" }');
    for (const key of Object.keys(props)) {
      if (/[=,]/.test(key) || /[=,]/.test(props[key]) || !key.trim() || !props[key].trim()) fail(`${path}.${key}`, 'names and values cannot be empty or contain "=" or ","');
    }
    const keys = keysOf(props);
    if (expected !== undefined && keys !== expected) fail(path, `every variant needs the same properties (${expected}); this one has ${keys}`);
    expected = keys;
    const own = combination(props);
    if (taken[own]) fail(path, `${own} is already ${taken[own]}`);
    taken[own] = `variants[${i}]`;
  });
}

/** Rows of variants with room between them, in a set that fits them. */
function arrange(set: ComponentSetNode): void {
  const variants = set.children as ComponentNode[];
  const last = Object.keys(variants[0].variantProperties || {}).pop();
  const values: Record<string, boolean> = {};
  if (last) for (const variant of variants) values[(variant.variantProperties || {})[last]] = true;
  const columns = variants.length <= 4 ? variants.length : Math.max(2, Math.min(6, Object.keys(values).length));
  const width = columns * Math.max(...variants.map((v) => v.width)) + (columns - 1) * GAP + 2 * GAP;

  set.layoutMode = "HORIZONTAL";
  set.itemSpacing = GAP;
  set.paddingTop = set.paddingRight = set.paddingBottom = set.paddingLeft = GAP;
  if (variants.length > columns) {
    set.layoutWrap = "WRAP";
    set.counterAxisSpacing = GAP;
    set.layoutSizingHorizontal = "FIXED";
    set.resize(Math.ceil(width) + 2, set.height);
  } else {
    set.layoutSizingHorizontal = "HUG";
  }
  // Without this the set keeps its old height and cuts variants off.
  set.layoutSizingVertical = "HUG";
}

function layersFor(component: Source, property: Property): SceneNode[] {
  return component.findAll((node) => {
    if (node.name !== property.layer) return false;
    if (property.type === "text" && node.type !== "TEXT") return false;
    if (property.type === "swap" && node.type !== "INSTANCE") return false;
    // Only layers of the component itself can be bound, not those inside a nested instance.
    for (let up = node.parent; up && up !== component; up = up.parent) if (up.type === "INSTANCE") return false;
    return true;
  });
}

function propertyTargets(variants: Source[], property: Property, path: string) {
  const found = variants.map((variant) => ({ variant, layers: layersFor(variant, property) }));
  const first = found.map((entry) => entry.layers[0]).filter(Boolean)[0];
  if (!first) {
    const kind = property.type === "text" ? "text layer" : property.type === "swap" ? "instance" : "layer";
    const names: string[] = [];
    for (const node of variants[0].findAll((n) => (property.type === "text" ? n.type === "TEXT" : property.type === "swap" ? n.type === "INSTANCE" : true))) {
      if (names.indexOf(node.name) === -1 && names.length < 20) names.push(node.name);
    }
    fail(`${path}.layer`, `no ${kind} named "${property.layer}" in ${variants.length > 1 ? "any variant" : `"${variants[0].name}"`}; there are: ${names.join(", ") || "none"}`);
  }
  return { found, first };
}

async function prepareProperty(variants: Source[], property: Property, path: string) {
  const { found, first } = propertyTargets(variants, property, path);
  const fonts: FontName[] = [];
  for (const { layers } of found) {
    for (const layer of layers) if (layer.type === "TEXT") fonts.push(...fontsOfTextNode(layer));
  }
  if (fonts.length) await loadFonts(fonts);
  let value: string | boolean;
  let preferred: InstanceSwapPreferredValue[] | undefined;
  if (property.type === "text") value = property.default !== undefined ? String(property.default) : (first as TextNode).characters;
  else if (property.type === "boolean") value = property.default !== undefined ? property.default === true || property.default === "true" : first.visible;
  else {
    const component = async (ref: string, at: string) => {
      try {
        return await findComponent(ref);
      } catch (err) {
        fail(at, errorMessage(err));
      }
    };
    if (property.default !== undefined) {
      if (typeof property.default !== "string") fail(`${path}.default`, "expected a component name, id or key");
      const chosen = await component(String(property.default), `${path}.default`);
      value = chosen.type === "COMPONENT_SET" ? chosen.defaultVariant.id : chosen.id;
    } else {
      const main = await (first as InstanceNode).getMainComponentAsync();
      if (!main) fail(`${path}.default`, "the instance has no main component. Specify a swap default");
      value = main.id;
    }
    if (property.options) {
      preferred = [];
      for (let i = 0; i < property.options.length; i++) {
        const option = await component(property.options[i], `${path}.options[${i}]`);
        preferred.push({ type: option.type, key: option.key });
      }
    }
  }

  return { property, path, value, preferred };
}

// Binding happens synchronously after conversion. Figma may have returned
// new node objects, so look up the layers again on the actual components.
function addProperty(owner: ComponentLike, plan: Awaited<ReturnType<typeof prepareProperty>>): Json {
  const { property, path, value, preferred } = plan;
  const variants = owner.type === "COMPONENT_SET" ? (owner.children as ComponentNode[]) : [owner];
  const { found } = propertyTargets(variants, property, path);
  const definitions = owner.componentPropertyDefinitions;
  const existing = Object.keys(definitions).filter((name) => friendly(name) === property.name)[0];
  if (existing && definitions[existing].type !== TYPES[property.type]) {
    fail(`${path}.name`, `"${property.name}" already exists as a ${definitions[existing].type.toLowerCase()} property`);
  }
  const fullName = existing || owner.addComponentProperty(property.name, TYPES[property.type], value, preferred && { preferredValues: preferred });
  const missing: string[] = [];
  for (const { variant, layers } of found) {
    if (!layers.length) missing.push(variant.name);
    for (const layer of layers) {
      // Assigning replaces the whole object, so keep the bindings that are there.
      layer.componentPropertyReferences = { ...(layer.componentPropertyReferences || {}), [FIELDS[property.type]]: fullName };
    }
  }
  const out: Json = { name: property.name, type: property.type, default: value };
  if (existing) out.existing = true;
  if (missing.length) out.missingIn = missing;
  return out;
}

export async function createComponentSet(params: Params, ids: string[], beginWrite: () => void): Promise<{ json: Json; node: ComponentLike }> {
  let owner: ComponentLike | undefined;
  if (params.componentId) {
    try {
      owner = await findComponent(params.componentId);
    } catch (err) {
      fail("componentId", errorMessage(err));
    }
    if (owner.remote) fail("componentId", "is a library component; change it in the library file");
    if (owner.parent && owner.parent.type === "COMPONENT_SET") owner = owner.parent as ComponentSetNode;
  }
  const variants = params.variants || [];
  if (!owner && !variants.length) fail("variants", "list the layers to combine, or pass componentId to add properties to an existing component");

  // Validate all sources and property layers before converting any frame.
  // Adding a property can close a step that we cannot safely rewind.
  const single = variants.length === 1 && !owner && !variants[0].props;
  const existing = owner?.type === "COMPONENT_SET" ? owner.children as ComponentNode[] : [];
  if (variants.length && !single) {
    if (owner && owner.type === "COMPONENT") fail("componentId", `"${owner.name}" is a single component; list it in variants, with its props, to make a set`);
    checkVariants(variants, existing);
  }
  const sources: Source[] = [];
  for (let i = 0; i < variants.length; i++) {
    if (sources.some((node) => node.id === variants[i].nodeId)) fail(`variants[${i}].nodeId`, "duplicate variant layer");
    sources.push(await componentSource(variants[i].nodeId, `variants[${i}].nodeId`));
  }
  const planned = owner?.type === "COMPONENT" ? [owner] : [...existing, ...sources];
  const types = new Map<string, string>();
  const target = owner ?? (single && sources[0].type === "COMPONENT" ? sources[0] : undefined);
  const definitions = target?.componentPropertyDefinitions;
  if (definitions) {
    for (const name of Object.keys(definitions)) types.set(friendly(name), definitions[name].type);
  }
  for (const name of Object.keys(variants[0]?.props || existing[0]?.variantProperties || {})) types.set(name, "VARIANT");
  const requested = params.properties || [];
  for (let i = 0; i < requested.length; i++) {
    const { name, type } = requested[i];
    const previous = types.get(name);
    if (!name.trim()) fail(`properties[${i}].name`, "must not be blank");
    if (previous && previous !== TYPES[type]) fail(`properties[${i}].name`, `"${name}" already exists as a ${previous.toLowerCase()} property`);
    types.set(name, TYPES[type]);
  }
  const plans = [];
  for (let i = 0; i < requested.length; i++) {
    plans.push(await prepareProperty(planned, requested[i], `properties[${i}]`));
  }

  beginWrite();
  let isNew = false;
  if (single) {
    owner = toComponent(sources[0], ids);
    isNew = true;
  } else if (variants.length) {
    // The order of the existing properties decides the order in the name.
    const order = owner ? Object.keys(((owner as ComponentSetNode).children[0] as ComponentNode).variantProperties || {}) : Object.keys(variants[0].props || {});
    const components: ComponentNode[] = [];
    for (let i = 0; i < variants.length; i++) {
      const component = toComponent(sources[i], ids);
      const props = variants[i].props as Record<string, string>;
      const sorted: Record<string, string> = {};
      for (const key of order) sorted[key] = props[key];
      component.name = variantName(sorted);
      components.push(component);
    }
    if (owner) {
      for (const component of components) (owner as ComponentSetNode).appendChild(component);
    } else {
      const parent = components[0].parent as BaseNode & ChildrenMixin;
      const spot = parent.type === "PAGE" ? undefined : safe(() => (parent as FrameNode).layoutMode) === "NONE" ? { x: components[0].x, y: components[0].y } : undefined;
      owner = figma.combineAsVariants(components, parent);
      ids.push(`set ${owner.id}`);
      isNew = true;
      if (spot) Object.assign(owner, spot);
    }
    arrange(owner as ComponentSetNode);
  }
  const component = owner as ComponentLike;
  if (params.name) component.name = params.name;
  else if (isNew && component.type === "COMPONENT_SET") component.name = "Component";
  if (params.description !== undefined) component.description = params.description;

  const properties = plans.map((plan) => addProperty(component, plan));
  // A set made from layers scattered over the page can end up on top of others.
  if (isNew && component.parent && component.parent.type === "PAGE" && overlaps(component)) {
    const page = component.parent as PageNode;
    component.x = -100000;
    Object.assign(component, freeSpot(page));
  }

  const json: Json = { status: isNew ? "created" : "updated", component: describeComponent(component) };
  if (component.type === "COMPONENT_SET") json.variants = component.children.map((v) => ({ id: v.id, name: v.name }));
  if (properties.length) json.properties = properties;
  const incomplete = properties.filter((p) => p.missingIn);
  if (incomplete.length) json.note = "Some variants have no layer with the given name, so the property does nothing there. Use the same layer names in every variant.";
  return { json, node: component };
}

function overlaps(node: SceneNode): boolean {
  const own = node.absoluteBoundingBox;
  if (!own || !node.parent) return false;
  return node.parent.children.some((other) => {
    const box = other !== node && "absoluteBoundingBox" in other ? other.absoluteBoundingBox : null;
    return !!box && box.x < own.x + own.width && own.x < box.x + box.width && box.y < own.y + own.height && own.y < box.y + box.height;
  });
}
