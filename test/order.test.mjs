// Calls sent together: edits go out in the order they arrived, whatever each of
// them has to read or compile first, and all are finished once the client leaves.

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import WebSocket from "ws";
import { FigmaBridge } from "../dist/bridge.js";
import { PLUGIN_VERSION, PROTOCOL_VERSION } from "../dist/protocol.js";
import { followRequests } from "../dist/stdio.js";
import { connectPlugin, jsonOf, makePng, rawServer, sleep, startServer, testPort, textOf, tryConnect } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3911);

/** The bridge behind a transport whose calls do exactly what the test says. */
function rig(send = async () => {}) {
  const bridge = new FigmaBridge(0, "127.0.0.1");
  const connect = (fileName) => {
    const wire = [];
    const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send: (data) => wire.push(JSON.parse(data)), close() {} });
    bridge.onConnection(socket);
    socket.emit("message", JSON.stringify({ type: "hello", info: {
      fileName, pageName: "P", editorType: "figma", pluginVersion: PLUGIN_VERSION, protocolVersion: PROTOCOL_VERSION,
    } }));
    return { wire, socket, sent: () => wire.filter((m) => m.type === "command").map((m) => m.params.name) };
  };
  const handlers = new Map(), aborts = new Map();
  const transport = {
    onmessage: (message) => { void Promise.resolve().then(() => handlers.get(message.id)?.()); },
    send,
  };
  const answered = followRequests(bridge, transport);
  /** A tool call that prepares until ready(), then sends its commands. */
  const call = (id, commands = ["build_design"], timeoutMs = 5000) => {
    const gate = Promise.withResolvers(), done = Promise.withResolvers();
    const abort = new AbortController();
    aborts.set(id, abort);
    handlers.set(id, () => bridge.withTarget(async () => {
      await gate.promise;
      const requests = commands.map((command) => bridge.request(command, { name: id }, timeoutMs, abort.signal));
      return Promise.allSettled(requests);
    }).then((settled) => done.resolve(settled.map((s) => s.reason?.message ?? s.value))));
    transport.onmessage({ jsonrpc: "2.0", id, method: "tools/call", params: {} });
    return { ready: gate.resolve, done: done.promise, abort: () => abort.abort() };
  };
  const reply = (id) => transport.send({ jsonrpc: "2.0", id, result: {} });
  return { bridge, connect, transport, call, reply, answered };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("an edit waits for every earlier call that has not sent its edit yet; reads neither wait nor hold up others", async () => {
  const { connect, call } = rig();
  const { sent, wire } = connect("A");
  const slow = call("slow", ["execute_code"]), read = call("read", ["get_status", "get_node"]), middle = call("middle"), last = call("last");
  last.ready();
  read.ready();
  await settle();
  assert.deepEqual(sent(), ["read", "read"]);
  middle.ready();
  await settle();
  assert.deepEqual(sent(), ["read", "read"]);
  slow.ready();
  await settle();
  assert.deepEqual(sent(), ["read", "read", "slow", "middle", "last"]);
  // The plugin compares a script with the edits before it, and no longer with those after it.
  assert.deepEqual(wire.find((m) => m.params.name === "slow").overlaps, []);
});

for (const [how, end] of [
  ["is answered without sending anything", ({ reply }) => reply("first")],
  ["is answered with an error", ({ transport }) => transport.send({ jsonrpc: "2.0", id: "first", error: { code: -32602, message: "bad" } })],
  // The SDK sends no answer to a request that was cancelled.
  ["is cancelled and never answered", ({ transport }) => transport.onmessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "first" } })],
  ["sends its first command, even a read", (_, first) => first.ready()],
  ["loses its id to another request", ({ transport }) => transport.onmessage({ jsonrpc: "2.0", id: "first", method: "ping" })],
]) {
  test("a call gives up its place when it " + how, async () => {
    const all = rig();
    const { sent } = all.connect("A");
    const first = all.call("first", ["get_status"]), second = all.call("second");
    second.ready();
    await settle();
    assert.deepEqual(sent(), []);
    await end(all, first);
    await settle();
    assert.equal(sent().at(-1), "second");
  });
}

test("a reply that nobody reads does not hold up later edits", async () => {
  const all = rig(() => new Promise(() => {}));
  const { sent } = all.connect("A");
  all.call("first");
  all.call("second").ready();
  void all.reply("first");
  await settle();
  assert.deepEqual(sent(), ["second"]);
});

test("waiting counts against a call's own time, can be cancelled, and leaves the order of the rest alone", async () => {
  const { connect, call } = rig();
  const { sent, wire } = connect("A");
  const slow = call("slow"), expired = call("expired", ["build_design"], 60), cancelled = call("cancelled"), last = call("last", ["build_design"], 5000);
  for (const { ready } of [expired, cancelled, last]) ready();
  await settle();
  cancelled.abort();
  assert.match((await cancelled.done)[0], /cancelled before dispatch/);
  assert.match((await expired.done)[0], /Timed out after 60 ms.*"build_design" was not sent\. No changes were made/s);
  await sleep(60);
  assert.deepEqual(sent(), []);
  slow.ready();
  await settle();
  assert.deepEqual(sent(), ["slow", "last"]);
  const [full, reduced] = wire.map((m) => m.budgetMs);
  assert.ok(reduced <= full - 100, `the wait is taken off the budget: ${full}, ${reduced}`);
});

test("files do not wait for each other, and an edit is never sent to another connection than the one it waited for", async () => {
  const { bridge, connect, call } = rig();
  const a = connect("A"), b = connect("B");
  bridge.select("A");
  const slow = call("slow"), waiting = call("waiting");
  waiting.ready();
  bridge.select("B");
  const other = call("other");
  other.ready();
  await settle();
  assert.deepEqual([a.sent(), b.sent()], [[], ["other"]]);
  slow.ready();
  for (const { done } of [slow, waiting]) assert.match((await done)[0], /connection changed/);
  assert.deepEqual([a.sent(), b.sent()], [[], ["other"]]);
});

test("calls without a plugin, and calls that arrive before one connects, do not block anything", async () => {
  const { connect, call } = rig();
  const early = call("early"), next = call("next");
  next.ready();
  assert.match((await next.done)[0], /not connected/);
  const { sent } = connect("A");
  call("later").ready();
  await settle();
  assert.deepEqual(sent(), ["later"]);
  early.ready();
  assert.match((await early.done)[0], /connection changed/);
});

test("shutdown waits for every request, whatever its kind, and only for those", async () => {
  const { transport, reply, answered, call, connect } = rig();
  connect("A");
  await answered();
  call("edit");
  transport.onmessage({ jsonrpc: "2.0", id: 0, method: "tools/list" });
  transport.onmessage({ jsonrpc: "2.0", method: "notifications/initialized" });
  let idle = false;
  const done = answered().then(() => { idle = true; });
  await reply("edit");
  await settle();
  assert.equal(idle, false);
  await transport.send({ jsonrpc: "2.0", method: "notifications/message", params: {} });
  await reply(0);
  await done;
});

let server, plugin, figma, dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "figma-order-"));
  server = await startServer({ port: PORT });
  figma = createMockFigma();
  plugin = await connectPlugin({ port: PORT, figma });
});
after(async () => {
  await plugin.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { for (const node of figma.currentPage.children) node.remove(); });
const names = () => figma.currentPage.children.map((n) => n.name);

test("a script that clears the page never removes what a later call built", async () => {
  const spec = { type: "frame", name: "New", width: 100, height: 100 };
  const clear = "for (const n of figma.currentPage.children.slice()) n.remove();";
  for (let round = 0; round < 10; round++) {
    figma.createRectangle().name = "Old";
    const [cleared, built] = await Promise.all([server.call("execute_code", { code: clear }), server.call("build_design", { spec })]);
    for (const reply of [cleared, built]) assert.equal(reply.isError, undefined, textOf(reply));
    assert.deepEqual(names(), ["New"], "round " + round);
  }
});

test("parallel edits are applied in the order they were sent, with large and small input, files and failing calls", async () => {
  const pad = "x".repeat(1_500_000);
  const file = (name, data) => { const path = join(dir, name); writeFileSync(path, data); return path; };
  const box = (name) => ({ type: "frame", name, width: 10, height: 10 });
  const make = (name) => `figma.createRectangle().name = "${name}";`;
  const calls = [
    ["1", "execute_code", { codePath: file("big.js", `const pad = "${pad}"; ${make("1")}`) }],
    ["2", "build_design", { spec: box("2") }],
    [undefined, "execute_code", { codePath: join(dir, "missing.js") }],
    ["3", "execute_code", { code: make("3"), dataPath: file("big.json", JSON.stringify([pad])) }],
    [undefined, "build_design", { spec: { type: "no such type" } }],
    ["4", "execute_code", { code: make("4") }],
    [undefined, "execute_code", { code: "this is not JavaScript" }],
    ["5", "build_design", { specPath: file("spec.json", JSON.stringify({ ...box("5"), description: "" }).replace(',"description":""', "")) }],
    ["6", "place_image", { path: file("6.png", makePng(400, 400)) }],
    [undefined, "no_such_tool", {}],
    ["7", "build_design", { spec: box("7") }],
  ];
  for (const order of [calls, calls.slice().reverse(), calls]) {
    for (const node of figma.currentPage.children) node.remove();
    const replies = await Promise.all(order.map(([, tool, args]) => server.call(tool, args).catch((error) => ({ isError: true, content: [{ type: "text", text: error.message }] }))));
    replies.forEach((reply, i) => assert.equal(reply.isError === true, order[i][0] === undefined, `${order[i][1]}: ${textOf(reply)}`));
    assert.deepEqual(names(), order.map(([name]) => name).filter(Boolean));
  }
});

test("a call without a target keeps the user's selection, although a build before it finishes first", async () => {
  const codePath = join(dir, "slow.js");
  writeFileSync(codePath, `const pad = "${"x".repeat(1_000_000)}"; return pad.length;`);
  for (let round = 0; round < 5; round++) {
    const chosen = figma.createFrame();
    figma.currentPage.selection = [chosen];
    const [built, slow, handoff] = await Promise.all([
      server.call("build_design", { spec: { type: "frame", name: "Built", width: 10, height: 10 } }),
      server.call("execute_code", { codePath }),
      server.call("prepare_handoff", { status: "ready" }),
    ]);
    for (const reply of [built, slow, handoff]) assert.equal(reply.isError, undefined, textOf(reply));
    assert.equal(jsonOf(handoff).status.nodeId, chosen.id, "round " + round);
  }
});

test("a long script cancelled while it compiles does not hold up the next edit", async () => {
  const abort = new AbortController();
  const cancelled = server.client.callTool(
    { name: "execute_code", arguments: { code: `const pad = "${"y".repeat(6_000_000)}"; figma.createRectangle().name = "cancelled";` } }, undefined, { signal: abort.signal },
  ).then(() => "answered", () => "cancelled");
  const built = server.call("build_design", { spec: { type: "frame", name: "Next", width: 10, height: 10 } });
  abort.abort();
  assert.equal(await cancelled, "cancelled");
  assert.equal((await built).isError, undefined, textOf(await built));
  assert.deepEqual(names(), ["Next"]);
});

const callLine = (raw, id, name, args) => raw.line(id, "tools/call", { name, arguments: args });
const exited = (raw, ms = 8000) => Promise.race([once(raw.child, "exit").then(([code, signal]) => ({ code, signal })), sleep(ms).then(() => "still running")]);

test("once stdin ends, the server finishes the edits it was given, answers, exits and frees the port for the next one", async () => {
  const port = PORT + 80;
  const raw = await rawServer(port);
  let next, peer;
  try {
    peer = await connectPlugin({ port, figma: createMockFigma({ fileName: "A" }) });
    next = await startServer({ port });
    await sleep(200);
    assert.match(textOf(await next.call("get_status")), /already in use/);
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    const lookup = peer.figma.getNodeByIdAsync.bind(peer.figma);
    peer.figma.getNodeByIdAsync = (id) => {
      if (id !== "gate") return lookup(id);
      entered.resolve();
      return gate.promise;
    };
    const exit = exited(raw, 12000);
    raw.child.stdin.end(
      callLine(raw, 2, "execute_code", { code: 'figma.createFrame().name = "running"; await figma.getNodeByIdAsync("gate"); return "finished";' }) +
      callLine(raw, 3, "build_design", { spec: { type: "frame", name: "queued", width: 10, height: 10 } }));
    await entered.promise;
    await sleep(300);
    assert.equal(raw.child.exitCode, null, "an edit is still running");
    gate.resolve(null);
    assert.equal(jsonOf((await raw.reply(2)).result).result, "finished");
    assert.equal((await raw.reply(3)).result.isError, undefined);
    assert.deepEqual(await exit, { code: 0, signal: null });
    assert.deepEqual(peer.figma.currentPage.children.map((n) => n.name), ["running", "queued"]);
    assert.deepEqual(peer.figma._test.stats.undos, 0);
    for (let i = 0; i < 60 && !(await tryConnect(port, "null")); i++) await sleep(100);
    peer = await peer.reconnect();
    assert.equal(jsonOf(await next.call("get_status")).connected, true, "the next session has the port and the plugin");
  } finally {
    await peer?.close();
    await next?.close();
    await raw.close();
  }
});

test("a server whose client vanished with replies outstanding, or that never got a plugin, also exits", async () => {
  const [vanished, idle] = await Promise.all([rawServer(PORT + 81), rawServer(PORT + 82)]);
  let peer;
  try {
    peer = await connectPlugin({ port: PORT + 81, figma: createMockFigma({ fileName: "A" }) });
    const exits = Promise.all([exited(vanished), exited(idle)]);
    vanished.child.stdin.write(callLine(vanished, 2, "execute_code", { code: 'figma.createFrame().name = "kept"; return "z".repeat(90000);' }) + vanished.line(3, "tools/list", {}));
    vanished.child.stdout.destroy();
    vanished.child.stdin.end();
    idle.child.stdin.end();
    assert.deepEqual(await exits, [{ code: 0, signal: null }, { code: 0, signal: null }]);
    assert.deepEqual(peer.figma.currentPage.children.map((n) => n.name), ["kept"]);
  } finally {
    await peer?.close();
    await Promise.all([vanished.close(), idle.close()]);
  }
});
