// Test harness: a real MCP client talking to the real server (dist/server.js),
// which talks over WebSocket to the real plugin code (plugin/code.js) running
// against the mocked Figma API.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";
import { createMockFigma } from "./mock-figma.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Each test file has its own port; the offset lets two runners (Bun and Node) work at the same time. */
export const testPort = (port) => port + Number(process.env.TEST_PORT_OFFSET ?? 0);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function textOf(result) {
  return result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

/** Parses the first text block of a tool result as JSON. */
export function jsonOf(result) {
  const first = result.content.find((c) => c.type === "text");
  try {
    return JSON.parse(first.text);
  } catch {
    throw new Error("Tool result is not JSON:\n" + textOf(result));
  }
}

export function imageOf(result) {
  return result.content.find((c) => c.type === "image");
}

export async function startServer({ port, env = {}, clientInfo = { name: "test", version: "0" }, cwd }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ROOT + "dist/server.js"],
    env: { ...process.env, FIGMA_BRIDGE_PORT: String(port), ...env },
    stderr: "pipe",
    ...(cwd ? { cwd } : {}),
  });
  const client = new Client(clientInfo);
  await client.connect(transport);
  return {
    client,
    call: (name, args = {}) => client.callTool({ name, arguments: args }),
    close: () => client.close(),
  };
}

/** The real server, fed raw lines, so a test controls every byte on stdin. */
export async function rawServer(port) {
  const child = spawn(process.execPath, [ROOT + "dist/server.js"], {
    env: { ...process.env, FIGMA_BRIDGE_PORT: String(port) }, stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const responses = new Map();
  let log = "";
  child.stderr.on("data", (data) => { log += data; });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    responses.set(message.id, message);
  });
  const write = (data) => new Promise((resolve) => child.stdin.write(data, resolve));
  const reply = async (id) => {
    for (let i = 0; i < 800 && !responses.has(id); i++) await sleep(10);
    assert.ok(responses.has(id), "missing MCP response " + id);
    return responses.get(id);
  };
  const line = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
  await write(line(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } }));
  await reply(1);
  await write(line(undefined, "notifications/initialized", {}));
  return { child, closed, write, reply, line, responses, log: () => log, close: () => { child.kill(); return closed; } };
}

// Origins go in `headers`, not the `origin` option: under Bun, `import "ws"`
// gives Bun's own client, which ignores `origin` and sends no Origin header.

/** Opens one WebSocket connection; resolves true when accepted, false when refused. */
export function tryConnect(port, origin) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: origin } });
    ws.on("open", () => {
      ws.close();
      resolve(true);
    });
    ws.on("error", () => resolve(false));
    ws.on("unexpected-response", () => resolve(false));
  });
}

/**
 * Runs plugin/code.js against a mocked `figma` and connects it the way
 * ui.html does. Retries until the server is listening.
 */
export async function connectPlugin({ port, figma = createMockFigma(), origin = "null", helloVersion, clock = Date } = {}) {
  const code = readFileSync(ROOT + "plugin/code.js", "utf8");
  new Function("figma", "__html__", "Date", code)(figma, "", clock);
  return attachSocket(port, figma, origin, helloVersion);
}

/** Reconnecting the iframe's socket keeps the main plugin thread alive. */
async function attachSocket(port, figma, origin, helloVersion) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: origin } });
    const opened = await new Promise((resolve) => {
      ws.on("open", () => resolve(true));
      ws.on("error", () => resolve(false));
    });
    if (!opened) {
      await sleep(100);
      continue;
    }
    figma.ui.postMessage = (msg) => {
      if (msg.type !== "to-server" || ws.readyState !== WebSocket.OPEN) return;
      let payload = msg.payload;
      if (helloVersion && payload.type === "hello") payload = { ...payload, info: { ...payload.info, pluginVersion: helloVersion } };
      ws.send(JSON.stringify(payload));
    };
    ws.on("message", (data) => figma.ui.onmessage(JSON.parse(data.toString())));
    figma.ui.onmessage({ type: "ws-open", startPermits: true });
    figma.ui.onmessage({ type: "visibility", hidden: false });
    await sleep(50);
    return {
      ws,
      figma,
      reconnect: () => attachSocket(port, figma, origin, helloVersion),
      setHidden: (hidden) => figma.ui.onmessage({ type: "visibility", hidden }),
      close: () =>
        new Promise((resolve) => {
          if (ws.readyState === WebSocket.CLOSED) return resolve();
          ws.once("close", resolve);
          ws.close();
        }),
    };
  }
  throw new Error(`Could not connect to the bridge on port ${port}`);
}

/** Just enough of a page for the plugin window. */
export class FakeElement {
  attributes = {};
  children = [];
  className = "";
  listeners = {};
  style = { setProperty: (name, value) => { this.style[name] = value; } };
  // The height of what is in it, for the small window.
  offsetHeight = 72;
  constructor(tagName) { this.tagName = tagName; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...items) { for (const item of items) { item.parent = this; this.children.push(item); } }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  replaceWith(other) { other.parent = this.parent; this.parent.children[this.parent.children.indexOf(this)] = other; }
  remove() { this.parent.children = this.parent.children.filter((other) => other !== this); }
  contains(other) { return this === other || this.children.some((child) => child.contains?.(other)); }
  get textContent() { return this.children.map((child) => (child instanceof FakeElement ? child.textContent : child.text)).join(" ").replace(/\s+/g, " ").trim(); }
  get all() { return this.children.flatMap((child) => (child instanceof FakeElement ? [child, ...child.all] : [])); }
  /** Knows [name] and [name="value"] only. */
  querySelectorAll(selector) {
    const [, name, value] = selector.match(/^\[([\w-]+)(?:="(.*)")?\]$/);
    return this.all.filter((element) => name in element.attributes && (value === undefined || element.attributes[name] === value));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) {
    const name = selector.slice(1, -1);
    return name in this.attributes ? this : (this.parent?.closest(selector) ?? null);
  }
  /** Elements with this class. */
  find(name) { return this.all.filter((element) => element.className.split(" ").includes(name)); }
  addEventListener(event, listener) { this.listeners[event] = listener; }
  focus() {}
  /** Of a canvas. */
  getContext() { return { drawImage: () => { this.painted = this.width; } }; }
}

/** Changes constants in a built script. */
function withSettings(source, settings) {
  for (const [name, value] of Object.entries(settings)) {
    const pattern = new RegExp(`\\b${name} = [\\d_e]+;`);
    assert.match(source, pattern);
    source = source.replace(pattern, `${name} = ${value};`);
  }
  return source;
}

/**
 * The whole plugin: plugin/code.js against a mocked `figma`, and the script of
 * plugin/ui.html with real sockets, looking at `ports` instead of its own.
 * Without `cursors`, the user has turned those off. `settings` go into plugin/code.js.
 */
export function openPlugin({ ports, figma = createMockFigma(), cursors = false, settings = {} }) {
  if (!cursors) figma.clientStorage.getAsync("window").then((saved) => figma.clientStorage.setAsync("window", { ...saved, cursors }));
  const html = readFileSync(ROOT + "plugin/ui.html", "utf8");
  const [, script] = html.match(/<script>([\s\S]+?)<\/script>/);
  const source = withSettings(script, { DEFAULT_PORT: ports[0], LAST_PORT: ports.at(-1), RETRY_MS: 100 });
  const sockets = new Map();
  let open = true;
  class IframeSocket {
    static OPEN = WebSocket.OPEN;
    constructor(url) {
      const port = Number(new URL(url).port);
      this.ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "null" } });
      this.ws.on("open", () => { sockets.set(port, this.ws); this.onopen?.(); });
      this.ws.on("message", (data) => this.onmessage?.({ data: data.toString() }));
      this.ws.on("close", () => { if (open) this.onclose?.(); });
      this.ws.on("error", () => {});
    }
    get readyState() { return this.ws.readyState; }
    send(data) { this.ws.send(data); }
  }
  const app = new FakeElement("main");
  const document = {
    hidden: false, activeElement: null, addEventListener() {}, getElementById: () => app,
    createElement: (tag) => new FakeElement(tag), createTextNode: (text) => ({ text }),
  };
  const window = {};
  /** What the main thread told the window about the commands. */
  const activity = [];
  const code = withSettings(readFileSync(ROOT + "plugin/code.js", "utf8"), settings);
  new Function("figma", "__html__", code)(figma, "");
  figma.ui.postMessage = (pluginMessage) => {
    if (!open) return;
    if (pluginMessage.type === "activity") activity.push(pluginMessage);
    window.onmessage({ data: { pluginMessage } });
  };
  // Messages between an iframe and the main thread arrive later, never within the call.
  const parent = { postMessage: ({ pluginMessage }) => setTimeout(() => { if (open) figma.ui.onmessage(pluginMessage); }, 0) };
  // Closing the window ends its timers.
  const later = (fn, ms) => setTimeout(() => { if (open) fn(); }, ms);
  const createImageBitmap = async (file) => ({ width: file.size, height: 1, close() {} });
  new Function("window", "document", "parent", "WebSocket", "setTimeout", "createImageBitmap", source)(window, document, parent, IframeSocket, later, createImageBitmap);
  const texts = (name) => app.find(name).map((element) => element.textContent);
  const press = (element) => app.listeners.click({ target: element });
  return {
    figma,
    app,
    activity,
    texts,
    text: () => app.textContent,
    /** One per agent: name, port, state. */
    agents: () => app.find("tab").filter((tab) => tab.find("cursor").length).map((tab) => [tab.find("name")[0].textContent, ...tab.find("state")[0].textContent.split(" ")]),
    /** What each agent did last, in the list of all agents. */
    everyone: () => texts("agent"),
    title: () => texts("title")[0],
    history: () => texts("past"),
    click: (act) => press(app.querySelector(`[data-act="${act}"]`) ?? assert.fail(`nothing to press for ${act}`)),
    openTab: (name) => press(app.find("tab").find((tab) => tab.textContent.startsWith(name))),
    dropConnection: (port) => sockets.get(port).terminate(),
    /** The user closes the window, or Figma goes down without a word. */
    close: ({ crash = false } = {}) => {
      open = false;
      for (const ws of sockets.values()) ws.terminate();
      if (!crash) for (const listener of figma._test.listeners.close) listener();
    },
  };
}

/** Waits until `check` returns something true, and returns that. */
export async function until(check, what = "the condition", ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Waited ${ms} ms for ${what}`);
}

/** A valid, all-black RGB PNG of the given size. */
export function makePng(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Loads the fonts most fixtures use, so setup code may write text. */
export async function loadFonts(figma, styles = ["Regular", "Bold"]) {
  for (const style of styles) await figma.loadFontAsync({ family: "Inter", style });
}
