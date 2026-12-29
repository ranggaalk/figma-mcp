// get_changes: what the user (or a colleague) changed since the agent last looked.
//
// Observed in Figma: `nodechange` events arrive in batches about 100 ms after the
// edit, and the plugin's own edits are reported as LOCAL, exactly like the user's.
// So local changes that arrive while a command is changing the file, or shortly
// after it, are taken to be the agent's. An edit the user makes in that same moment
// is missed; edits by other people (REMOTE) never are.
//
// Several agents can be connected. Each has its own list, so one that looks does
// not take the news from the others, and what one agent did is news for the rest.

import type { CommandParams } from "../../src/protocol";
import { clientName } from "./clients";
import { aboutCursor } from "./cursors";
import { serializeEffect, serializePaints } from "./serialize";
import { orMixed, round, safe, type Json } from "./util";

const SETTLE_MS = 400;
/** By then Figma has reported an edit, so the changes of two agents do not run together. */
const REPORT_MS = 250;
const MAX_TRACKED = 2000;
const MAX_INDEXED = 5000;
/** Lists kept, also for agents that are away and may come back. */
const MAX_AGENTS = 20;
/** Reported by Figma next to x, y and the like, without saying anything more. */
const NOISE: Record<string, boolean> = { relativeTransform: true, pluginData: true, autoRename: true };

interface Entry {
  id: string;
  type: string;
  name?: string;
  change: "created" | "changed" | "deleted";
  properties: Record<string, boolean>;
  remote: boolean;
  /** The agent that made the change, when it was not the user. */
  agent?: string;
}

interface Tracker {
  entries: Record<string, Entry>;
  order: string[];
  dropped: number;
  since: number;
}
const newTracker = (): Tracker => ({ entries: {}, order: [], dropped: 0, since: Date.now() });

/** Everything the user did since the plugin started. An agent that connects later begins with a copy. */
const fromStart = newTracker();
/** Per agent: what the user did, and what the other agents did. */
const trackers = new Map<string | undefined, { user: Tracker; agents: Tracker }>();
let agentEdits = 0;
let agentUntil = 0;
let editor: string | undefined;
let editEnded = 0;
/** Names by id, so a deleted layer can still be named. */
const names: Record<string, string> = {};
let indexed = 0;
export const lastName = (id: string): string | undefined => names[id];

/** Other modules that follow what changes on the pages. */
const followers: Array<(change: NodeChange, byAgent: boolean) => void> = [];
export const onNodeChange = (follower: (change: NodeChange, byAgent: boolean) => void) => { followers.push(follower); };

const watched: Record<string, boolean> = {};

/** The lists of an agent, which start here if it has none. */
function trackFor(client: string | undefined): { user: Tracker; agents: Tracker } {
  let own = trackers.get(client);
  if (!own) {
    own = { user: { ...fromStart, entries: { ...fromStart.entries }, order: fromStart.order.slice() }, agents: newTracker() };
    trackers.set(client, own);
  }
  return own;
}

/** From ui.html: who is connected now. Drops the oldest lists of agents that left. */
export function trackAgents(clients: string[]): void {
  clients.forEach(trackFor);
  for (const client of Array.from(trackers.keys())) {
    if (trackers.size <= MAX_AGENTS) return;
    if (!client || !clients.includes(client)) trackers.delete(client);
  }
}

export function agentEditStarted(client: string | undefined): void {
  agentEdits++;
  editor = client;
  trackFor(client);
}

export function agentEditEnded(): void {
  agentEdits--;
  editEnded = Date.now();
  agentUntil = editEnded + SETTLE_MS;
}

/** What to wait for before an edit by `client`: Figma still has to report what another agent just did. */
export function othersReported(client: string | undefined): Promise<void> | undefined {
  const left = editEnded + REPORT_MS - Date.now();
  return editEnded && editor !== client && left > 0 ? new Promise((resolve) => setTimeout(resolve, left)) : undefined;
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
    if (aboutCursor(change)) continue;
    const { node } = change;
    for (const follower of followers) follower(change, byAgent && change.origin !== "REMOTE");
    if (!node.removed) {
      const name = safe(() => (node as SceneNode).name);
      if (name !== undefined) names[change.id] = name;
    }
    if (byAgent && change.origin !== "REMOTE") {
      // The agent deleted what the user had touched, or changed it since: not news any more.
      if (change.type === "DELETE") for (const tracker of userTrackers()) forget(tracker, change.id);
      if (trackers.size < 2) continue;
    }
    const properties = change.type === "PROPERTY_CHANGE" ? change.properties.filter((p) => !NOISE[p]) : [];
    if (change.type === "PROPERTY_CHANGE" && properties.length === 0) continue;
    if (byAgent && change.origin !== "REMOTE") {
      trackers.forEach((own, client) => {
        if (client !== editor) record(own.agents, change.id, node.type, change.type, properties, false, clientName(editor));
      });
      continue;
    }
    for (const tracker of userTrackers()) record(tracker, change.id, node.type, change.type, properties, change.origin === "REMOTE");
  }
}

const userTrackers = () => [fromStart, ...Array.from(trackers.values()).map((own) => own.user)];

function forget(tracker: Tracker, id: string): void {
  if (!tracker.entries[id]) return;
  delete tracker.entries[id];
  tracker.order = tracker.order.filter((other) => other !== id);
}

function record(
  tracker: Tracker, id: string, type: string, kind: "CREATE" | "DELETE" | "PROPERTY_CHANGE", properties: string[], remote: boolean, agent?: string,
): void {
  const { entries } = tracker;
  let entry = entries[id];
  // Made and removed again since the last look: nothing to report.
  if (entry && entry.change === "created" && kind === "DELETE") return forget(tracker, id);
  if (!entry) {
    if (tracker.order.length >= MAX_TRACKED) {
      tracker.dropped++;
      return;
    }
    entry = entries[id] = { id, type, change: "changed", properties: {}, remote };
    tracker.order.push(id);
  } else {
    // A read may still be resolving node ids. Keep its snapshot intact so
    // consuming the old value cannot erase an edit that arrived during it.
    entry = entries[id] = { ...entry, properties: { ...entry.properties } };
  }
  entry.remote = remote;
  entry.agent = agent;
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

export async function getChanges(params: CommandParams["get_changes"], client: string | undefined): Promise<Json> {
  const own = trackFor(client);
  const out = await report(own.user, params);
  const others = await report(own.agents, params);
  if (others.total) out.byOtherAgents = others;
  return out;
}

async function report(tracker: Tracker, params: CommandParams["get_changes"]): Promise<Json> {
  const { entries } = tracker;
  const list: Json[] = [];
  let insideNew = 0;
  const snapshot = { ...entries };
  const ids = tracker.order.slice();
  // Found in Figma: a layer removed just now is looked for on Figma's server.
  // That takes 0.2 seconds, or 10 and then an error if the connection is bad.
  const nodes = await Promise.all(ids.map((id) => (snapshot[id].change === "deleted" ? null : figma.getNodeByIdAsync(id).catch(() => null))));
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const entry = snapshot[id];
    const node = nodes[i] as SceneNode | null;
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
    if (entry.agent) item.by = entry.agent;
    else if (entry.remote) item.by = "someone else in this file";
    if (entry.change === "changed") {
      item.properties = properties;
      const now = node ? currentValues(node, properties) : undefined;
      if (now) item.now = now;
    }
    list.push(item);
  }
  const limit = Math.max(1, Math.min(500, params.limit || 100));
  const out: Json = { since: new Date(tracker.since).toISOString(), total: list.length, changes: list.slice(0, limit) };
  if (list.length > limit) out.omitted = list.length - limit;
  if (insideNew) out.note = `${insideNew} layer(s) inside newly created ones are not listed separately.`;
  if (tracker.dropped) out.dropped = `${tracker.dropped} more changed layers were not recorded (limit ${MAX_TRACKED}).`;
  if (!params.keep) {
    const pending = new Set(list.slice(limit).map((item) => item.nodeId));
    for (const id of ids) {
      if (entries[id] === snapshot[id] && !pending.has(id)) delete entries[id];
    }
    tracker.order = tracker.order.filter((id) => entries[id]);
    tracker.dropped = 0;
    if (!tracker.order.length) tracker.since = Date.now();
  }
  return out;
}
