// get_changes: what the user (or a colleague) changed since the agent last looked.
//
// Observed in Figma: `nodechange` events arrive in batches about 100 ms after the
// edit, and the plugin's own edits are reported as LOCAL, exactly like the user's.
// So local changes that arrive while a command is changing the file, or shortly
// after it, are taken to be the agent's. An edit the user makes in that same moment
// is missed; edits by other people (REMOTE) never are.

import type { CommandParams } from "../../src/protocol";
import { serializeEffect, serializePaints } from "./serialize";
import { orMixed, round, safe, type Json } from "./util";

const SETTLE_MS = 400;
const MAX_TRACKED = 2000;
const MAX_INDEXED = 5000;
/** Reported by Figma next to x, y and the like, without saying anything more. */
const NOISE: Record<string, boolean> = { relativeTransform: true, pluginData: true, autoRename: true };

interface Entry {
  id: string;
  type: string;
  name?: string;
  change: "created" | "changed" | "deleted";
  properties: Record<string, boolean>;
  remote: boolean;
}

let entries: Record<string, Entry> = {};
let order: string[] = [];
let dropped = 0;
let since = Date.now();
let agentEdits = 0;
let agentUntil = 0;
/** Names by id, so a deleted layer can still be named. */
const names: Record<string, string> = {};
let indexed = 0;
const watched: Record<string, boolean> = {};

export function agentEditStarted(): void {
  agentEdits++;
}

export function agentEditEnded(): void {
  agentEdits--;
  agentUntil = Date.now() + SETTLE_MS;
}

function remember(node: SceneNode): void {
  if (indexed >= MAX_INDEXED || names[node.id]) return;
  names[node.id] = node.name;
  indexed++;
  if (node.type === "INSTANCE" || !("children" in node)) return;
  for (const child of node.children) remember(child);
}

function onChange(event: NodeChangeEvent): void {
  const byAgent = agentEdits > 0 || Date.now() < agentUntil;
  for (const change of event.nodeChanges) {
    const { node } = change;
    if (!node.removed) {
      const name = safe(() => (node as SceneNode).name);
      if (name !== undefined) names[change.id] = name;
    }
    if (byAgent && change.origin !== "REMOTE") {
      // The agent deleted what the user had touched, or changed it since: not news any more.
      if (change.type === "DELETE") forget(change.id);
      continue;
    }
    const properties = change.type === "PROPERTY_CHANGE" ? change.properties.filter((p) => !NOISE[p]) : [];
    if (change.type === "PROPERTY_CHANGE" && properties.length === 0) continue;
    record(change.id, node.type, change.type, properties, change.origin === "REMOTE");
  }
}

function forget(id: string): void {
  if (!entries[id]) return;
  delete entries[id];
  order = order.filter((other) => other !== id);
}

function record(id: string, type: string, kind: "CREATE" | "DELETE" | "PROPERTY_CHANGE", properties: string[], remote: boolean): void {
  let entry = entries[id];
  // Made and removed again since the last look: nothing to report.
  if (entry && entry.change === "created" && kind === "DELETE") return forget(id);
  if (!entry) {
    if (order.length >= MAX_TRACKED) {
      dropped++;
      return;
    }
    entry = entries[id] = { id, type, change: "changed", properties: {}, remote };
    order.push(id);
  } else {
    // A read may still be resolving node ids. Keep its snapshot intact so
    // consuming the old value cannot erase an edit that arrived during it.
    entry = entries[id] = { ...entry, properties: { ...entry.properties } };
  }
  entry.remote = remote;
  if (kind === "CREATE") entry.change = "created";
  else if (kind === "DELETE") entry.change = "deleted";
  // Deleted and brought back with undo.
  else if (entry.change === "deleted") entry.change = "changed";
  for (const property of properties) entry.properties[property] = true;
}

/** Watches a page from now on. Pages the user has not opened are not loaded and cannot be watched. */
export function watchPage(page: PageNode): void {
  if (watched[page.id]) return;
  watched[page.id] = true;
  page.on("nodechange", onChange);
  // Not now: this runs while the plugin starts or the user switches pages.
  setTimeout(() => safe(() => page.children.forEach(remember)), 500);
}

/** The present value of the properties an agent is most likely to act on. */
function currentValues(node: SceneNode, properties: string[]): Json | undefined {
  const n = node as any;
  const out: Json = {};
  for (const property of properties) {
    const value = safe(() => n[property]);
    if (value === undefined) continue;
    if (property === "characters") out.text = String(value).slice(0, 500);
    else if (property === "fills" || property === "strokes") out[property] = serializePaints(value);
    else if (property === "effects" && Array.isArray(value)) out.effects = value.map(serializeEffect);
    else if (property === "parent") out.parent = value && { id: value.id, name: value.name };
    else if (typeof value === "number") out[property] = round(value);
    else if (typeof value === "boolean" || typeof value === "string" || value === figma.mixed) out[property] = orMixed(value);
  }
  return Object.keys(out).length ? out : undefined;
}

export async function getChanges(params: CommandParams["get_changes"]): Promise<Json> {
  const list: Json[] = [];
  let insideNew = 0;
  const snapshot = { ...entries };
  const ids = order.slice();
  for (const id of ids) {
    const entry = snapshot[id];
    const node = entry.change === "deleted" ? null : ((await figma.getNodeByIdAsync(id)) as SceneNode | null);
    // Undo can remove a layer without Figma saying so.
    if (!node && entry.change !== "deleted") continue;
    // A pasted screen reports every layer in it; the topmost one says enough.
    if (node && node.parent && snapshot[node.parent.id]?.change === "created" && entry.change === "created") {
      insideNew++;
      continue;
    }
    const path: string[] = [];
    let page: string | undefined;
    for (let current: BaseNode | null = node ? node.parent : null; current; current = current.parent) {
      if (current.type === "PAGE") {
        page = current.name;
        break;
      }
      path.unshift(current.name);
    }
    const properties = Object.keys(entry.properties);
    const item: Json = { change: entry.change, nodeId: id, name: node ? node.name : names[id], type: entry.type };
    if (path.length) item.path = path.join(" / ");
    if (page && page !== figma.currentPage.name) item.page = page;
    if (entry.remote) item.by = "someone else in this file";
    if (entry.change === "changed") {
      item.properties = properties;
      const now = node ? currentValues(node, properties) : undefined;
      if (now) item.now = now;
    }
    list.push(item);
  }
  const limit = Math.max(1, Math.min(500, params.limit || 100));
  const out: Json = { since: new Date(since).toISOString(), total: list.length, changes: list.slice(0, limit) };
  if (list.length > limit) out.omitted = list.length - limit;
  if (insideNew) out.note = `${insideNew} layer(s) inside newly created ones are not listed separately.`;
  if (dropped) out.dropped = `${dropped} more changed layers were not recorded (limit ${MAX_TRACKED}).`;
  if (!params.keep) {
    const pending = new Set(list.slice(limit).map((item) => item.nodeId));
    for (const id of ids) {
      if (entries[id] === snapshot[id] && !pending.has(id)) delete entries[id];
    }
    order = order.filter((id) => entries[id]);
    dropped = 0;
    if (!order.length) since = Date.now();
  }
  return out;
}
