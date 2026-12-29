// Finding and arranging existing layers: edit_layers, and helpers other tools share.

import type { CommandParams } from "../../src/protocol";
import { freeSpot, resolveParent } from "./builder";
import { layersOn } from "./cursors";
import { refreshVariables } from "./helpers";
import { ensureAllPagesLoaded } from "./library";
import { requireNode, round, type Json } from "./util";
import { fail } from "./validate";

type Container = BaseNode & ChildrenMixin;

/** The nearest instance a layer sits in. Such layers follow the main component and cannot be moved or removed. */
export function instanceAround(node: BaseNode): InstanceNode | undefined {
  for (let current = node.parent; current; current = current.parent) if (current.type === "INSTANCE") return current;
  return undefined;
}

export function pageNodeOf(node: BaseNode): PageNode | undefined {
  for (let current: BaseNode | null = node; current; current = current.parent) if (current.type === "PAGE") return current;
  return undefined;
}

/** Layer names from below `root` (or the page) down to the node: "Login / Form / Title". */
export function layerPath(node: BaseNode, root?: BaseNode): string {
  const names: string[] = [];
  for (let current: BaseNode | null = node; current && current.type !== "PAGE" && current.type !== "DOCUMENT"; current = current.parent) {
    names.unshift(current.name);
    if (current === root) break;
  }
  return names.join(" / ");
}

/**
 * Visits a node and everything in it, in layer order. Contents of instances repeat
 * their main component, so they are skipped unless asked for. Return false to skip
 * a node's children.
 */
export function walk(node: SceneNode, visit: (node: SceneNode) => boolean | void, insideInstances = false): void {
  if (visit(node) === false) return;
  if (!("children" in node) || (node.type === "INSTANCE" && !insideInstances)) return;
  for (const child of node.children) walk(child, visit, insideInstances);
}

/** The node an agent means: the given id, or else the first selected node. */
export async function targetNode(nodeId: string | undefined, what: string): Promise<SceneNode> {
  const node = nodeId ? await requireNode(nodeId) : figma.currentPage.selection[0];
  if (!node) throw new Error(`Nothing is selected in Figma. Pass a nodeId, or ask the user to select ${what}.`);
  if (node.type === "DOCUMENT" || node.type === "PAGE") throw new Error(`Pass ${what}, not a whole page.`);
  return node as SceneNode;
}

/** Top-level layers to search: inside one node, on the current page, or everywhere. */
export async function searchRoots(withinNodeId: string | undefined, allPages: boolean): Promise<SceneNode[]> {
  if (withinNodeId) {
    const node = await requireNode(withinNodeId);
    if (node.type === "PAGE") {
      await node.loadAsync();
      return layersOn(node);
    }
    return node.type === "DOCUMENT" ? searchRoots(undefined, true) : [node as SceneNode];
  }
  if (!allPages) return layersOn(figma.currentPage);
  await ensureAllPagesLoaded();
  const out: SceneNode[] = [];
  for (const page of figma.root.children) out.push(...layersOn(page));
  return out;
}

/**
 * Puts `node` at `index` among the parent's children, counted after the move.
 * Found in Figma: moving a layer forward inside its own parent, `insertChild` counts
 * the layer itself too and lands one place early.
 */
export function placeAt(parent: Container, node: SceneNode, index: number | undefined): void {
  if (index === undefined) parent.appendChild(node);
  else {
    const at = Math.min(index, parent.children.length - (node.parent === parent ? 1 : 0));
    parent.insertChild(at, node);
    if (parent.children.indexOf(node) < at) parent.insertChild(at + 1, node);
  }
}

/** Copies a node into a parent, with the colors of the variable mode that applies there. */
export async function cloneInto(source: SceneNode, parent: Container, index?: number): Promise<SceneNode> {
  const copy = source.clone();
  placeAt(parent, copy, index);
  await refreshVariables(copy);
  return copy;
}

interface Destination {
  parent: Container;
  index?: number;
}

type Operation = CommandParams["edit_layers"]["operations"][number];

async function destinationOf(op: Operation, node: SceneNode, path: string): Promise<Destination> {
  const beside = op.before || op.after;
  if (beside) {
    const sibling = await figma.getNodeByIdAsync(beside);
    const key = op.before ? "before" : "after";
    if (!sibling || !sibling.parent) fail(`${path}.${key}`, `no node with id "${beside}" exists in this file`);
    if (sibling === node) fail(`${path}.${key}`, "is the layer itself");
    if (instanceAround(sibling)) fail(`${path}.${key}`, INSIDE_INSTANCE);
    const parent = sibling.parent as Container;
    // Counted without the moving layer, which leaves its old place first.
    const siblings = parent.children.filter((child) => child !== node || op.action === "copy");
    return { parent, index: siblings.indexOf(sibling as SceneNode) + (op.after ? 1 : 0) };
  }
  const current = node.parent as Container;
  if (op.parentId === undefined) {
    if (op.action === "copy") return { parent: current, index: op.index !== undefined ? op.index : current.children.indexOf(node) + 1 };
    return { parent: current, index: op.index };
  }
  const parent = await resolveParent(op.parentId, `${path}.parentId`);
  if (instanceAround(parent)) fail(`${path}.parentId`, INSIDE_INSTANCE);
  for (let up: BaseNode | null = parent; up; up = up.parent) {
    if (up === node && op.action === "move") fail(`${path}.parentId`, "is inside the layer that is being moved");
  }
  return { parent, index: op.index };
}

const hasLayout = (node: BaseNode) => "layoutMode" in node && (node as FrameNode).layoutMode !== "NONE";
/** Whether auto layout decides where this layer goes in that parent. */
const isPositioned = (layer: SceneNode, parent: BaseNode) =>
  hasLayout(parent) && (layer as SceneNode & { layoutPositioning?: string }).layoutPositioning !== "ABSOLUTE";

const INSIDE_INSTANCE = "is inside an instance; layers can only be added to its main component";
const NAMELESS_VARIANT = 'a copy inside a component set needs its own variant name, such as "Kind=Danger, Size=M"';
const POSITIONED = "x and y do not apply here: the parent has auto layout, which positions its layers";

function requireOwnLayer(layer: SceneNode, op: Operation, path: string): void {
  const around = instanceAround(layer);
  if (!around) return;
  if (op.action === "copy") {
    if (!op.parentId && !op.before && !op.after) fail(path, `"${layer.name}" is inside the instance "${around.name}" (${around.id}), where nothing can be added. Pass parentId, before or after to put the copy elsewhere`);
  } else {
    fail(`${path}.nodeId`, `"${layer.name}" is inside the instance "${around.name}" (${around.id}). Change its main component, or hide it with update_nodes { "visible": false }`);
  }
}

/** Whether a node, or something it is in, meets a condition. `parentOf` can give another parent than the present one. */
export function isInside(node: BaseNode, found: (up: BaseNode) => boolean, parentOf = (up: BaseNode) => up.parent as BaseNode | null): boolean {
  for (let up: BaseNode | null = node; up; up = parentOf(up)) if (found(up)) return true;
  return false;
}

function componentsIn(node: SceneNode): ComponentNode[] {
  const components: ComponentNode[] = [];
  walk(node, (n) => {
    if (n.type === "COMPONENT") components.push(n);
  });
  return components;
}

/**
 * Components lose their link to every instance when deleted, so that has to be meant.
 * `isGoing` tells which instances are removed by the same call, those in `node` included.
 */
export async function requireUnused(
  node: SceneNode,
  path: string,
  isGoing = (instance: BaseNode) => isInside(instance, (up) => up.id === node.id),
  advice = ", or pass evenIfUsed: true",
  components = componentsIn(node),
): Promise<void> {
  if (!components.length) return;
  await ensureAllPagesLoaded();
  for (const component of components) {
    const instances = (await component.getInstancesAsync()).filter((instance) => !isGoing(instance));
    if (instances.length) {
      fail(
        path,
        `component "${component.name}" still has ${instances.length} instance(s), which would lose their main component. ` +
          "Swap them first with replace_usages" + advice,
      );
    }
  }
}

/**
 * Follows a batch on paper, with the parents each layer will have by then, so
 * that a mistake in a later operation is found before the first one is applied.
 * Everything is checked again at its turn, because the user can interfere.
 * Compares ids: Figma does not promise one object per node.
 */
async function rehearse(operations: Operation[], sources: SceneNode[]): Promise<void> {
  const parents = new Map<string, BaseNode>();
  const deleted = new Set<string>();
  /** Components in layers that were moved: a later delete may take them along, or no longer. */
  const moved: ComponentNode[] = [];
  const parentOf = (node: BaseNode) => parents.get(node.id) || node.parent;
  const isDeleted = (node: BaseNode) => isInside(node, (up) => deleted.has(up.id), parentOf);
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const path = `operations[${i}]`;
    const layer = sources[i];
    if (isDeleted(layer)) fail(`${path}.nodeId`, `layer "${op.nodeId}" has been removed by an earlier operation`);
    requireOwnLayer(layer, op, path);
    if (op.action === "delete") {
      const seen = new Set<string>();
      const going = [...componentsIn(layer), ...moved].filter((component) => {
        if (seen.has(component.id)) return false;
        seen.add(component.id);
        return !isDeleted(component) && isInside(component, (up) => up.id === layer.id, parentOf);
      });
      deleted.add(layer.id);
      // A single operation gets this check at its turn, before it writes.
      if (operations.length > 1 && !op.evenIfUsed) await requireUnused(layer, path, isDeleted, undefined, going);
      continue;
    }
    const key = op.before ? "before" : op.after ? "after" : "parentId";
    const id = op[key];
    let parent = parentOf(layer) as Container;
    if (id !== undefined) {
      const named = await figma.getNodeByIdAsync(id);
      if (!named) fail(`${path}.${key}`, `no node with id "${id}" exists in this file`);
      if (isDeleted(named)) fail(`${path}.${key}`, `layer "${id}" has been removed by an earlier operation`);
      if (instanceAround(named)) fail(`${path}.${key}`, INSIDE_INSTANCE);
      if (key === "parentId") parent = await resolveParent(id, `${path}.parentId`);
      else {
        if (named.id === layer.id) fail(`${path}.${key}`, "is the layer itself");
        parent = parentOf(named) as Container;
        if (!parent || parent.type === "DOCUMENT") fail(`${path}.${key}`, "is a page; pass a layer");
      }
      if (op.action === "move" && isInside(parent, (up) => up.id === layer.id, parentOf)) fail(`${path}.${key}`, "is inside the layer that is being moved");
    }
    if (op.action === "copy" && parent.type === "COMPONENT_SET" && !op.name) fail(`${path}.name`, NAMELESS_VARIANT);
    if ((op.x !== undefined || op.y !== undefined) && isPositioned(layer, parent)) fail(path, POSITIONED);
    if (op.action === "move") {
      parents.set(layer.id, parent);
      moved.push(...componentsIn(layer));
    }
  }
}

export interface EditedLayers {
  json: Json;
  /** Nodes to check and capture afterwards. */
  touched: SceneNode[];
}

export async function editLayers(params: CommandParams["edit_layers"], beginWrite: () => void): Promise<EditedLayers> {
  const results: Json[] = [];
  const touched: SceneNode[] = [];
  // An absent ID late in a batch must not cause an undo of earlier moves
  // and unrelated edits. Still resolve placement against the live tree.
  const sources: SceneNode[] = [];
  for (let i = 0; i < params.operations.length; i++) {
    const op = params.operations[i];
    const path = `operations[${i}]`;
    const node = await figma.getNodeByIdAsync(op.nodeId);
    if (!node) fail(`${path}.nodeId`, `no node with id "${op.nodeId}" exists in this file`);
    if (node.type === "PAGE" || node.type === "DOCUMENT") fail(`${path}.nodeId`, "is a page; this tool works on layers");
    sources.push(node as SceneNode);
  }
  await rehearse(params.operations, sources);
  for (let i = 0; i < params.operations.length; i++) {
    const op = params.operations[i];
    const path = `operations[${i}]`;
    const layer = sources[i];
    if (layer.removed) fail(`${path}.nodeId`, `layer "${op.nodeId}" has been removed`);
    requireOwnLayer(layer, op, path);

    if (op.action === "delete") {
      if (!op.evenIfUsed) await requireUnused(layer, path);
      const parent = layer.parent;
      results.push({ action: "delete", nodeId: layer.id, name: layer.name });
      beginWrite();
      layer.remove();
      if (parent && parent.type !== "PAGE" && parent.type !== "DOCUMENT") touched.push(parent as SceneNode);
      continue;
    }

    const destination = await destinationOf(op, layer, path);
    const { parent } = destination;
    const toPage = parent.type === "PAGE";
    const place = (moved: SceneNode, nth: number, before: { x: number; y: number } | undefined) => {
      if (isPositioned(moved, parent)) {
        if (op.x !== undefined || op.y !== undefined) fail(path, POSITIONED);
        return;
      }
      const spot = before || { x: moved.x, y: moved.y };
      moved.x = (op.x !== undefined ? op.x : spot.x) + (op.x !== undefined ? nth * (moved.width + 40) : 0);
      moved.y = op.y !== undefined ? op.y : spot.y;
    };

    if (op.action === "copy") {
      if (parent.type === "COMPONENT_SET" && !op.name) fail(`${path}.name`, NAMELESS_VARIANT);
      const ids: string[] = [];
      for (let nth = 0; nth < (op.count || 1); nth++) {
        const spot = toPage ? freeSpot(parent as PageNode) : { x: layer.x + 16 * (nth + 1), y: layer.y + 16 * (nth + 1) };
        beginWrite();
        const copy = await cloneInto(layer, parent, destination.index === undefined ? undefined : destination.index + nth);
        if (op.name) copy.name = op.name;
        place(copy, nth, spot);
        ids.push(copy.id);
        touched.push(copy);
      }
      results.push({ action: "copy", nodeId: layer.id, name: layer.name, copies: ids, parent: { id: parent.id, name: parent.name } });
      continue;
    }

    const spot = toPage && layer.parent !== parent ? freeSpot(parent as PageNode) : undefined;
    beginWrite();
    // With only x and y, the layer stays where it is in the layer order.
    if (parent !== layer.parent || destination.index !== undefined) placeAt(parent, layer, destination.index);
    if (op.name) layer.name = op.name;
    place(layer, 0, spot);
    touched.push(layer);
    results.push({
      action: "move",
      nodeId: layer.id,
      name: layer.name,
      parent: { id: parent.id, name: parent.name },
      index: parent.children.indexOf(layer),
      x: round(layer.x),
      y: round(layer.y),
    });
  }
  return { json: { done: results }, touched: touched.filter((node) => !node.removed) };
}
