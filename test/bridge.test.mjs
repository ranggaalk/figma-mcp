// Connection handling: origins, port conflicts, several plugins, disconnects,
// timeouts and plugin version mismatches.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { FakeElement, connectPlugin, jsonOf, rawServer, ROOT, sleep, startServer, testPort, textOf, tryConnect } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";
import { PLUGIN_VERSION, PROTOCOL_VERSION } from "../dist/protocol.js";
import { FigmaBridge } from "../dist/bridge.js";
import { forwardInput, IdFinder, targetedInput } from "../dist/stdio.js";
import { compileSnippet } from "../dist/compile.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const PORT = testPort(3901);
let server;

before(async () => {
  server = await startServer({ port: PORT });
  await sleep(200);
});
after(() => server.close());

test("the UI relay cancels pending commands on disconnect and drops late replies", () => {
  const html = readFileSync(new URL("../plugin/ui.html", import.meta.url), "utf8");
  const source = html.match(/<script>([\s\S]+?)<\/script>/)[1].replace("LAST_PORT = 3064;", "LAST_PORT = 3055;");
  const window = {};
  const app = new FakeElement("main");
  const document = { getElementById: () => app, createElement: (tag) => new FakeElement(tag), createTextNode: (text) => ({ text }), addEventListener() {} };
  const messages = [];
  const sent = [];
  let socket;
  class MockSocket {
    static OPEN = 1;
    readyState = MockSocket.OPEN;
    constructor() { socket = this; }
    send(data) { sent.push(JSON.parse(data)); }
  }
  // What the window says about itself is not part of the relay.
  const parent = { postMessage: ({ pluginMessage }) => { if (!pluginMessage.type.startsWith("window")) messages.push(pluginMessage); } };
  const later = (fn, ms) => { if (ms === 2000) fn(); };
  new Function("window", "document", "parent", "WebSocket", "setTimeout", source)(window, document, parent, MockSocket, later);
  socket.onopen();
  assert.deepEqual(messages.slice(0, 2), [{ type: "agents", agents: [{ client: "3055", name: "Agent" }] }, { type: "ws-open", startPermits: true, activity: true }]);
  const original = socket;
  const command = { type: "command", id: "first", command: "execute_code", params: {} };
  // The port comes from the relay. A server cannot name another.
  original.onmessage({ data: JSON.stringify({ ...command, client: "3056" }) });
  const reply = (payload) => window.onmessage({ data: { pluginMessage: { type: "to-server", payload } } });
  reply({ type: "ready", id: "first" });
  original.onmessage({ data: JSON.stringify({ type: "agents", agents: [] }) });
  original.onclose();
  assert.deepEqual(messages.slice(-3), [{ ...command, client: "3055" }, { type: "cancel", id: "first" }, { type: "agents", agents: [] }]);
  assert.notEqual(socket, original);
  socket.onopen();
  reply({ id: "first", ok: true, result: "late" });
  reply({ type: "hello" });
  assert.deepEqual(sent, [{ type: "ready", id: "first" }, { type: "hello" }]);
});

test("before the plugin connects, tools explain how to connect", async () => {
  const status = jsonOf(await server.call("get_status"));
  assert.equal(status.connected, false);
  assert.match(status.hint, /Figma MCP Bridge/);

  const read = await server.call("get_selection");
  assert.equal(read.isError, true);
  assert.match(textOf(read), /not connected/);

  const exec = await server.call("execute_code", { code: "return 1" });
  assert.equal(exec.isError, true);
  assert.match(textOf(exec), /not connected/);
});

test("web pages cannot connect, the plugin's null origin can", async () => {
  assert.equal(await tryConnect(PORT, "https://evil.example"), false);
  assert.equal(await tryConnect(PORT, "null"), true);
  assert.equal(await tryConnect(PORT, "https://www.figma.com"), true);
});

test("a second server on the same port explains the conflict", async () => {
  const second = await startServer({ port: PORT });
  try {
    await sleep(300);
    const text = textOf(await second.call("get_status"));
    assert.match(text, /already in use/);
  } finally {
    await second.close();
  }
});

test("commands go to the newest plugin and fall back when it leaves", async () => {
  const first = await connectPlugin({ port: PORT });
  const second = await connectPlugin({ port: PORT });
  second.figma.root.name = "Second File";
  try {
    assert.equal(jsonOf(await server.call("get_status")).fileName, "Second File");
    await second.close();
    await sleep(100);
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.fileName, "Test File");
    assert.equal(status.bridge.connections.length, 1);
  } finally {
    await first.close();
    await sleep(100);
  }
});

test("a file selected by id follows its live plugin session across a socket reconnect", async () => {
  let first = await connectPlugin({ port: PORT });
  const second = await connectPlugin({ port: PORT });
  try {
    const id = jsonOf(await server.call("get_status")).bridge.connections[0].id;
    await server.call("select_file", { file: String(id) });
    await first.close();
    await sleep(60);
    assert.equal(jsonOf(await server.call("get_status")).connected, false);
    first.figma.root.name = "Renamed";
    first = await first.reconnect();
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.fileName, "Renamed");
    assert.equal(status.bridge.selectedFile, "Renamed");
    assert.notEqual(status.bridge.connections.find((c) => c.active).id, id);
    await server.call("build_design", { spec: { type: "frame", name: "Selected", width: 100, height: 100 } });
    assert.deepEqual(first.figma.currentPage.children.map((n) => n.name), ["Selected"]);
    assert.equal(second.figma.currentPage.children.length, 0);
  } finally {
    await server.call("select_file");
    await first.close();
    await second.close();
    await sleep(60);
  }
});

test("a build held on file A leaves selection writes on another live connection alone", async () => {
  const a = await connectPlugin({ port: PORT, figma: createMockFigma({ fileName: "First file" }) });
  const b = await connectPlugin({ port: PORT, figma: createMockFigma({ fileName: "Second file" }) });
  const aLayer = a.figma.createRectangle();
  const bLayer = b.figma.createRectangle();
  a.figma.currentPage.selection = [aLayer];
  b.figma.currentPage.selection = [bLayer];
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const lookup = a.figma.getNodeByIdAsync.bind(a.figma);
  a.figma.getNodeByIdAsync = async (id) => {
    if (id === a.figma.currentPage.id) { entered.resolve(); await gate.promise; }
    return lookup(id);
  };
  let build;
  try {
    const [first, second] = jsonOf(await server.call("get_status")).bridge.connections;
    await server.call("select_file", { file: String(first.id) });
    build = server.call("build_design", { spec: { type: "frame", name: "A only", width: 90, height: 90 } });
    await Promise.race([entered.promise, build]);
    await server.call("select_file", { file: String(second.id) });
    const response = await server.call("execute_code", { code: "figma.currentPage.selection[0].name = 'B only';" });
    assert.equal(response.isError, undefined, textOf(response));
    assert.equal(bLayer.name, "B only");
    assert.notEqual(aLayer.name, "B only");
    assert.equal(a.figma.currentPage.children.length, 1, "build still waiting");
    gate.resolve();
    assert.equal(jsonOf(await build).root.name, "A only");
    assert.equal(b.figma.currentPage.children.length, 1);
    assert.equal(a.figma.currentPage.children.length, 2);
  } finally {
    gate.resolve();
    await build;
    await server.call("select_file");
    await a.close();
    await b.close();
  }
});

test("a stale numeric connection id never falls back to a file name", async () => {
  const first = await connectPlugin({ port: PORT });
  const id = String(jsonOf(await server.call("get_status")).bridge.connections[0].id);
  try {
    await server.call("select_file", { file: id });
    await first.close();
    for (const fileName of ["Review v" + id, id]) {
      const other = await connectPlugin({ port: PORT, figma: createMockFigma({ fileName }) });
      try {
        const retry = await server.call("select_file", { file: " " + id + " " });
        assert.equal(retry.isError, true, textOf(retry));
        assert.match(textOf(retry), /connection.*get_status/i);
        assert.equal(jsonOf(await server.call("get_status")).connected, false);
        assert.equal((await server.call("execute_code", { code: "figma.createRectangle()" })).isError, true);
        assert.equal(other.figma.currentPage.children.length, 0);
      } finally {
        await other.close();
      }
    }
  } finally {
    await server.call("select_file");
    await first.close();
  }
});

test("restarting the server with reversed connection order invalidates old IDs", async () => {
  const port = PORT + 60;
  let local = await startServer({ port });
  let a, b;
  try {
    a = await connectPlugin({ port, figma: createMockFigma({ fileName: "A" }) });
    b = await connectPlugin({ port, figma: createMockFigma({ fileName: "B" }) });
    const list = async () => jsonOf(await local.call("get_status")).bridge.connections;
    const prior = await list();
    assert.equal(jsonOf(await local.call("select_file", { file: String(prior[0].id) })).selectedFile, "A");
    await a.close();
    await b.close();
    await local.close();
    local = await startServer({ port });
    b = await b.reconnect();
    a = await a.reconnect();
    const current = await list();
    assert.deepEqual(current.map((c) => c.fileName), ["B", "A"]);
    for (const { id } of prior) {
      assert.equal((await local.call("select_file", { file: String(id) })).isError, true);
    }
    assert.equal((await list()).find((c) => c.active).fileName, "A");
    assert.equal(jsonOf(await local.call("select_file", { file: String(current[0].id) })).selectedFile, "B");
  } finally {
    await a?.close();
    await b?.close();
    await local.close();
  }
});

test("before dispatch an aborted signal sends nothing, and a server timeout sends one matching cancel", async () => {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const wire = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, send: (data) => wire.push(JSON.parse(data)),
  });
  bridge.onConnection(socket);
  socket.emit("message", JSON.stringify({ type: "hello", info: {
    fileName: "Stub", pageName: "P", editorType: "figma", pluginVersion: PLUGIN_VERSION, protocolVersion: PROTOCOL_VERSION,
  } }));
  const send = (signal) => bridge.request("execute_code", { compiled: "", timeoutMs: 100 }, 40, signal);
  await assert.rejects(send(AbortSignal.abort()), /before dispatch/);
  assert.deepEqual(wire, []);
  const controller = new AbortController();
  await assert.rejects(send(controller.signal), new RegExp("Timed out[\\s\\S]*Command ID: " + wire[0].id));
  controller.abort();
  assert.equal(wire[0].type, "command");
  assert.deepEqual(wire.slice(1), [{ type: "cancel", id: wire[0].id }]);
  const [entry] = bridge.status().recentInterruptions;
  assert.equal(entry.id, wire[0].id);
  assert.equal(entry.reason, "server timeout");
});

function localPeer(bridge, fileName) {
  const wire = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, send: (data) => wire.push(JSON.parse(data)),
  });
  bridge.onConnection(socket);
  const receive = (msg) => socket.emit("message", JSON.stringify(msg));
  receive({ type: "hello", info: {
    fileName, pageName: "P", editorType: "figma", pluginVersion: PLUGIN_VERSION, protocolVersion: PROTOCOL_VERSION,
  } });
  return { wire, receive, connectionId: bridge.status().connections.find((c) => c.fileName === fileName).id };
}

test("only the latest ten interrupted edits retain their actual connection and command IDs", async () => {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const file = localPeer(bridge, "A");
  localPeer(bridge, "B");
  bridge.select("A");
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const controller = new AbortController();
    const pending = bridge.request("execute_code", { compiled: "return 9", timeoutMs: 1000 }, 1500, controller.signal);
    const { id } = file.wire.at(-1);
    ids.unshift(id);
    bridge.select("B");
    controller.abort();
    await assert.rejects(pending, new RegExp("Command ID: " + id));
    bridge.select("A");
  }
  const history = bridge.status().recentInterruptions;
  assert.deepEqual(history.map((item) => item.id), ids.slice(0, 10));
  assert.ok(history.every((item) => item.connectionId === file.connectionId && item.command === "execute_code"));
  assert.ok(history.every((item) => Number.isFinite(Date.parse(item.observedAt))));
  for (const [command, params] of [["get_status", {}], ["get_document_info", {}], ["replace_usages", { dryRun: true }]]) {
    const controller = new AbortController();
    const read = bridge.request(command, params, 1500, controller.signal);
    controller.abort();
    await assert.rejects(read, (e) => /cancelled/.test(e.message) && !e.message.includes("Command ID"));
    assert.deepEqual(bridge.status().recentInterruptions, history);
  }
});

test("real server pins the first fragment before a second file connects", async () => {
  const port = PORT + 61;
  const child = spawn(process.execPath, [ROOT + "dist/server.js"], {
    env: { ...process.env, FIGMA_BRIDGE_PORT: String(port) }, stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const responses = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    responses.set(message.id, message);
  });
  const wait = async (id) => {
    for (let i = 0; i < 400 && !responses.has(id); i++) await sleep(10);
    assert.ok(responses.has(id), "missing MCP response " + id);
    return responses.get(id).result;
  };
  const line = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
  let a, b;
  try {
    child.stdin.write(line(1, "initialize", {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fragment", version: "1" },
    }));
    await wait(1);
    child.stdin.write(line(undefined, "notifications/initialized", {}));
    a = await connectPlugin({ port, figma: createMockFigma({ fileName: "A" }) });
    const draw = (id) => line(id, "tools/call", { name: "execute_code", arguments: { code: "figma.createRectangle();" } });
    // A ping ahead of the fragment in one short write provides a read barrier.
    child.stdin.write(line(2, "ping", {}) + draw(3).slice(0, 30));
    await wait(2);
    b = await connectPlugin({ port, figma: createMockFigma({ fileName: "B" }) });
    child.stdin.write(draw(3).slice(30) + draw(4));
    const stale = await wait(3);
    assert.equal(stale.isError, true);
    assert.match(textOf(stale), /connection changed/);
    assert.equal((await wait(4)).isError, undefined);
    assert.equal(a.figma.currentPage.children.length, 0);
    assert.equal(b.figma.currentPage.children.length, 1);
  } finally {
    await a?.close();
    await b?.close();
    lines.close();
    child.kill();
    await closed;
  }
});

const LIMIT = 10 * 1024 * 1024;
/** A script call of exactly `bytes` bytes, newline included, with its id first or last as different clients write it. */
function scriptLine(id, bytes, idLast) {
  const text = (pad) => {
    const params = { name: "execute_code", arguments: { code: `figma.createRectangle().name = "${id}"; /* "id": 77 ${pad}*/` } };
    return JSON.stringify(idLast ? { method: "tools/call", params, jsonrpc: "2.0", id } : { jsonrpc: "2.0", id, method: "tools/call", params }) + "\n";
  };
  const line = Buffer.from(text("x".repeat(bytes - Buffer.byteLength(text("")))));
  assert.equal(line.length, bytes);
  return line;
}

test("a line over the stdin limit gets an error reply, and running and later calls are unaffected", async () => {
  const port = PORT + 62;
  const server = await rawServer(port);
  let plugin;
  try {
    plugin = await connectPlugin({ port, figma: createMockFigma({ fileName: "A" }) });
    const { figma } = plugin;
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync.bind(figma);
    figma.getNodeByIdAsync = (id) => {
      if (id !== "gate") return lookup(id);
      entered.resolve();
      return gate.promise;
    };
    const call = (id, code) => server.line(id, "tools/call", { name: "execute_code", arguments: { code } });
    await server.write(call(2, 'figma.createEllipse().name = "running"; await figma.getNodeByIdAsync("gate");'));
    await entered.promise;

    await server.write(scriptLine(3, LIMIT, false));
    await server.write(scriptLine(4, LIMIT + 1, false));
    await server.write(Buffer.concat([scriptLine("five", LIMIT + 1, true), Buffer.from(call(6, 'figma.createRectangle().name = "6";'))]));
    for (const id of [4, "five"]) {
      const { error, result } = await server.reply(id);
      assert.equal(result, undefined);
      assert.equal(error.code, -32600);
      assert.match(error.message, /10485761 bytes; the limit over stdio is 10485760.*not run.*codePath, dataPath or specPath/);
    }
    gate.resolve(null);
    for (const id of [2, 3, 6]) assert.equal((await server.reply(id)).result.isError, undefined, "call " + id);
    // The last one compiles much faster than the long script before it.
    assert.deepEqual(figma.currentPage.children.map((n) => n.name), ["running", "3", "6"]);
    assert.equal(figma._test.stats.undos, 0);

    // Without an id there is nobody to answer. It is logged, and the arguments' own "id" is not used.
    await server.write(Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "notifications/x", params: { id: 77, text: "x".repeat(LIMIT), nested: { id: 77 } } }) + "\n"));
    await server.write("not json\n" + server.line(7, "ping", {}));
    await server.reply(7);
    assert.equal(server.responses.has(77), false);
    assert.equal(server.responses.has(undefined), false);
    assert.equal(server.log().match(/the limit over stdio/g).length, 3);
    assert.match(server.log(), /\[figma-bridge\] MCP: .*JSON/);
    assert.doesNotMatch(server.log(), /xxxx/, "the content stays out of the log");
  } finally {
    await plugin?.close();
    await server.close();
  }
});

test("an oversized line is dropped however it is cut, and its id is only taken from the outer object", async () => {
  const oversized = [], passed = [];
  const input = targetedInput(new FigmaBridge(0, "127.0.0.1"), (id, bytes) => oversized.push([id, bytes]));
  input.on("data", (data) => passed.push(data.toString()));
  const fill = "y".repeat(LIMIT);
  const long = (head, tail) => head + fill + tail;
  const cases = [
    ['{"jsonrpc":"2.0","id":12,"method":"m","params":{"a":"', '"}}', 12],
    ['{ "id" : "a-1" , "params":{"a":"', '"}}\r', "a-1"],
    ['{"method":"m","params":{"a":"', '"},"jsonrpc":"2.0","id":13}', 13],
    ['{"method":"m","params":{"a":"', '"},"id":-4,"jsonrpc":"2.0"}\r', -4],
    ['{"method":"m","params":{"id":9,"a":"', '","id":9}}', undefined],
    ['{"method":"m","params":{"a":"', ',\\"id\\":9}"}}', undefined],
    ['[{"id":9,"a":"', '","id":9}]', undefined],
    ['{"id":"a\\"b\\\\","method":"m","params":{"a":"', '"}}', 'a"b\\'],
    ['{"method":"m","params":{"a":"', '"},"id":"\\"},{\\"id\\":9"}', '"},{"id":9'],
    ['{"id":14,"params":{"a":"', '"},"_meta":{"id":9,"list":[{"id":9}]}}', 14],
    ['{"params":{"a":"', '"},"id":15,"_meta":{"id":9},"method":"m"}', 15],
    ['{"params":{"a":"', '"},"id":null,"method":"m"}', undefined],
    ['{"params":{"a":"', '"},"id":[9],"method":"m"}', undefined],
    ['{"id":"', '","method":"m"}', undefined],
    // Too long to be an id anyone sends. Half of the number must not pass for one.
    [`{"id":${" ".repeat(1016)}123456,"params":{"a":"`, '"}}', undefined],
  ];
  for (const [head, tail, id] of cases) {
    const bytes = Buffer.from(long(head, tail) + "\n" + "next\n");
    // Cut inside the head, inside the tail and right around the newline.
    let from = 0;
    for (const to of [3, 70000, LIMIT + 5, bytes.length - 7, bytes.length - 5, bytes.length]) {
      input.write(bytes.subarray(from, to));
      from = to;
    }
    await new Promise(setImmediate);
    assert.deepEqual(oversized.pop(), [id, bytes.length - 5], head + "…" + tail);
    assert.deepEqual(passed.splice(0), ["next\n"]);
  }
  assert.equal(oversized.length, 0);
  input.destroy();
});

test("the id of a long line is the one JSON.parse finds, for any member order, content and cut", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[random(list.length)];
  const texts = ["", "id", '"id":9', '\\', '\\"', '{"id":9,', "}]}", "é🙂\n", ',"id":8,', "[", "\\u0069d"];
  const value = (depth) => pick([
    () => random(1000) - 500, () => pick(texts) + pick(texts), () => pick([null, true, false]),
    () => (depth ? { id: value(depth - 1), [pick(texts)]: value(depth - 1) } : 1), () => (depth ? [value(depth - 1), { id: 9 }] : 2),
    () => ({ a: 1, id: 9, z: [2, { id: 8, y: 3 }] }),
  ])();
  for (let round = 0; round < 3000; round++) {
    const id = pick([random(1e6), -1 - random(50), pick(texts) + round, 0, ""]);
    const members = [["id", id], ["params", value(3)], ["method", pick(texts)], ["_meta", value(2)]].sort(() => random(3) - 1);
    const line = Buffer.from(JSON.stringify(Object.fromEntries(members), null, pick([0, 0, 2])) + pick(["\n", "\r\n"]));
    const finder = new IdFinder();
    for (let from = 0; from < line.length;) {
      const to = from + 1 + random(pick([3, 40, 400]));
      finder.read(line.subarray(from, to));
      from = to;
    }
    assert.equal(finder.id, id, line.toString());
  }
});

test("stdio forwards each byte exactly once, propagates errors and unpipes on close", async () => {
  const source = new PassThrough();
  const input = targetedInput(new FigmaBridge(0, "127.0.0.1"));
  const transport = new StdioServerTransport(input);
  const received = [], errors = [];
  let closed = 0;
  transport.onmessage = (msg) => received.push(msg);
  transport.onerror = (err) => errors.push(err);
  transport.onclose = () => closed++;
  await transport.start();
  forwardInput(source, input, transport);
  const calls = [1, 2, 3, 4].map((id) => ({ jsonrpc: "2.0", id, method: "ping", params: { text: "é🙂" } }));
  const bytes = Buffer.from(calls.map((msg) => JSON.stringify(msg) + "\r\n").join(""));
  const split = bytes.indexOf("🙂") + 2;
  source.write(bytes.subarray(0, split));
  source.write(bytes.subarray(split, -8));
  source.write(bytes.subarray(-8));
  const error = new Error("stdin failed");
  assert.doesNotThrow(() => source.emit("error", error));
  await transport.close();
  assert.deepEqual(received, calls);
  assert.deepEqual(errors, [error]);
  assert.equal(closed, 1);
  assert.equal(source.listenerCount("data"), 0);
  assert.equal(source.listenerCount("error"), 0);
  source.destroy();
  input.destroy();
});

test("a split MCP call names the edit that finished while it arrived, and the next line does not", async () => {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const a = localPeer(bridge, "A");
  const b = localPeer(bridge, "B");
  bridge.select("A");
  const input = targetedInput(bridge);
  const transport = new StdioServerTransport(input);
  const calls = [];
  const line = (id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call" }) + "\r\n";
  transport.onmessage = ({ id }) => {
    // The SDK can validate and dispatch tool calls asynchronously.
    calls.push(Promise.resolve().then(() => bridge.withTarget(() => bridge.request("execute_code", {
      compiled: "figma.currentPage.selection[0].opacity = " + id,
    }, 1500, new AbortController().signal))).catch((error) => error.message));
  };
  await transport.start();
  try {
    const move = bridge.request("show_in_figma", { nodeIds: ["1:2"] }, 1500, new AbortController().signal);
    input.write(line(1).slice(0, 5));
    input.write(line(1).slice(5, 10));
    a.receive({ id: a.wire[0].id, ok: true, result: {} });
    await move;
    input.write(line(1).slice(10) + line(2));
    await Promise.resolve();
    assert.equal(a.wire.length, 3);
    assert.deepEqual(a.wire.slice(1).map((m) => m.params.compiled.slice(-11)), ["opacity = 1", "opacity = 2"]);
    // The first line began while show_in_figma ran. The second came after it,
    // but together with the rest of the first, so before that script was sent.
    assert.deepEqual(a.wire[1].overlaps, [a.wire[0].id]);
    assert.deepEqual(a.wire[2].overlaps, [a.wire[1].id]);
    for (const i of [1, 2]) a.receive({ id: a.wire[i].id, ok: true, result: "A" + i });
    assert.deepEqual([await calls[0], await calls[1]], ["A1", "A2"]);
    input.write(line(3).slice(0, 8));
    bridge.select("B");
    input.write(line(3).slice(8) + line(4));
    await Promise.resolve();
    assert.equal(b.wire.length, 1);
    assert.match(b.wire[0].params.compiled, /opacity = 4$/);
    b.receive({ id: b.wire[0].id, ok: true, result: "B" });
    assert.match(await calls[2], /connection changed/);
    assert.equal(await calls[3], "B");
    assert.equal(calls.length, 4);
  } finally {
    await transport.close();
    input.destroy();
  }
});

// The server only reports which edits overlapped. The plugin decides whether
// they changed anything for the script (see view.test.mjs).
test("a script names every edit that ran or was sent since it arrived, in the same file only", async () => {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const a = localPeer(bridge, "A");
  const b = localPeer(bridge, "B");
  const { signal } = new AbortController();
  const send = (command, params = {}) => bridge.request(command, params, 1500, signal);
  const finish = (peer, message, pending) => { peer.receive({ id: message.id, ok: true, result: {} }); return pending; };
  /** A script that arrives now and is sent once `during` is over, like one that is compiled first. */
  const script = async (during) => {
    const sent = a.wire.length;
    const pending = bridge.withTarget(async () => { await during(); return send("execute_code", { compiled: "return 1;" }); });
    let message;
    while (!(message = a.wire.slice(sent).find((m) => m.command === "execute_code"))) await new Promise(setImmediate);
    await finish(a, message, pending);
    return message;
  };

  bridge.select("B");
  const inB = send("build_design");
  bridge.select("A");
  assert.deepEqual((await script(() => {})).overlaps, [], "an edit in another file does not count");

  const before = send("update_nodes");
  const beforeId = a.wire.at(-1).id;
  let during;
  const message = await script(async () => {
    await finish(a, a.wire.at(-1), before);
    for (const command of ["show_in_figma", "edit_layers"]) {
      const pending = send(command);
      await finish(a, a.wire.at(-1), pending);
    }
    during = a.wire.slice(-2).map((m) => m.id);
    for (const [command, params] of [["get_status", {}], ["fix_design", { dryRun: true }]]) send(command, params).catch(() => {});
  });
  assert.deepEqual(message.overlaps, [beforeId, ...during], "reads and dry runs are left out");

  assert.deepEqual((await script(() => {})).overlaps, [], "finished edits do not count for the next script");
  // Other edits name them too, for when they have no target of their own. Reads do not.
  const [shown, edited, status, dryRun] = a.wire.slice(a.wire.findIndex((m) => m.command === "show_in_figma"));
  assert.deepEqual([shown, edited, status, dryRun].map((m) => m.overlaps), [[beforeId], [beforeId, shown.id], undefined, undefined]);
  await finish(b, b.wire[0], inB);
});

test("a start permit is scoped to one pending request on its original socket and never renewed", async () => {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const wire = [];
  function connect() {
    const socket = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN, send: (data) => wire.push(JSON.parse(data)),
    });
    bridge.onConnection(socket);
    socket.emit("message", JSON.stringify({ type: "hello", info: {
      fileName: "Stub", pageName: "P", editorType: "figma", pluginVersion: PLUGIN_VERSION, protocolVersion: PROTOCOL_VERSION,
    } }));
    return socket;
  }
  const other = connect();
  const socket = connect();
  const controller = new AbortController();
  const call = bridge.request("execute_code", { compiled: "", timeoutMs: 1000 }, 3000, controller.signal);
  const { id } = wire[0];
  const ready = (peer) => peer.emit("message", JSON.stringify({ type: "ready", id }));
  ready(other);
  assert.equal(wire.length, 1);
  await sleep(30);
  ready(socket);
  ready(socket);
  controller.abort();
  await assert.rejects(call, new RegExp("cancelled[\\s\\S]*Command ID: " + id));
  ready(socket);
  assert.deepEqual(wire.map((m) => m.type), ["command", "start", "cancel"]);
  assert.equal(wire[1].id, id);
  assert.ok(wire[1].budgetMs > 0 && wire[1].budgetMs < 990);
});

test("only a valid hello can become active and only the selected socket can answer", async () => {
  const first = await connectPlugin({ port: PORT });
  const other = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const send = (msg) => other.send(JSON.stringify(msg));
  try {
    await new Promise((resolve) => other.once("open", resolve));
    send({ type: "hello", info: { fileName: 123 } });
    await sleep(50);
    assert.equal(jsonOf(await server.call("get_status")).fileName, "Test File");
    const status = jsonOf(await server.call("select_file", { file: "Test File" }));
    const hello = { fileName: "Other", pageName: "P", editorType: "figma", pluginVersion: status.connections[0].pluginVersion };
    send({ type: "hello", info: hello });
    await sleep(50);
    const pending = new Promise((resolve) => first.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const result = server.call("execute_code", { code: "await new Promise(r => setTimeout(r, 150)); return 42;" });
    const { id } = await pending;
    send({ id, ok: true, result: { result: 0 } });
    first.ws.send(JSON.stringify({ id, ok: "yes", result: { result: 0 } }));
    assert.equal(jsonOf(await result).result, 42);
  } finally {
    other.close();
    await first.close();
    await server.call("select_file");
    await sleep(100);
  }
});

test("timeouts are reported and the bridge keeps working", async () => {
  const plugin = await connectPlugin({ port: PORT });
  try {
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const before = Date.now();
    const slow = await server.call("execute_code", { code: "figma.createRectangle(); await new Promise(() => {});", timeoutMs: 1000 });
    assert.equal(plugin.figma.currentPage.children.length, 0);
    assert.equal(slow.isError, true);
    assert.match(textOf(slow), /Did not finish within 1000 ms/);
    assert.match(textOf(slow), /undo marker disappeared/);
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.connected, true);
    const { id } = await sent;
    assert.ok(textOf(slow).includes("Command ID: " + id));
    assert.equal(status.lastCancellation.id, id);
    const time = Date.parse(status.lastCancellation.cancelledAt);
    assert.ok(time >= before && time <= Date.now());
  } finally {
    await plugin.close();
    await sleep(100);
  }
});

test("a pending command fails fast when the plugin disconnects", async () => {
  const plugin = await connectPlugin({ port: PORT });
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const pending = server.call("execute_code", { code: "await new Promise(() => {});", timeoutMs: 10000 });
  await sleep(200);
  await plugin.close();
  const result = await pending;
  assert.equal(result.isError, true);
  assert.match(textOf(result), /disconnected/);
  const { id } = await sent;
  assert.ok(textOf(result).includes("Command ID: " + id));
  await plugin.figma.ui.onmessage({ type: "cancel", id });
  await sleep(100);
  const status = jsonOf(await server.call("get_status"));
  assert.equal(status.connected, false);
  assert.equal(status.recentInterruptions[0].id, id);
  assert.equal(status.recentInterruptions[0].reason, "disconnected");
  const reconnected = await plugin.reconnect();
  try {
    assert.equal(jsonOf(await server.call("get_status")).lastCancellation.id, id);
  } finally {
    await reconnected.close();
  }
});

test("oversized results are truncated", async () => {
  const plugin = await connectPlugin({ port: PORT });
  try {
    const text = textOf(await server.call("execute_code", { code: "return 'x'.repeat(200000);" }));
    assert.ok(text.length < 81000, `length ${text.length}`);
    assert.match(text, /truncated/);
  } finally {
    await plugin.close();
    await sleep(100);
  }
});

test("an outdated plugin is reported, and unknown commands explained", async () => {
  // Stand-in for an old plugin build: says hello with an old version and
  // knows no commands.
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: "null" } });
  await new Promise((resolve) => ws.on("open", resolve));
  ws.send(JSON.stringify({ type: "hello", info: { fileName: "Old", pageName: "P", editorType: "figma", pluginVersion: "0.0.1" } }));
  ws.on("message", (data) => {
    const msg = JSON.parse(data.toString());
    ws.send(JSON.stringify({ id: msg.id, ok: false, error: `Unknown command: ${msg.command}` }));
  });
  await sleep(100);
  try {
    const result = await server.call("get_document_info");
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /outdated \(version 0\.0\.1/);
    assert.match(text, /run Plugins → Development/);
    assert.match(text, /Warning: the Figma plugin is version 0\.0\.1/);
    const guarded = await server.call("fill_from_data", { nodeId: "1:2", records: [{ title: "A" }], replaceSiblings: true });
    assert.match(textOf(guarded), /component protection for replaceSiblings/);
  } finally {
    ws.close();
    await sleep(100);
  }
});

test("mixed protocols: a current server allows reads but sends no mutation to an incompatible plugin", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const received = [];
  try {
    await new Promise((resolve) => ws.on("open", resolve));
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      // An older plugin ignores the message that names the agent.
      if (msg.type === "agent") return;
      received.push(msg.command);
      ws.send(JSON.stringify({ id: msg.id, ok: true, result: {} }));
    });
    for (const protocolVersion of [undefined, 1, 2, 3, 4, PROTOCOL_VERSION + 1]) {
      const info = { fileName: "Legacy", pageName: "P", editorType: "figma", pluginVersion: PLUGIN_VERSION, protocolVersion };
      ws.send(JSON.stringify({ type: "hello", info }));
      await sleep(50);
      const status = await server.call("get_status");
      assert.equal(jsonOf(status).connected, true);
      for (const [tool, args] of [
        ["execute_code", { code: "figma.createRectangle()" }],
        ["fill_from_data", { nodeId: "1:2", records: [{ title: "A" }], replaceSiblings: true }],
        ["replace_usages", { kind: "variable", from: "red", to: "blue", allPages: false }],
      ]) {
        const rejected = await server.call(tool, args);
        assert.equal(rejected.isError, true, textOf(rejected));
        assert.match(textOf(rejected), /update.*server.*plugin/i);
      }
      assert.match(textOf(status), /Warning.*update.*server.*plugin/i);
    }
    assert.deepEqual(received, Array(6).fill("get_status"));
  } finally {
    ws.close();
  }
});

test("an old UI relay with a new main thread is read-only", async () => {
  const plugin = await connectPlugin({ port: PORT });
  try {
    await plugin.figma.ui.onmessage({ type: "ws-open" });
    await sleep(40);
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.connected, true);
    assert.match(status.warning, /update.*server.*plugin.*ui\.html/i);
    assert.equal(status.bridge.connections[0].protocolVersion, undefined);
    const edit = await server.call("execute_code", { code: "figma.createRectangle();" });
    assert.equal(edit.isError, true);
    assert.match(textOf(edit), /update.*server.*plugin/i);
    assert.equal(plugin.figma.currentPage.children.length, 0);
  } finally {
    await plugin.close();
  }
});

test("a matching plugin produces no version warning", async () => {
  const plugin = await connectPlugin({ port: PORT });
  try {
    const result = await server.call("get_status");
    assert.doesNotMatch(textOf(result), /Warning/);
    const mismatched = await connectPlugin({ port: PORT, helloVersion: "0.1.0" });
    try {
      assert.match(textOf(await server.call("get_status")), /Warning: the Figma plugin is version 0\.1\.0/);
    } finally {
      await mismatched.close();
    }
  } finally {
    await plugin.close();
    await sleep(100);
  }
});
