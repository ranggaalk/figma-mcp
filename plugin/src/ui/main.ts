// The plugin window. It owns the sockets to the agents' servers, passes messages
// between them and the main thread, and shows what goes by.

import { DEFAULT_PORT, LAST_PORT, type AgentInfo } from "../../../src/protocol";
import type { ActivityMessage, Picture } from "../activity-types";
import { images, PATIENCE_MS, type Call, type Shown } from "./calls";
import { describe, Page, tabOf, type State } from "./view";
import { TOOL_OF } from "./words";

/** One server per agent session, on the first free port of these. */
const PORTS = Array.from({ length: LAST_PORT - DEFAULT_PORT + 1 }, (_, i) => DEFAULT_PORT + i);
const RETRY_MS = 2000;
const FULL_HEIGHT = 600;
const MAX_CALLS = 120;
/** Pictures are large. Older calls keep their words. */
const MAX_PICTURED = 16;

interface Link {
  port: number;
  socket: WebSocket;
  agent: AgentInfo | null;
  /**
   * What the main thread knows this agent by. The port alone would hand what it
   * remembers of an agent to the next one on that port.
   */
  client: string;
}

const links = new Map<number, Link>();
/** Commands on their way, by id. */
const inflight = new Map<string, { link: Link; call: Call; command: string; params: unknown }>();
const callById = new Map<string, Call>();
/** Which call a command belonged to, also after its reply: pictures come later. */
const callByCommand = new Map<string, Call>();
const state: State = { agents: [], calls: [], showBefore: false, compact: false, cursors: false, firstPort: PORTS[0] };

const nameOf = (link: Link) => link.agent?.name || "Agent";

function toPlugin(message: unknown): void {
  parent.postMessage({ pluginMessage: message }, "*");
}

// -------------------------------------------------------------------- calls

function newCall(link: Link, id: string, tool: string, args: Call["args"]): Call {
  const call: Call = { id, client: link.client, agent: nameOf(link), tool, args, params: undefined, commands: 0, started: Date.now(), layers: {} };
  callById.set(id, call);
  state.calls.push(call);
  if (state.calls.length > MAX_CALLS) forget(state.calls.shift()!);
  return call;
}

function dropPictures(call: Call): void {
  for (const picture of [call.before, call.after]) if (picture) images.delete(picture.image);
  call.before = call.after = undefined;
}

function forget(call: Call): void {
  dropPictures(call);
  callById.delete(call.id);
  for (const [id, other] of callByCommand) if (other === call) callByCommand.delete(id);
}

function endCall(call: Call, error?: string): void {
  if (call.ended !== undefined) return;
  call.ended = Date.now();
  if (error !== undefined) call.error = error;
}

/** The result without what is only for the agent: images can be megabytes. */
function light(value: any, depth = 0): any {
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) : value;
  if (typeof value !== "object" || value === null) return value;
  if (depth > 4) return undefined;
  if (Array.isArray(value)) return value.slice(0, 60).map((item) => light(item, depth + 1));
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "base64").map(([key, item]) => [key, light(item, depth + 1)]));
}

let imageCount = 0;
function shownOf(picture: Picture): Shown {
  const { bytes, ...rest } = picture;
  const image = String(++imageCount);
  images.set(image, new Blob([bytes as BlobPart], { type: "image/png" }));
  return { ...rest, image };
}

function onActivity(message: ActivityMessage): void {
  const call = callByCommand.get(message.id);
  if (!call) return;
  if (message.about) {
    call.layers = { ...call.layers, ...message.about.layers };
    call.page = message.about.page;
  }
  if (message.running) call.turn = Date.now();
  if (message.done !== undefined) call.done = message.done;
  if (message.changes) call.changes = message.changes;
  if (message.total !== undefined) call.total = message.total;
  if (message.left) call.left = message.left;
  if (message.beforeBoxes) call.beforeBoxes = message.beforeBoxes;
  for (const when of ["before", "after"] as const) {
    const picture = message[when];
    if (!picture) continue;
    if (call[when]) images.delete(call[when].image);
    call[when] = shownOf(picture);
  }
  if (message.before || message.after) {
    const pictured = state.calls.filter((item) => item.before || item.after);
    for (const old of pictured.slice(0, -MAX_PICTURED)) dropPictures(old);
  }
}

// ------------------------------------------------------------------- agents

/** The main thread keeps apart what each agent did and has seen. */
function agentsChanged(): void {
  const all = Array.from(links.values()).sort((a, b) => a.port - b.port);
  toPlugin({ type: "agents", agents: all.map((link) => ({ client: link.client, name: nameOf(link) })) });
  const names = all.map(nameOf);
  state.agents = all.map((link) => ({
    client: link.client, name: nameOf(link), port: link.port, folder: link.agent?.folder,
    label: names.filter((name) => name === nameOf(link)).length > 1 ? `${nameOf(link)} ${link.port}` : nameOf(link),
  }));
  state.nextPort = PORTS.find((port) => !links.has(port));
  draw();
}

// Figma stops rendering (and exports hang) while its window is hidden, so the
// main thread needs to know.
function reportVisibility(): void {
  toPlugin({ type: "visibility", hidden: document.hidden });
}
document.addEventListener("visibilitychange", reportVisibility);

function onServer(link: Link, message: any): void {
  if (message.type === "agent") {
    link.agent = message.agent;
    const old = link.client;
    if (typeof message.session === "string") link.client = link.port + "/" + message.session.slice(0, 64);
    // Calls that came in before it said its name.
    for (const call of state.calls) if (call.client === old && call.ended === undefined) Object.assign(call, { client: link.client, agent: nameOf(link) });
    return agentsChanged();
  }
  if (message.type === "call") {
    newCall(link, message.id, String(message.tool), message.args ?? {});
    return draw();
  }
  if (message.type === "called") {
    const call = callById.get(message.id);
    if (call) endCall(call, message.error);
    return draw();
  }
  if (!["command", "start", "cancel"].includes(message.type)) return;
  if (message.type === "command") {
    const known = callById.get(message.call);
    const call = known && known.client === link.client ? known : newCall(link, message.id, TOOL_OF[message.command] ?? message.command, {});
    // sync_copy reads first, and what it then writes is the news.
    call.command = message.command;
    call.params = message.params;
    call.commands++;
    // The server sends this list with what has to wait in line.
    if (Array.isArray(message.overlaps)) {
      call.queued = Date.now();
      // Something new is going on: back to the present.
      state.pinned = undefined;
    }
    inflight.set(message.id, { link, call, command: message.command, params: message.params });
    callByCommand.set(message.id, call);
    draw();
    setTimeout(draw, PATIENCE_MS + 10);
  }
  // Last, so that a server cannot speak for another agent.
  toPlugin({ ...message, client: link.client });
}

function connect(port: number): void {
  const socket = new WebSocket("ws://localhost:" + port);
  const link: Link = { port, socket, agent: null, client: String(port) };
  let closed = false;

  socket.onopen = () => {
    links.set(port, link);
    agentsChanged();
    // The main thread answers with a hello, which goes to every server.
    toPlugin({ type: "ws-open", startPermits: true, activity: true });
    reportVisibility();
  };

  socket.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message && typeof message === "object") onServer(link, message);
  };

  socket.onclose = () => {
    if (closed) return;
    closed = true;
    if (links.get(port) === link) {
      links.delete(port);
      // Only this agent's commands. The others go on.
      for (const [id, request] of Array.from(inflight)) {
        if (request.link !== link) continue;
        inflight.delete(id);
        toPlugin({ type: "cancel", id });
      }
      for (const call of state.calls) if (call.client === link.client) endCall(call, "The agent disconnected.");
      agentsChanged();
    }
    setTimeout(() => connect(port), RETRY_MS);
  };
}

function send(link: Link, payload: unknown): void {
  if (link.socket.readyState === WebSocket.OPEN) link.socket.send(JSON.stringify(payload));
}

// Replies from the plugin's main thread, for the server that asked.
window.onmessage = (event: MessageEvent) => {
  const message = event.data && event.data.pluginMessage;
  if (!message) return;
  if (message.type === "activity") {
    onActivity(message);
    return draw();
  }
  if (message.type === "window") {
    state.compact = message.compact === true;
    state.cursors = message.cursors === true;
    return draw();
  }
  const payload = message.type === "to-server" && message.payload;
  if (!payload) return;
  if (payload.type === "hello") {
    links.forEach((link) => send(link, payload));
    return;
  }
  const request = inflight.get(payload.id);
  if (!request) return;
  // A start request is not a reply. Keep tracking it through disconnects.
  if (payload.type !== "ready") {
    inflight.delete(payload.id);
    const { call } = request;
    if (payload.ok) call.result = light(payload.result);
    // Without a "called" to follow, this is the end of it.
    if (call.id === payload.id) endCall(call, payload.ok ? undefined : String(payload.error ?? ""));
    draw();
  }
  send(request.link, payload);
};

// ------------------------------------------------------------------ the page

const page = new Page(document.getElementById("app")!);
let height = 0;
let told = "";
let drawing = false;
let ticking: ReturnType<typeof setTimeout> | undefined;

function draw(): void {
  if (drawing) return;
  drawing = true;
  setTimeout(() => {
    drawing = false;
    drawNow();
  }, 16);
}

function drawNow(): void {
  const now = Date.now();
  const { parts, full } = describe(state, now);
  page.show(parts, full);
  const wanted = full ? FULL_HEIGHT : document.getElementById("app")!.offsetHeight;
  const { compact, cursors } = state;
  if ((wanted && wanted !== height) || told !== `${compact} ${cursors}`) {
    toPlugin({ type: "window", compact, cursors, height: wanted || undefined });
    [height, told] = [wanted, `${compact} ${cursors}`];
  }
  // Seconds pass while something runs, and an agent is done "working" shortly after.
  const last = state.calls[state.calls.length - 1];
  clearTimeout(ticking);
  if (last && (state.calls.some((call) => call.ended === undefined) || now - last.ended! < 5000)) ticking = setTimeout(draw, 1000);
}

const save = () => toPlugin({ type: "window", compact: state.compact, cursors: state.cursors, save: true });

function act(name: string): void {
  const [verb, ...rest] = name.split(":");
  const what = rest.join(":");
  if (verb === "tab") {
    Object.assign(state, { tab: what, pinned: undefined, showBefore: false });
  } else if (verb === "pin") {
    const call = callById.get(what);
    if (!call) return;
    Object.assign(state, { pinned: what, showBefore: false });
    // From the list of everyone, to the agent that did it.
    if (state.agents.some((agent) => agent.client === call.client)) state.tab = call.client;
  } else if (verb === "when") state.showBefore = what === "Sebelum";
  else if (verb === "show") return toPlugin({ type: "show", nodeId: what });
  else if (verb === "compact") {
    state.compact = what === "on";
    save();
  } else if (verb === "cursors") {
    state.cursors = what === "on";
    save();
  }
  drawNow();
}

const root = document.getElementById("app")!;
root.addEventListener("click", (event) => {
  const target = (event.target as Element).closest("[data-act]");
  if (target) act(target.getAttribute("data-act")!);
});
root.addEventListener("keydown", (event) => {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  if (!step || (event.target as Element).getAttribute("role") !== "tab") return;
  const keys = [...(state.agents.length > 1 ? ["all"] : []), ...state.agents.map((agent) => agent.client)];
  act("tab:" + keys[(keys.indexOf(tabOf(state)) + step + keys.length) % keys.length]);
  root.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
});

toPlugin({ type: "window-ready" });
drawNow();
PORTS.forEach(connect);
