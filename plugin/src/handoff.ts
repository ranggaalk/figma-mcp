// prepare_handoff: Dev Mode notes, "Ready for dev" status and links to code.
// link_prototype: connecting layers to the screens they open.

import type { CommandParams } from "../../src/protocol";
import { prepareAnnotation } from "./helpers";
import { layerPath, pageNodeOf } from "./layers";
import { Run } from "./run";
import { errorMessage, safe, type Json } from "./util";
import { fail } from "./validate";

async function layer(nodeId: string, path: string): Promise<SceneNode> {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) fail(path, `no node with id "${nodeId}" exists in this file`);
  if (node.type === "PAGE" || node.type === "DOCUMENT") fail(path, "is a page; pass a layer");
  return node as SceneNode;
}

const underPage = (node: SceneNode) => !!node.parent && (node.parent.type === "PAGE" || node.parent.type === "SECTION");

/** The frame Figma lets carry a status: directly on the page, or in a section. */
function screenOf(node: SceneNode): SceneNode {
  let current = node;
  while (!underPage(current) && current.parent && current.parent.type !== "DOCUMENT") current = current.parent as SceneNode;
  return current;
}

const STATUS = { ready: "READY_FOR_DEV", completed: "COMPLETED" } as const;

export async function prepareHandoff(params: CommandParams["prepare_handoff"]): Promise<{ json: Json; touched: SceneNode[] }> {
  const out: Json = {};
  const touched: SceneNode[] = [];
  const target = params.nodeId === undefined ? undefined : await layer(params.nodeId, "nodeId");

  if (params.status !== undefined) {
    if (!target) throw new Error("Pass the nodeId of the screen.");
    if (!underPage(target)) {
      const screen = screenOf(target);
      fail("nodeId", `"${target.name}" is inside another frame, and Figma only gives a status to frames directly on the page or in a section. Use "${screen.name}" (${screen.id})`);
    }
    if (!("devStatus" in target)) fail("nodeId", `a ${target.type} cannot have a Dev Mode status`);
    out.status = { nodeId: target.id, name: target.name, status: params.status };
    touched.push(target);
  }

  // Resolve every target before adding any links. A later invalid node must
  // not leave earlier links behind outside Figma's undo history.
  const targets: SceneNode[] = [];
  for (const link of params.links || []) {
    const node = link.nodeId === undefined ? target : await layer(link.nodeId, `links[${targets.length}].nodeId`);
    if (!node) throw new Error("Pass the nodeId of the screen.");
    targets.push(node);
  }

  const notes: Json[] = [];
  const writes: (() => void)[] = [];
  for (let i = 0; i < (params.notes || []).length; i++) {
    const note = (params.notes || [])[i];
    const node = await layer(note.nodeId, `notes[${i}].nodeId`);
    const present = () => (safe(() => (node as FrameNode).annotations) || [])
      .some((a) => (a.labelMarkdown || a.label || "").trim() === note.text.trim());
    // The same handoff can be prepared twice without doubling every note.
    const item: Json = { nodeId: node.id, name: node.name };
    notes.push(item);
    if (present()) {
      item.alreadyThere = true;
      continue;
    }
    const apply = await prepareAnnotation(node, note.text, note.category, `notes[${i}]`);
    writes.push(() => {
      if (present()) item.alreadyThere = true;
      else touched.push(apply());
    });
  }
  for (const write of writes) write();
  if (notes.length) out.notes = notes;

  // After the notes: Figma ends the undo step when a status is set, so this keeps them in one.
  if (params.status !== undefined && target) {
    const type = params.status === "none" ? undefined : STATUS[params.status];
    (target as FrameNode).devStatus = !type ? null : params.statusNote ? { type, description: params.statusNote } : { type };
  }

  // Links last, and never as a reason to fail: Figma stores them outside the document,
  // so undo does not take them back, and some plans refuse them.
  const links: Json[] = [];
  for (let i = 0; i < (params.links || []).length; i++) {
    const link = (params.links || [])[i];
    const node = targets[i];
    const item: Json = { nodeId: node.id, name: node.name, url: link.url };
    try {
      const present = await (node as FrameNode).getDevResourcesAsync();
      if (present.some((resource) => resource.url === link.url)) item.alreadyThere = true;
      else await (node as FrameNode).addDevResourceAsync(link.url, link.name || link.url);
    } catch (err) {
      const message = errorMessage(err);
      item.failed = /403|401/.test(message)
        ? "Figma refused it. Dev resources need a file and a plan where you can use Dev Mode; put the link in a note instead."
        : message;
    }
    links.push(item);
  }
  if (links.length) out.links = links;
  if (!Object.keys(out).length) throw new Error("Nothing to do: pass status, notes or links.");
  return { json: out, touched };
}

// ------------------------------------------------------------- prototype

type LinkSpec = CommandParams["link_prototype"]["links"][number];

const TRIGGERS: Record<LinkSpec["on"], string> = { click: "ON_CLICK", hover: "ON_HOVER", press: "ON_PRESS", delay: "AFTER_TIMEOUT" };
const NAVIGATION: Record<string, Navigation> = { navigate: "NAVIGATE", overlay: "OVERLAY", swap: "SWAP", scroll: "SCROLL_TO", "change-to": "CHANGE_TO" };
const SIMPLE: Record<string, string> = { dissolve: "DISSOLVE", "smart-animate": "SMART_ANIMATE" };
const DIRECTIONAL: Record<string, string> = { "move-in": "MOVE_IN", "move-out": "MOVE_OUT", push: "PUSH", "slide-in": "SLIDE_IN", "slide-out": "SLIDE_OUT" };

function transitionOf(link: LinkSpec, path: string): Transition | null {
  const name = link.animation;
  if (name === "instant") return null;
  const common = { easing: { type: "EASE_OUT" as const }, duration: (link.duration !== undefined ? link.duration : 300) / 1000 };
  if (link.action === "scroll") return { type: "SCROLL_ANIMATE", ...common };
  if (SIMPLE[name]) return { type: SIMPLE[name] as "DISSOLVE", ...common };
  // Found in Figma: overlays move in and out, but do not push or slide.
  if (link.action === "overlay" && name !== "move-in" && name !== "move-out") fail(`${path}.animation`, 'overlays can use "instant", "dissolve", "move-in" or "move-out"');
  return { type: DIRECTIONAL[name] as "MOVE_IN", direction: (link.direction || "left").toUpperCase() as "LEFT", matchLayers: false, ...common };
}

function actionOf(link: LinkSpec, from: SceneNode, to: SceneNode | undefined, path: string): Action {
  if (link.action === "back" || link.action === "close") return { type: link.action === "back" ? "BACK" : "CLOSE" };
  if (link.action === "url") {
    if (!link.url) fail(`${path}.url`, "is needed to open a web page");
    return { type: "URL", url: link.url };
  }
  if (!to) fail(`${path}.to`, "is needed: the id of the screen to open");
  if (pageNodeOf(to) !== pageNodeOf(from)) fail(`${path}.to`, `"${to.name}" is on another page; prototype links stay within one page`);
  if (link.action === "navigate" || link.action === "overlay" || link.action === "swap") {
    if (!underPage(to)) {
      const screen = screenOf(to);
      fail(`${path}.to`, `"${to.name}" is inside "${screen.name}"; links open whole screens. Use ${screen.id}`);
    }
    if (screenOf(from) === to) fail(`${path}.to`, `"${from.name}" is already on that screen`);
  }
  return { type: "NODE", destinationId: to.id, navigation: NAVIGATION[link.action], transition: transitionOf(link, path), resetScrollPosition: link.action === "navigate" };
}

export async function linkPrototype(params: CommandParams["link_prototype"], beginWrite: () => void): Promise<Json> {
  const plans = [];
  for (let i = 0; i < params.links.length; i++) {
    const link = params.links[i];
    const path = `links[${i}]`;
    const from = await layer(link.from, `${path}.from`);
    if (!("setReactionsAsync" in from)) fail(`${path}.from`, `a ${from.type} cannot have prototype links`);
    const source = from as FrameNode;
    if (link.on === "delay" && !underPage(source)) {
      const screen = screenOf(source);
      fail(`${path}.from`, `a link after a delay belongs to a whole screen. Use "${screen.name}" (${screen.id})`);
    }
    const to = link.to ? await layer(link.to, `${path}.to`) : undefined;
    const action = link.action === "none" ? undefined : actionOf(link, source, to, path);
    plans.push({ source, to, link, path, action });
  }
  const start = params.startAt ? await layer(params.startAt, "startAt") : undefined;
  if (start && !underPage(start)) fail("startAt", `"${start.name}" is not a screen; use ${screenOf(start).id}`);

  // Resolve every ID before writing. Read reactions just before each setter
  // so multiple triggers on the same source preserve earlier links.
  const out: Json[] = [];
  for (const { source, to, link, path, action } of plans) {
    const type = TRIGGERS[link.on];
    const kept = (source.reactions || []).filter((reaction) => !reaction.trigger || reaction.trigger.type !== type);
    const replaced = (source.reactions || []).length - kept.length;
    let trigger: Trigger = { type } as Trigger;
    if (link.on === "delay") trigger = { type: "AFTER_TIMEOUT", timeout: (link.delay !== undefined ? link.delay : 800) / 1000 };
    let next: Reaction[] = kept.map(({ trigger, actions, action }) => ({ trigger, actions: actions || (action ? [action] : []) }));
    if (action) next = next.concat({ trigger, actions: [action] });
    beginWrite();
    try {
      await Run.write(source.setReactionsAsync(next));
    } catch (err) {
      fail(path, `Figma refused this link: ${errorMessage(err)}`);
    }
    const item: Json = { from: { id: source.id, path: layerPath(source) }, on: link.on, action: link.action };
    if (to) item.to = { id: to.id, name: to.name };
    if (replaced) item.replaced = replaced;
    out.push(item);
  }
  const json: Json = { links: out };
  if (start) {
    const node = start;
    const page = pageNodeOf(node) as PageNode;
    if (!page.flowStartingPoints.some((point) => point.nodeId === node.id)) {
      beginWrite();
      page.flowStartingPoints = [...page.flowStartingPoints.map(({ nodeId, name }) => ({ nodeId, name })), { nodeId: node.id, name: params.flowName || node.name }];
    }
    json.startsAt = { id: node.id, name: node.name };
  }
  return json;
}
