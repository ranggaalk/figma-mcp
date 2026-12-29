// The plugin window: what it says about the work of the agents, with real
// servers, the real plugin code and a mocked Figma.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";
import { build } from "esbuild";
import { connectPlugin, jsonOf, openPlugin, ROOT, sleep, startServer, testPort, textOf, until } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const FIRST = testPort(3970);
const PORTS = [FIRST, FIRST + 1];
const OLD = testPort(3975);

let claude, codex, plugin;
const open = [];
before(async () => {
  claude = await startServer({ port: `${FIRST}-${FIRST + 1}`, clientInfo: { name: "claude-code", version: "1" } });
});
after(() => claude.close());
afterEach(async () => {
  plugin?.close();
  plugin = undefined;
  for (const server of open.splice(0)) await server.close();
});

async function openWindow(figma, agents = 1) {
  plugin = openPlugin({ ports: PORTS, figma });
  await until(() => plugin.agents().length === agents && !plugin.agents().some(([name]) => name === "Agent"), "the agents");
  return plugin.figma;
}
const run = async (server, name, args) => {
  const result = await server.call(name, args);
  assert.ok(!result.isError, textOf(result));
  return jsonOf(result);
};
const shows = (pattern) => until(() => pattern.test(plugin.text()), `${pattern} in: ${plugin.text()}`);
const screen = {
  type: "frame", name: "Pesanan", width: 390, height: 700, padding: 20, gap: 12, fill: "#ffffff",
  children: [
    { type: "text", name: "Total", text: "Rp81.000", size: 16, color: "#8a938e" },
    { type: "frame", name: "Tombol Bayar", width: "fill", height: 44, radius: 4, fill: "#dde5e0" },
  ],
};
/** Takes over the pictures Figma makes. */
let draw;
const mock = () => createMockFigma({ exportImpl: (node) => (draw ? draw(node) : new Uint8Array([1])) });
const drawn = async () => {
  draw = undefined;
  const figma = mock();
  await openWindow(figma);
  const { nodes } = await run(claude, "build_design", { spec: screen });
  await until(() => plugin.activity.some((message) => message.after), "the picture of the new screen");
  return { figma, id: (name) => nodes.find((node) => node.name === name).id };
};

test("without an agent the window says what to do, and with one it says who", async () => {
  plugin = openPlugin({ ports: [PORTS[1]] });
  await shows(/Belum ada agent yang tersambung/);
  await until(() => plugin.figma._test.stats.window, "the size");
  assert.deepEqual(plugin.figma._test.stats.window, [320, 72], "as high as what is in it");
  plugin.close();
  const figma = await openWindow();
  await shows(/Claude Code sudah tersambung/);
  assert.deepEqual(plugin.agents(), [["Claude Code", String(FIRST), "siap"]]);
  assert.ok(!/Semua/.test(plugin.text()), "one agent needs no list of all");
  await until(() => figma._test.stats.window?.[1] === 600, "the full height");
});

test("a new screen: name, tool, parts and a picture", async () => {
  await drawn();
  await until(() => plugin.title() === "Menyusun layar Pesanan", "the title");
  assert.match(plugin.texts("meta")[0], /^build_design \d\d\.\d\d$/);
  await shows(/3 layer baru Total 1 layer Tombol Bayar 1 layer/);
  await until(() => plugin.app.all.find((element) => element.tagName === "canvas")?.painted === 1, "the picture on the page");
});

test("a change shows the values and the picture from before and after", async () => {
  const { figma, id } = await drawn();
  const order = [];
  const button = await figma.getNodeByIdAsync(id("Tombol Bayar"));
  draw = async (node) => {
    await sleep(20);
    // Figma draws what is there when it finishes.
    order.push(`${node.name} ${button.cornerRadius}`);
    return new Uint8Array([1, 2, 3]);
  };
  // Agents' changes are reported for a moment after the edit. This one is the user's.
  await sleep(600);
  button.strokeWeight = 2;
  figma._test.emitChanges([{ type: "PROPERTY_CHANGE", node: button, properties: ["strokeWeight"] }]);
  await run(claude, "update_nodes", { updates: [
    { nodeId: id("Tombol Bayar"), props: { fill: "#1e6b4a", radius: 12 } }, { nodeId: id("Total"), props: { size: 22 } },
  ] });
  await until(() => plugin.activity.filter((message) => message.after).length === 2, "the picture afterwards");
  assert.deepEqual(order, ["Pesanan 4", "Pesanan 12"], "one before the change, one after it");
  assert.equal(plugin.activity.filter((message) => message.before).length, 1);
  assert.equal(plugin.title(), "Mengubah tampilan Pesanan");
  await shows(/2 layer berubah Sebelum Sesudah/);
  await shows(/Tombol Bayar Latar #dde5e0 #1e6b4a Sudut 4 12/i);
  await shows(/Total Ukuran 16 22/);
  assert.ok(!/Tinggi|Lebar/.test(plugin.text()), "sizes that only follow from the rest are left out");

  const source = () => plugin.app.all.find((element) => element.tagName === "canvas").getAttribute("data-image");
  const now = source();
  plugin.click("when:Sebelum");
  assert.notEqual(source(), now);
  plugin.click(`show:${id("Total")}`);
  await until(() => figma.currentPage.selection[0]?.id === id("Total"), "the layer to be selected");

  await shows(/Riwayat sejak \d\d\.\d\d Menyusun layar Pesanan build_design 3 layer/);
  plugin.click(plugin.app.find("past")[0].getAttribute("data-act"));
  assert.equal(plugin.title(), "Menyusun layar Pesanan", "an earlier call can be opened again");
  await run(claude, "update_nodes", { updates: [{ nodeId: id("Total"), props: { text: "Rp90.000" } }] });
  await until(() => plugin.title() === "Mengganti 1 teks di Pesanan", "the window to follow the agent again");
  await shows(/Teks Rp81\.000 Rp90\.000/);
  await until(() => plugin.activity.filter((message) => message.after).length === 3, "the last picture");
  assert.equal(order.length, 3, "nothing changed in between, so the last picture served as the one before");
});

test("a size shows when it was asked for, and a token by its name", async () => {
  const { figma, id } = await drawn();
  await run(claude, "define_tokens", { collections: [{ name: "Kopi", variables: { "warna/utama": "#0b6342" } }] });
  await shows(/Membuat 1 warna define_tokens/);
  await run(claude, "update_nodes", { updates: [{ nodeId: id("Tombol Bayar"), props: { height: 52, fill: { variable: "warna/utama" } } }] });
  await shows(/Latar #dde5e0 warna\/utama/i);
  await shows(/Tinggi 44 52/);
  assert.equal(figma._test.stats.notice, undefined);
});

test("scripts: what they changed, made and removed", async () => {
  const { figma, id } = await drawn();
  const button = await figma.getNodeByIdAsync(id("Tombol Bayar"));
  const reply = run(claude, "execute_code", { code: `
    const button = await figma.getNodeByIdAsync("${button.id}");
    button.opacity = 0.5;
    const badge = figma.createRectangle(); badge.name = "Lencana"; button.parent.appendChild(badge);
    (await figma.getNodeByIdAsync("${id("Total")}")).remove();` });
  await until(() => figma.currentPage.findOne((node) => node.name === "Lencana"), "the new layer");
  // Figma reports it a moment later.
  figma._test.emitChanges([{ type: "CREATE", node: figma.currentPage.findOne((node) => node.name === "Lencana") }]);
  await reply;
  await shows(/3 layer berubah/);
  await shows(/Tombol Bayar Opasitas 100% 50%/);
  await shows(/Total dihapus/);
  await shows(/Lencana baru/);
  assert.equal(plugin.title(), "Menjalankan skrip di Pesanan");
});

test("a failure says what happened, what it did to the file, and the original message", async () => {
  const { id } = await drawn();
  const failed = await claude.call("update_nodes", { updates: [{ nodeId: id("Total"), props: { font: "Satoshi" } }] });
  assert.equal(failed.isError, true);
  await until(() => plugin.title() === "Font Satoshi belum terpasang", `the failure, not ${plugin.title()}`);
  await shows(/Tidak ada yang berubah di file Anda\./);
  await shows(/Pesan asli .*"Satoshi"/);

  await claude.call("execute_code", { code: `(await figma.getNodeByIdAsync("${id("Total")}")).opacity = 0.2; throw new Error("rusak di tengah");` });
  await until(() => plugin.title() === "Perintah ini gagal", "the second failure");
  await shows(/rusak di tengah/);
  assert.ok(!/Tidak ada yang berubah/.test(plugin.text()), "it had started to change the file");
  await shows(/Perubahan yang sempat dibuat sudah dibatalkan/);
});

test("an agent that waits sees for whom, and calls without a command show too", async () => {
  codex = await startServer({ port: `${FIRST}-${FIRST + 1}`, clientInfo: { name: "codex-mcp-client", title: "Codex", version: "1" } });
  open.push(codex);
  const figma = createMockFigma();
  const [card] = figma._test.setup(() => [Object.assign(figma.createFrame(), { name: "Kartu" })]);
  await openWindow(figma, 2);
  await codex.call("get_skill", { name: "ui-design" });
  plugin.openTab("Codex");
  await until(() => plugin.title() === "Membaca panduan ui-design", "the guide");
  assert.match(plugin.texts("meta")[0], /^get_skill /);

  const long = run(claude, "execute_code", { code: "figma.createRectangle(); await new Promise((d) => setTimeout(d, 900));" });
  await until(() => figma.currentPage.children.length === 2, "the long edit");
  const next = run(codex, "update_nodes", { updates: [{ nodeId: card.id, props: { opacity: 0.5 } }] });
  await shows(/Menunggu Claude Code selesai/);
  assert.deepEqual(plugin.agents().map(([, , state]) => state), ["bekerja", "menunggu"]);
  assert.match(plugin.texts("meta")[0], /^update_nodes menunggu \d+ detik$/);
  await Promise.all([long, next]);
  await shows(/1 layer berubah/);
  plugin.openTab("Semua");
  assert.equal(plugin.title(), "2 agent tersambung");
});

test("the small window keeps its size setting and takes no pictures", async () => {
  const { figma, id } = await drawn();
  plugin.click("compact:on");
  await until(() => figma._test.stats.window[1] === 72, "the small size");
  let exported = 0;
  draw = () => { exported++; return new Uint8Array([1]); };
  await run(claude, "update_nodes", { updates: [{ nodeId: id("Total"), props: { opacity: 0.5 } }] });
  await shows(/^Mengubah Total di Pesanan update_nodes \d\d\.\d\d$/);
  await sleep(50);
  assert.equal(exported, 0);
  plugin.close();

  await openWindowSmall(figma);
  plugin.click("compact:off");
  await until(() => figma._test.stats.window[1] === 600, "the full size");
  await until(async () => (await figma.clientStorage.getAsync("window")).compact === false, "the setting");
});
async function openWindowSmall(figma) {
  plugin = openPlugin({ ports: PORTS, figma });
  await shows(/^Claude Code siap port \d+$/);
}

test("a window that shows nothing costs nothing, and hears nothing of the calls", async () => {
  const server = await startServer({ port: OLD });
  open.push(server);
  const figma = mock();
  let exported = 0;
  draw = () => { exported++; return new Uint8Array([1]); };
  const old = await connectPlugin({ port: OLD, figma });
  try {
    const heard = [];
    old.ws.on("message", (data) => heard.push(JSON.parse(data.toString()).type));
    const { root } = await run(server, "build_design", { spec: screen });
    await run(server, "update_nodes", { updates: [{ nodeId: root.id, props: { opacity: 0.5 } }] });
    await sleep(100);
    assert.equal(exported, 0);
    assert.deepEqual([...new Set(heard)].sort(), ["command", "start"]);
  } finally {
    await old.close();
  }
});

test("every tool has a name in words and an icon", async () => {
  const { outputFiles } = await build({ entryPoints: [ROOT + "plugin/src/ui/words.ts"], bundle: true, write: false, format: "esm" });
  const words = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
  const { tools } = await claude.client.listTools();
  assert.deepEqual(words.TOOL_NAMES.toSorted(), tools.map((tool) => tool.name).sort());
  const icons = JSON.parse(readFileSync(ROOT + "plugin/src/ui/icons.json", "utf8"));
  for (const tool of words.TOOL_NAMES) {
    const call = { tool, args: {}, layers: {}, commands: 0 };
    assert.ok(icons.includes(words.iconOf(call)), tool);
    // Before anything is known about the call, too.
    assert.match(words.titleOf(call), /^[A-Z][^{}[\]]+$/, tool);
    assert.ok(!/undefined|null|NaN|Menjalankan \w+_/.test(words.titleOf(call)), `${tool}: ${words.titleOf(call)}`);
  }
  for (const type of ["TEXT", "FRAME", "COMPONENT", "INSTANCE", "COMPONENT_SET", "ELLIPSE", "LINE", "GROUP", "VECTOR", "SECTION", "RECTANGLE"]) assert.ok(icons.includes(words.layerIcon(type)), type);
  const used = readFileSync(ROOT + "plugin/src/ui/view.ts", "utf8").matchAll(/icon\((?:[\w.()]+ \? )?"([\w-]+)"/g);
  for (const [, name] of used) assert.ok(icons.includes(name), name);
});
