// Several agents in one file: each has its own server on its own port, and one
// plugin window talks to all of them.

import assert from "node:assert/strict";
import { homedir, tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { after, afterEach, before, test } from "node:test";
import { jsonOf, connectPlugin, openPlugin, ROOT, sleep, startServer, testPort, textOf, until } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";
import { agentInfo } from "../dist/agent.js";
import { DEFAULT_PORT, LAST_PORT } from "../dist/protocol.js";

const FIRST = testPort(3930);
const PORTS = [FIRST, FIRST + 1, FIRST + 2];
const RANGE = `${PORTS[0]}-${PORTS[2]}`;
const CLAUDE = { name: "claude-code", version: "2.1.0" };
const CODEX = { name: "codex-mcp-client", title: "Codex", version: "1.0.0" };
const start = (clientInfo, extra = {}) => startServer({ port: RANGE, clientInfo, ...extra });

let claude, codex, plugin;
const open = [];
const later = globalThis.setTimeout;
before(async () => {
  claude = await start(CLAUDE);
  await until(async () => jsonOf(await claude.call("get_status")).bridge?.listening ?? jsonOf(await claude.call("get_status")).listening, "the first server");
  codex = await start(CODEX, { cwd: tmpdir() });
});
after(() => Promise.all([claude.close(), codex.close()]));
afterEach(async () => {
  plugin?.close();
  plugin = undefined;
  for (const server of open.splice(0)) await server.close();
  await sleep(50);
});

async function openWindow(figma) {
  plugin = openPlugin({ ports: PORTS, figma });
  await until(() => plugin.agents().length === 2 && !plugin.agents().some(([name]) => name === "Agent"), "both agents");
  return plugin.figma;
}
const run = async (server, name, args) => {
  const result = await server.call(name, args);
  assert.ok(!result.isError, textOf(result));
  return jsonOf(result);
};

test("each agent gets its own port, and one window works for both", async () => {
  const figma = await openWindow();
  assert.equal(plugin.title(), "2 agent tersambung");
  assert.deepEqual(plugin.agents().map(([name, port]) => [name, port]), [["Claude Code", String(FIRST)], ["Codex", String(FIRST + 1)]]);

  const [one, two] = await Promise.all([
    run(claude, "build_design", { spec: { type: "frame", name: "Dari Claude" } }),
    run(codex, "build_design", { spec: { type: "frame", name: "Dari Codex" } }),
  ]);
  assert.deepEqual([one.root.name, two.root.name], ["Dari Claude", "Dari Codex"], "every reply went to the agent that asked");
  assert.deepEqual(figma.currentPage.children.map((n) => n.name).sort(), ["Dari Claude", "Dari Codex"]);
  await until(() => plugin.history().length === 2, "both edits in the history");
  const lines = plugin.everyone();
  assert.match(lines[0], new RegExp(`^Claude Code .*port ${FIRST} Menyusun Dari Claude build_design 1 layer, \\d\\d\\.\\d\\d$`));
  assert.match(lines[1], new RegExp(`^Codex .*port ${FIRST + 1} Menyusun Dari Codex build_design 1 layer, \\d\\d\\.\\d\\d$`));

  const status = await run(codex, "get_status");
  assert.equal(status.bridge.url, `ws://127.0.0.1:${FIRST + 1}`);
  assert.deepEqual(status.otherAgents, [{ name: "Claude Code", port: FIRST, editedInTheLastMinute: true }]);
});

test("edits of two agents take turns, and reading goes on meanwhile", async () => {
  const figma = await openWindow();
  figma.order = [];
  const script = (name) => `figma.order.push("${name} mulai"); const r = figma.createRectangle(); await new Promise((d) => setTimeout(d, 300)); r.name = "${name}"; figma.order.push("${name} selesai");`;
  const first = run(claude, "execute_code", { code: script("claude") });
  await until(() => figma.order.length === 1, "the first edit");
  const second = run(codex, "execute_code", { code: script("codex") });
  await run(codex, "get_document_info");
  assert.deepEqual(figma.order, ["claude mulai"], "the read did not wait for the edit");
  await Promise.all([first, second]);
  assert.deepEqual(figma.order, ["claude mulai", "claude selesai", "codex mulai", "codex selesai"]);
});

test("an edit that expires while waiting names the agent it waited for", async () => {
  const figma = await openWindow();
  const long = run(claude, "execute_code", { code: "figma.createRectangle().name = 'lama'; await new Promise((d) => setTimeout(d, 1500));" });
  await until(() => figma.currentPage.children.length === 1, "the long edit");
  const late = await codex.call("execute_code", { code: "figma.createEllipse();", timeoutMs: 1000 });
  assert.equal(late.isError, true);
  assert.match(textOf(late), new RegExp(`did not start.*Claude Code \\(port ${FIRST}\\) was still running execute_code`, "s"));
  await long;
  assert.deepEqual(figma.currentPage.children.map((n) => n.name), ["lama"]);
  // Each agent is told only about its own cancellations.
  assert.equal((await run(codex, "get_status")).recentCancellations.length, 1);
  assert.equal((await run(claude, "get_status")).recentCancellations.length, 0);
});

test("an agent that leaves takes only its own work along, and the next one gets its port", async () => {
  const figma = await openWindow();
  const third = await start({ name: "third-agent", version: "1" });
  await until(() => plugin.agents()[2]?.[0] === "third-agent", "the third agent");
  assert.deepEqual(plugin.agents()[2].slice(0, 2), ["third-agent", String(FIRST + 2)]);

  const lost = codex.call("execute_code", { code: "figma.createRectangle().name = 'codex'; await new Promise((d) => setTimeout(d, 5000));" });
  await until(() => figma.currentPage.children.length === 1, "the edit of Codex");
  const kept = run(claude, "build_design", { spec: { type: "frame", name: "Claude" } });
  await until(() => plugin.agents()[0][2] === "menunggu", "the edit of Claude Code to wait its turn");
  plugin.dropConnection(FIRST + 1);
  assert.match(textOf(await lost), /disconnected before the command finished/);
  await kept;
  assert.deepEqual(figma.currentPage.children.map((n) => n.name), ["Claude"], "the cancelled edit was rolled back, the other one stayed");
  await until(() => plugin.agents().length === 3, "Codex to come back");

  await third.close();
  await until(() => plugin.agents().length === 2, "the third agent to leave");
  open.push(await start({ name: "fourth-agent", version: "1" }));
  await until(() => plugin.agents()[2]?.[0] === "fourth-agent", "the fourth agent");
  assert.equal(plugin.agents()[2][1], String(FIRST + 2));
});

test("get_changes tells every agent what the user and the other agents did", async () => {
  const figma = createMockFigma();
  const [title, note] = figma._test.setup(() => ["Judul", "Catatan"].map((name) => Object.assign(figma.createRectangle(), { name })));
  await openWindow(figma);
  const changed = (node, property) => figma._test.emitChanges([{ type: "PROPERTY_CHANGE", node, properties: [property] }]);
  const names = (list) => (list?.changes ?? []).map((c) => c.name);

  changed(title, "x");
  assert.deepEqual(names(await run(claude, "get_changes")), ["Judul"]);
  assert.deepEqual(names(await run(codex, "get_changes")), ["Judul"], "reading does not take the news from the others");
  assert.equal((await run(codex, "get_changes")).total, 0);

  await run(claude, "update_nodes", { updates: [{ nodeId: note.id, props: { opacity: 0.5 } }] });
  changed(note, "opacity");
  const mine = await run(claude, "get_changes");
  assert.equal(mine.total, 0);
  assert.equal(mine.byOtherAgents, undefined);
  const news = await run(codex, "get_changes");
  assert.equal(news.total, 0, "it was not the user");
  assert.deepEqual(news.byOtherAgents.changes.map(({ name, by, properties }) => ({ name, by, properties })), [
    { name: "Catatan", by: `Claude Code (port ${FIRST})`, properties: ["opacity"] },
  ]);
  assert.equal((await run(codex, "get_changes")).byOtherAgents, undefined, "reported once");

  // The agent that connects later hears what the user did since the plugin started.
  open.push(await start({ name: "third-agent", version: "1" }));
  await until(() => plugin.agents()[2]?.[0] === "third-agent", "the third agent");
  assert.deepEqual(names(await run(open[0], "get_changes")), ["Judul"]);
});

test("the next agent on a port does not take over what the last one did or read", async () => {
  const figma = createMockFigma();
  const [title, note] = figma._test.setup(() => ["Judul", "Catatan"].map((name) => Object.assign(figma.createRectangle(), { name })));
  const changed = (node, property) => figma._test.emitChanges([{ type: "PROPERTY_CHANGE", node, properties: [property] }]);
  await openWindow(figma);
  const third = await start({ name: "third-agent", version: "1" });
  await until(() => plugin.agents()[2]?.[0] === "third-agent", "the third agent");

  // It reads the news, edits, moves the selection, and has a command cancelled.
  changed(title, "x");
  assert.equal((await run(third, "get_changes")).total, 1);
  await run(third, "update_nodes", { updates: [{ nodeId: note.id, props: { opacity: 0.5 } }] });
  changed(note, "opacity");
  await third.call("execute_code", { code: "figma.createRectangle(); await new Promise(() => {});", timeoutMs: 1000 });
  assert.equal((await run(third, "get_status")).recentCancellations.length, 1);
  const busy = (status) => status.otherAgents.find((other) => other.port === FIRST + 2)?.editedInTheLastMinute;
  assert.equal(busy(await run(claude, "get_status")), true);

  // The same agent after a short break is still the same agent.
  plugin.dropConnection(FIRST + 2);
  await until(() => plugin.agents().length === 2, "the third agent to drop");
  await until(() => plugin.agents()[2]?.[0] === "third-agent", "the third agent to return");
  assert.equal(busy(await run(claude, "get_status")), true);
  assert.equal((await run(third, "get_changes")).total, 0);

  await third.close();
  await until(() => plugin.agents().length === 2, "the third agent to leave");
  // Nobody else is at work any more, so the result is shown again.
  const { root } = await run(claude, "build_design", { spec: { type: "frame", name: "Sendiri" } });
  assert.deepEqual(figma.currentPage.selection.map((n) => n.id), [root.id]);

  open.push(await start({ name: "third-agent", version: "1" }));
  await until(() => plugin.agents()[2]?.[0] === "third-agent", "the next agent");
  assert.equal(busy(await run(claude, "get_status")), false);
  const status = await run(open[0], "get_status");
  assert.equal(status.recentCancellations.length, 0);
  assert.equal(status.lastCancellation, undefined);
  assert.deepEqual((await run(open[0], "get_changes")).changes.map((c) => c.name), ["Judul"], "news for this one");
  // Who did it stays known after the agent has left.
  assert.deepEqual((await run(claude, "get_changes")).byOtherAgents.changes.map((c) => [c.name, c.by]), [["Catatan", `third-agent (port ${FIRST + 2})`]]);
});

test("changes are not mistaken for another agent's when edits follow each other closely", async () => {
  const figma = createMockFigma();
  const [a, b] = figma._test.setup(() => ["A", "B"].map((name) => Object.assign(figma.createRectangle(), { name })));
  // Figma reports an edit about 100 ms after it.
  // The timer is taken from outside the edit: the plugin silences those an edit leaves behind.
  figma.report = (node) => later(() => figma._test.emitChanges([{ type: "PROPERTY_CHANGE", node, properties: ["x"] }]), 100);
  await openWindow(figma);
  const move = (server, node) => run(server, "execute_code", { code: `const n = await figma.getNodeByIdAsync("${node.id}"); n.x = 5; figma.report(n);` });
  await Promise.all([move(claude, a), move(codex, b)]);
  await sleep(200);
  const seen = async (server) => (await run(server, "get_changes")).byOtherAgents?.changes.map((c) => c.name);
  assert.deepEqual([await seen(claude), await seen(codex)], [["B"], ["A"]]);
});

test("one agent's result is not taken for the user's selection by another", async () => {
  const figma = createMockFigma();
  const chosen = figma._test.setup(() => {
    const frame = figma.createFrame();
    frame.name = "Pilihan pengguna";
    figma.currentPage.selection = [frame];
    return frame;
  });
  await openWindow(figma);
  // Alone at work, an agent still shows its result.
  const { root } = await run(claude, "build_design", { spec: { type: "frame", name: "Satu" } });
  assert.deepEqual(figma.currentPage.selection.map((n) => n.id), [root.id]);

  figma._test.setup(() => { figma.currentPage.selection = [chosen]; });
  await run(codex, "build_design", { spec: { type: "frame", name: "Dua" } });
  assert.deepEqual(figma.currentPage.selection.map((n) => n.id), [chosen.id], "with another agent at work, the user keeps the selection");

  // Moving the selection on purpose is allowed. The other agent then has to look before it counts on it.
  await run(claude, "show_in_figma", { nodeIds: [root.id] });
  const guess = await codex.call("execute_code", { code: "figma.currentPage.selection[0].name = 'salah';" });
  assert.equal(guess.isError, true);
  assert.match(textOf(guess), /show_in_figma may have changed the selection/);
  assert.equal(root.name, "Satu");
  assert.equal((await run(codex, "get_status")).selection[0].id, root.id);
  await run(codex, "execute_code", { code: "figma.currentPage.selection[0].opacity = 0.5;" });
});

test("a full range and an older plugin are explained", async () => {
  open.push(await start({ name: "third-agent", version: "1" }));
  const old = await connectPlugin({ port: FIRST });
  try {
    const waiting = await until(async () => {
      const status = await run(codex, "get_status");
      return status.connected === false && status;
    }, "Codex without a plugin");
    assert.match(waiting.hint, new RegExp(`listens on ${FIRST + 1}.*older version that knows only one port`, "s"));
    assert.doesNotMatch((await run(open[0], "get_status")).hint, /in use/);
  } finally {
    await old.close();
  }
  await until(async () => (await run(open[0], "get_status")).listening, "the third server");
  open.push(await start({ name: "fifth-agent", version: "1" }));
  const { hint } = await until(async () => {
    const status = await run(open[1], "get_status");
    return status.listenError && status;
  }, "the full range");
  assert.match(hint, new RegExp(`Ports ${FIRST} to ${FIRST + 2} are all in use`));
});

test("the ports are the same in the server, the plugin window and its manifest", () => {
  const ports = Array.from({ length: LAST_PORT - DEFAULT_PORT + 1 }, (_, i) => DEFAULT_PORT + i);
  const html = readFileSync(ROOT + "plugin/ui.html", "utf8");
  assert.deepEqual(["DEFAULT_PORT", "LAST_PORT"].map((name) => Number(html.match(new RegExp(`\\b${name} = (\\d+);`))[1])), [DEFAULT_PORT, LAST_PORT]);
  const { networkAccess } = JSON.parse(readFileSync(ROOT + "plugin/manifest.json", "utf8"));
  assert.deepEqual(networkAccess.devAllowedDomains, ports.flatMap((port) => [`http://localhost:${port}`, `ws://localhost:${port}`]));
});

test("FIGMA_BRIDGE_PORT takes a port or a range, and nothing else", () => {
  for (const setting of ["abc", "3064-3055", "0", "70000", "3055,3056"]) {
    const { status, stderr } = spawnSync(process.execPath, [ROOT + "dist/server.js"], { env: { ...process.env, FIGMA_BRIDGE_PORT: setting }, input: "", encoding: "utf8" });
    assert.notEqual(status, 0, setting);
    assert.match(stderr, /must be a port or a range/, setting);
  }
});

test("agents get the name people know, and a folder only when it says something", () => {
  assert.deepEqual(agentInfo({ name: "claude-code", version: "2.1.0" }, "/work/kopi-app"), { name: "Claude Code", version: "2.1.0", folder: "kopi-app" });
  assert.deepEqual(agentInfo({ name: "x", title: "Nama Baru" }, "/"), { name: "Nama Baru" });
  assert.deepEqual(agentInfo({ name: "alat-sendiri" }, homedir()), { name: "alat-sendiri" });
  assert.deepEqual(agentInfo(undefined, "/work/a"), { name: "Agent", folder: "a" });
  assert.equal(agentInfo({ name: "n".repeat(200) }, "/").name.length, 40);
});
