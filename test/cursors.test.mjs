// The agents' cursors on the canvas: real layers that must not get in the way
// of undo, of the design, or of what the agents see of the file.

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { jsonOf, openPlugin, sleep, startServer, testPort, textOf, until } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const FIRST = testPort(3985);
const PORTS = [FIRST, FIRST + 1];
const RANGE = `${PORTS[0]}-${PORTS[1]}`;
const start = (name, title) => startServer({ port: RANGE, clientInfo: { name, title, version: "1" } });

let claude, codex, plugin;
const open = [];
before(async () => {
  claude = await start("claude-code");
  await until(async () => jsonOf(await claude.call("get_status")).bridge?.listening ?? jsonOf(await claude.call("get_status")).listening, "the first server");
  codex = await start("codex-mcp-client", "Codex");
});
after(() => Promise.all([claude.close(), codex.close()]));
afterEach(async () => {
  plugin?.close();
  plugin = undefined;
  for (const server of open.splice(0)) await server.close();
  await sleep(150);
});

async function openWindow({ figma = createMockFigma(), ...options } = {}) {
  plugin = openPlugin({ ports: PORTS, figma, cursors: true, ...options });
  await until(() => plugin.agents().length === 2 && !plugin.agents().some(([name]) => name === "Agent"), "both agents");
  // The setting comes from storage, and then the font has to load.
  await until(() => figma._test.loadedFonts.has("Inter|Semi Bold"), "the font of the names");
  await sleep(20);
  return figma;
}
const run = async (server, name, args) => {
  const result = await server.call(name, args);
  assert.ok(!result.isError, textOf(result));
  return jsonOf(result);
};
const cursors = (figma, page = figma.currentPage) => page.children.filter((node) => node.name.startsWith("Kursor "));
const cursorOf = (figma, name, page) => cursors(figma, page).find((node) => node.name === `Kursor ${name}`);
const place = ({ x, y }) => [x, y];
const card = (name, x) => ({ type: "frame", name, x, y: 0, width: 200, height: 100, layout: "none", children: [{ type: "rect", name: "Tombol", x: 20, y: 40, width: 100, height: 40 }] });

test("a cursor stands at the layer each agent worked on last", async () => {
  const figma = await openWindow();
  const { nodes, root } = await run(claude, "build_design", { spec: card("Satu", 0) });
  await run(codex, "build_design", { spec: card("Dua", 300) });
  const cursor = cursorOf(figma, "Claude Code");
  assert.deepEqual(cursors(figma).map((node) => node.name), ["Kursor Claude Code", "Kursor Codex"]);
  assert.deepEqual([place(cursor), place(cursorOf(figma, "Codex"))], [[140, 90], [440, 90]]);
  assert.equal(cursor.locked, true, "clicks and Select all pass it by");
  assert.notDeepEqual(cursor.children[0].fills, cursorOf(figma, "Codex").children[0].fills, "each kind of agent has its color");

  await run(claude, "update_nodes", { updates: [{ nodeId: nodes[1].id, props: { fill: "#1e6b4a" } }] });
  assert.equal(cursors(figma).length, 2);
  assert.deepEqual(place(cursorOf(figma, "Claude Code")), [90, 70], "on the button now");
  assert.equal(figma.currentPage.children.at(-1).name, "Kursor Claude Code", "above everything else");

  await run(codex, "update_nodes", { updates: [{ nodeId: nodes[1].id, props: { opacity: 0.5 } }] });
  const [one, two] = ["Claude Code", "Codex"].map((name) => cursorOf(figma, name));
  assert.equal(one.x, two.x);
  assert.ok(two.y - one.y >= one.height, "two at the same layer stand below each other");
  assert.equal(root.name, "Satu");
});

test("one undo takes back an edit and the place of its cursor", async () => {
  const figma = await openWindow();
  const { nodes } = await run(claude, "build_design", { spec: card("Satu", 0) });
  const button = await figma.getNodeByIdAsync(nodes[1].id);
  figma._test.resetUndo();
  await run(claude, "update_nodes", { updates: [{ nodeId: button.id, props: { opacity: 0.5 } }] });
  assert.equal(figma._test.undoDepth(), 1, "no step of its own");
  assert.equal(figma._test.pendingChanges(), 0);
  figma.triggerUndo();
  assert.equal(button.opacity, 1);
  assert.deepEqual(place(cursorOf(figma, "Claude Code")), [140, 90]);

  const failed = await claude.call("execute_code", { code: `(await figma.getNodeByIdAsync("${button.id}")).opacity = 0.2; throw new Error("rusak");` });
  assert.equal(failed.isError, true);
  assert.equal(button.opacity, 1);
  assert.deepEqual(cursors(figma).map(place), [[140, 90]], "a failed script leaves the cursor where it was");
  await run(claude, "update_nodes", { updates: [{ nodeId: button.id, props: { opacity: 0.7 } }] });
  assert.deepEqual(cursors(figma).map(place), [[90, 70]]);
});

test("agents do not see cursors in the file", async () => {
  const figma = await openWindow();
  const { nodes } = await run(claude, "build_design", { spec: card("Satu", 0) });
  const far = { type: "rect", name: "Jauh", x: 1000, y: 0, width: 100, height: 10 };
  const { root } = await run(codex, "build_design", { spec: far });
  assert.equal(cursors(figma).length, 2);
  const info = await run(codex, "get_document_info");
  assert.deepEqual([info.topLevelNodeCount, info.topLevelNodes.map((node) => node.name)], [2, ["Satu", "Jauh"]]);
  assert.equal((await run(codex, "find_nodes", { query: "kursor" })).total, 0);
  assert.equal((await run(codex, "find_nodes", { types: ["VECTOR", "GROUP"] })).total, 0);
  assert.equal((await run(codex, "find_nodes", { text: "Claude Code" })).total, 0);

  await run(claude, "get_changes");
  await sleep(600);
  const cursor = cursorOf(figma, "Codex");
  figma._test.emitChanges([{ type: "CREATE", node: cursor }, ...cursor.children.map((node) => ({ type: "CREATE", node })), { type: "PROPERTY_CHANGE", node: cursor, properties: ["x", "y"] }]);
  assert.equal((await run(claude, "get_changes")).total, 0);
  // The plugin of a colleague has its own.
  const [theirs, rect] = figma._test.setup(() => {
    const inside = figma.createRectangle();
    const group = Object.assign(figma.group([inside], figma.currentPage), { name: "Kursor Gemini CLI" });
    group.setPluginData("mcpBridgeCursor", JSON.stringify({ client: "3055/lain", label: "Gemini CLI", scale: 1 }));
    return [group, inside];
  });
  figma._test.emitChanges([{ type: "CREATE", node: rect, origin: "REMOTE" }, { type: "CREATE", node: theirs, origin: "REMOTE" }]);
  assert.equal((await run(claude, "get_changes")).total, 0);
  assert.equal((await run(codex, "get_document_info")).topLevelNodeCount, 2);

  // A script that takes the last layer, and one that measures the page.
  const script = await run(claude, "execute_code", { code: `
    const names = figma.currentPage.children.map((node) => node.name);
    const made = figma.createFrame(); made.name = "Baru"; made.x = 2000; made.resize(100, 100);
    return { names, last: figma.currentPage.children.at(-1).name };` });
  assert.deepEqual(script.result, { names: ["Satu", "Jauh"], last: "Baru" });
  assert.deepEqual(cursors(figma).map((node) => node.name).sort(), ["Kursor Claude Code", "Kursor Codex", "Kursor Gemini CLI"]);
  assert.deepEqual(place(cursorOf(figma, "Claude Code")), [2070, 90], "at what the script made");
  assert.deepEqual(place(cursorOf(figma, "Codex")), [1070, 5], "the others are back in their place");
  await run(claude, "execute_code", { code: `(await figma.getNodeByIdAsync("${nodes[1].id}")).opacity = 0.5;` });
  assert.deepEqual(place(cursorOf(figma, "Claude Code")), [90, 70], "or at the layer it names");
  const { root: next } = await run(codex, "build_design", { spec: { type: "frame", name: "Berikut", width: 10, height: 10 } });
  assert.deepEqual([next.x, next.y], [2200, 0], "free space is measured without them");
  assert.ok(root);
});

test("a saved version has no cursors in it", async () => {
  const figma = await openWindow();
  await run(claude, "build_design", { spec: card("Satu", 0) });
  let during;
  const save = figma.saveVersionHistoryAsync;
  figma.saveVersionHistoryAsync = (...args) => { during = cursors(figma).length; return save(...args); };
  await run(claude, "save_checkpoint", { title: "Awal" });
  assert.equal(during, 0);
  assert.deepEqual(cursors(figma).map(place), [[140, 90]]);
});

test("the user can turn them off, and that stays", async () => {
  const figma = await openWindow();
  const { root } = await run(claude, "build_design", { spec: card("Satu", 0) });
  assert.equal(cursors(figma).length, 1);
  plugin.click("cursors:off");
  await until(() => !cursors(figma).length, "the cursor to go");
  await until(async () => (await figma.clientStorage.getAsync("window")).cursors === false, "the setting");
  const move = (server, opacity) => run(server, "update_nodes", { updates: [{ nodeId: root.id, props: { opacity } }] });
  await move(claude, 0.5);
  assert.equal(cursors(figma).length, 0);
  plugin.click("compact:on");
  await until(async () => (await figma.clientStorage.getAsync("window")).compact === true, "the other setting");
  assert.equal((await figma.clientStorage.getAsync("window")).cursors, false);
  plugin.click("compact:off");
  plugin.click("cursors:on");
  await sleep(20);
  await move(codex, 0.6);
  assert.deepEqual(cursors(figma).map((node) => node.name), ["Kursor Codex"]);
});

test("cursors go away with the agent, after a while, and with the plugin", async () => {
  const guest = await start("gemini-cli-mcp-client");
  open.push(guest);
  await guest.close();
  const figma = await openWindow({ settings: { GONE_MS: 200, IDLE_MS: 1200 } });
  const { root } = await run(claude, "build_design", { spec: card("Satu", 0) });
  await run(codex, "update_nodes", { updates: [{ nodeId: root.id, props: { opacity: 0.5 } }] });
  assert.equal(cursors(figma).length, 2);
  plugin.dropConnection(FIRST + 1);
  await sleep(100);
  assert.equal(cursors(figma).length, 2, "it may be right back");
  await until(() => cursors(figma).length === 1, "the agent that left");
  await until(() => cursors(figma).length === 0, "the one that is done", 3000);

  await until(() => plugin.agents().length === 2, "both agents again");
  await run(claude, "update_nodes", { updates: [{ nodeId: root.id, props: { opacity: 0.6 } }] });
  assert.equal(cursors(figma).length, 1);
  plugin.close();
  assert.equal(cursors(figma).length, 0);
});

test("what a crash left behind goes when the plugin starts", async () => {
  const figma = await openWindow();
  await run(claude, "build_design", { spec: card("Satu", 0) });
  assert.equal(cursors(figma).length, 1);
  plugin.close({ crash: true });
  assert.equal(cursors(figma).length, 1);
  await openWindow({ figma });
  assert.deepEqual(figma.currentPage.children.map((node) => node.name), ["Satu"]);
});

test("a cursor follows its agent to another page, and is larger when the user is zoomed out", async () => {
  const figma = await openWindow();
  const page = figma._test.setup(() => figma.createPage());
  await run(claude, "build_design", { spec: card("Satu", 0) });
  const { width } = cursorOf(figma, "Claude Code");
  figma.viewport.zoom = 0.25;
  await run(claude, "build_design", { spec: card("Dua", 0), parentId: page.id });
  assert.equal(cursors(figma).length, 0);
  const [cursor] = cursors(figma, page);
  assert.equal(Math.round(cursor.width / width * 10) / 10, 3);
  figma.viewport.zoom = 0.26;
  await run(claude, "build_design", { spec: card("Tiga", 300), parentId: page.id });
  assert.deepEqual(cursors(figma, page), [cursor], "a little zooming does not draw it again");
});

test("without a cursor, the edit works all the same", async () => {
  const figma = await openWindow();
  figma.group = () => { throw new Error("tidak bisa"); };
  const { root } = await run(claude, "build_design", { spec: card("Satu", 0) });
  assert.deepEqual(figma.currentPage.children.map((node) => node.name), ["Satu"], "and no parts are left");
  assert.equal(root.name, "Satu");
});
