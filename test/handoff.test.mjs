// Working with code and with the user: get_code_context, export_assets,
// sync_copy, preview_design, prepare_handoff, link_prototype, get_changes,
// show_in_figma and select_file.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, loadFonts, ROOT, sleep, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3910);
let server;
let plugin;
let figma;
let dir;

async function run(name, args) {
  const result = await server.call(name, args);
  assert.equal(result.isError, undefined, textOf(result));
  return jsonOf(result);
}
async function fails(name, args, pattern) {
  const result = await server.call(name, args);
  assert.equal(result.isError, true, "should have failed: " + textOf(result));
  assert.match(textOf(result), pattern);
}
const node = (id) => figma.getNodeByIdAsync(id);
const build = async (spec, more = {}) => node((await run("build_design", { spec, ...more })).root.id);
const screen = (name, children = [], extra = {}) => build({ type: "frame", name, width: 390, padding: 16, gap: 8, children, ...extra });
const text = (name, value) => ({ type: "text", name, text: value });
const button = { type: "frame", name: "Button", padding: 12, fill: "#0969DA", children: [text("Label", "Masuk")] };

async function connect(options) {
  await plugin?.close();
  figma = createMockFigma(options);
  await loadFonts(figma);
  plugin = await connectPlugin({ port: PORT, figma });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bridge-handoff-"));
  server = await startServer({ port: PORT });
});
after(async () => {
  await plugin?.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => connect());

test("sync_copy exports the visible text and applies the edited file", async () => {
  const login = await screen("Login", [text("Title", "Masuk"), button, { ...text("Error", "Salah"), visible: false }]);
  const path = join(dir, "login.json");
  const exported = await run("sync_copy", { action: "export", nodeId: login.id, path });
  assert.deepEqual([exported.texts, exported.hiddenTextsLeftOut, exported.status], [2, 1, "created"]);
  const file = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(file.texts.map((t) => [t.layer, t.original]), [["Login / Title", "Masuk"], ["Login / Button / Label", "Masuk"]]);
  await fails("sync_copy", { action: "apply", path }, /Nothing to apply: 2 text\(s\) are the same/);

  file.texts[0].text = "Selamat datang";
  writeFileSync(path, JSON.stringify(file));
  await fails("sync_copy", { action: "export", nodeId: login.id, path }, /already exists and is different/);
  const depth = figma._test.undoDepth();
  const applied = await run("sync_copy", { action: "apply", path });
  assert.deepEqual([applied.changed, applied.notEdited], [1, 1]);
  assert.equal(login.children[0].characters, "Selamat datang");
  assert.equal(figma._test.undoDepth(), depth + 1);
});

test("sync_copy leaves texts alone that changed in Figma, unless forced", async () => {
  const login = await screen("Login", [text("Title", "Masuk"), text("Hint", "Lupa sandi?")]);
  const path = join(dir, "conflict.json");
  await run("sync_copy", { action: "export", nodeId: login.id, path });
  const file = JSON.parse(readFileSync(path, "utf8"));
  file.texts[0].text = "Sign in";
  file.texts[1].text = "Forgot password?";
  writeFileSync(path, JSON.stringify(file));
  await run("update_nodes", { updates: [{ nodeId: login.children[0].id, props: { text: "Halo" } }] });

  const applied = await run("sync_copy", { action: "apply", path });
  assert.equal(applied.changed, 1);
  assert.deepEqual(applied.conflicts.map((c) => [c.inFigma, c.inFile]), [["Halo", "Sign in"]]);
  assert.equal(login.children[0].characters, "Halo");
  await run("sync_copy", { action: "apply", path, force: true });
  assert.equal(login.children[0].characters, "Sign in");
});

test("sync_copy puts a translation from a CSV into a copy of the frame", async () => {
  const login = await screen("Login", [text("Title", 'Masuk, "cepat"'), text("Hint", "Lupa\nsandi?")]);
  const path = join(dir, "login.csv");
  await run("sync_copy", { action: "export", nodeId: login.id, path });
  const csv = readFileSync(path, "utf8");
  assert.ok(csv.startsWith("\uFEFFid,layer,original,text\r\n#"), "ids start with # so Excel does not read them as a time");
  const { parseCsv } = await import(ROOT + "dist/files.js");
  const rows = parseCsv(csv.slice(1));
  assert.deepEqual(rows[2].slice(2), ["Lupa\nsandi?", "Lupa\nsandi?"]);
  rows[1][3] = "Sign in, fast";
  rows[2][3] = "";
  // Excel in Indonesian writes semicolons.
  writeFileSync(path, "\uFEFF" + rows.map((row) => row.map((v) => `"${v.replace(/"/g, '""')}"`).join(";")).join("\r\n"));

  const applied = await run("sync_copy", { action: "apply", path, copyName: "Login (EN)" });
  assert.deepEqual([applied.changed, applied.emptyInFile], [1, ["Login / Hint"]]);
  assert.equal(login.children[0].characters, 'Masuk, "cepat"', "the original stays");
  const copy = await node(applied.copy.id);
  assert.deepEqual([copy.name, copy.children[0].characters, copy.children[1].characters], ["Login (EN)", "Sign in, fast", "Lupa\nsandi?"]);
  assert.ok(copy.x >= login.x + login.width || copy.y >= login.y + login.height, "next to the original, not on top");
});

test("get_code_context gives CSS, tokens, components and assets", async () => {
  await run("define_tokens", {
    collections: [
      { name: "P", variables: { white: "#FFFFFF", black: "#000000" } },
      { name: "S", modes: ["Light", "Dark"], variables: { "bg/page": { Light: "{white}", Dark: "{black}" } } },
    ],
  });
  const chip = await build({ type: "component", name: "Chip", padding: 4, children: [text("Label", "Chip")] });
  await run("create_component_set", { componentId: chip.id, description: "Filter", properties: [{ name: "Label", type: "text", layer: "Label" }] });
  await chip.addDevResourceAsync("https://example.com/chip.tsx", "Chip.tsx");
  const page = await screen("Page", [text("Title", "Halo"), { type: "svg", icon: "bell" }, { type: "instance", component: "Chip", props: { Label: "Baru" } }], { fill: { variable: "bg/page" } });

  const context = await run("get_code_context", { nodeId: page.id });
  assert.match(context.tree.css, /background: var\(--bg-page, #FFFFFF\)/);
  assert.deepEqual(context.tokens["bg/page"], { collection: "S", values: { Light: { alias: "white", value: "#FFFFFF" }, Dark: { alias: "black", value: "#000000" } } });
  const [title, icon, instance] = context.tree.children;
  assert.equal(title.text, "Halo");
  assert.deepEqual([icon.asset, icon.children], ["svg", undefined]);
  assert.deepEqual([instance.component, instance.props, instance.texts, instance.children], ["Chip", { Label: "Baru" }, ["Baru"], undefined]);
  assert.deepEqual(context.components.map((c) => [c.name, c.description, c.usedCount, c.links]), [["Chip", "Filter", 1, [{ name: "Chip.tsx", url: "https://example.com/chip.tsx" }]]]);
  assert.deepEqual(context.assets, [{ id: icon.id, name: "Icon / bell", format: "svg" }]);
  assert.deepEqual(context.fonts, ["Inter Regular"]);

  const expanded = await run("get_code_context", { nodeId: page.id, expandInstances: true });
  assert.equal(expanded.tree.children[2].children[0].text, "Baru");
  assert.match((await run("get_code_context", { nodeId: page.id, maxNodes: 2 })).note, /Stopped after 2 layers/);
});

test("export_assets writes files with sensible names", async () => {
  const a = await build({ type: "svg", icon: "bell", color: "#0969DA" });
  const b = await build({ type: "svg", icon: "bell", color: "#0969DA" });
  const directory = join(dir, "icons");
  const { files } = await run("export_assets", { nodeIds: [a.id, b.id], directory, currentColor: true });
  assert.deepEqual(files.map((f) => f.path), [join(directory, "icon-bell.svg"), join(directory, "icon-bell-2.svg")]);
  const svg = readFileSync(files[0].path, "utf8");
  assert.match(svg, /currentColor/);
  assert.match(svg, /fill="none"/);
  assert.doesNotMatch(svg, /#0969DA/i);

  figma.currentPage.selection = [a];
  const png = await run("export_assets", { directory, format: "png", scales: [1, 2], names: ["Lonceng"] });
  assert.deepEqual(png.files.map((f) => [f.path.split("/").pop(), f.width]), [["lonceng.png", 24], ["lonceng@2x.png", 48]]);

  // Existing files are kept, and one failure does not stop the others.
  writeFileSync(join(directory, "icon-bell.svg"), "mine");
  const mixed = await run("export_assets", { nodeIds: [a.id, b.id, "99:99"], directory, currentColor: true });
  assert.deepEqual(mixed.files.map((f) => f.status), ["unchanged"]);
  assert.match(mixed.failed[0].reason, /already exists/);
  assert.match(mixed.failed[1].reason, /99:99/);
  assert.equal(readFileSync(join(directory, "icon-bell.svg"), "utf8"), "mine");
  figma.currentPage.selection = [];
  await fails("export_assets", { directory }, /Nothing is selected/);
});

test("preview_design tries widths, modes and longer text, and leaves no trace", async () => {
  await run("define_tokens", { collections: [{ name: "Theme", modes: ["Light", "Dark"], variables: { bg: { Light: "#FFFFFF", Dark: "#101010" }, ink: "#111111" } }] });
  const page = await screen("Page", [{ type: "frame", name: "Fixed", width: 340, height: 40 }, { ...text("Title", "Judul"), color: { variable: "ink" }, width: "fill" }], { fill: { variable: "bg" } });
  const depth = figma._test.undoDepth();
  const count = figma.currentPage.children.length;
  const result = await server.call("preview_design", { nodeId: page.id, widths: [320, 390], modes: ["dark"], longerText: 40 });
  assert.equal(result.isError, undefined, textOf(result));
  const [source, narrow, dark, long] = result.content.filter((c) => c.type === "text").map((c) => JSON.parse(c.text));
  assert.equal(result.content.filter((c) => c.type === "image").length, 3, "390 is the width it has already");
  assert.equal(source.source.id, page.id);
  assert.deepEqual([narrow.label, narrow.width], ["320 px wide", 320]);
  assert.ok(narrow.newProblems.some((p) => /Fixed/.test(p.path)), "340 px does not fit in 320");
  assert.ok(dark.newProblems.some((p) => p.rule === "contrast" || /contrast/.test(p.rule)), JSON.stringify(dark));
  assert.equal(long.label, "text 40% longer");
  assert.equal(figma.currentPage.children.length, count);
  assert.equal(figma._test.undoDepth(), depth);
  assert.equal(page.children[1].characters, "Judul");
  await fails("preview_design", { nodeId: page.id, modes: ["Sepia"] }, /mode "Sepia".*Light, Dark/);
  await fails("preview_design", { nodeId: page.id }, /Nothing to try out/);
});

test("prepare_handoff sets status and notes once, and survives refused links", async () => {
  const login = await screen("Login", [button]);
  const [cta] = login.children;
  const args = {
    nodeId: login.id,
    status: "ready",
    statusNote: "v2",
    notes: [{ nodeId: cta.id, text: "Disabled **until** valid", category: "Interaction" }],
    links: [{ url: "https://example.com/login.tsx", name: "Login.tsx" }],
  };
  await fails("prepare_handoff", { ...args, notes: [...args.notes, { nodeId: cta.id, text: "x", category: "Nope" }] }, /no annotation category "Nope"/);
  assert.deepEqual([login.devStatus, cta.annotations.length], [null, 0], "all or nothing");
  const depth = figma._test.undoDepth();
  await run("prepare_handoff", args);
  assert.equal(figma._test.undoDepth(), depth + 1, "one undo step");
  assert.deepEqual(login.devStatus, { type: "READY_FOR_DEV", description: "v2" });
  const again = await run("prepare_handoff", args);
  assert.equal(cta.annotations.length, 1);
  assert.ok(again.notes[0].alreadyThere && again.links[0].alreadyThere);
  await fails("prepare_handoff", { nodeId: cta.id, status: "ready" }, new RegExp(`inside another frame.*"Login" \\(${login.id}\\)`));

  await connect({ devResources: false });
  const other = await screen("Other");
  const refused = await run("prepare_handoff", { nodeId: other.id, status: "completed", links: args.links });
  assert.match(refused.links[0].failed, /Figma refused it/);
  assert.equal(other.devStatus.type, "COMPLETED", "the rest is kept");
});

test("link_prototype connects screens and keeps other links", async () => {
  const login = await screen("Login", [button]);
  const home = await screen("Home", [button]);
  const [cta] = login.children;
  const [back] = home.children;
  const result = await run("link_prototype", {
    links: [
      { from: cta.id, to: home.id, animation: "slide-in", direction: "right", duration: 250 },
      { from: cta.id, to: home.id, on: "hover", action: "overlay", animation: "dissolve" },
      { from: back.id, action: "back" },
    ],
    startAt: login.id,
    flowName: "Masuk",
  });
  assert.equal(result.links.length, 3);
  const [click, hover] = cta.reactions;
  assert.deepEqual([click.trigger.type, click.actions[0].destinationId, click.actions[0].transition.type, click.actions[0].transition.direction, click.actions[0].transition.duration], ["ON_CLICK", home.id, "SLIDE_IN", "RIGHT", 0.25]);
  assert.equal(hover.actions[0].navigation, "OVERLAY");
  assert.deepEqual(figma.currentPage.flowStartingPoints, [{ nodeId: login.id, name: "Masuk" }]);

  const changed = await run("link_prototype", { links: [{ from: cta.id, action: "none" }] });
  assert.equal(changed.links[0].replaced, 1);
  assert.deepEqual(cta.reactions.map((r) => r.trigger.type), ["ON_HOVER"]);

  await fails("link_prototype", { links: [{ from: cta.id, to: back.id }] }, new RegExp(`links\\[0\\]\\.to.*inside "Home".*${home.id}`));
  await fails("link_prototype", { links: [{ from: cta.id, to: login.id }] }, /already on that screen/);
  await fails("link_prototype", { links: [{ from: cta.id, to: home.id, action: "overlay", animation: "push" }] }, /overlays can use/);
  await fails("link_prototype", { links: [{ from: cta.id, to: home.id, on: "delay" }] }, /belongs to a whole screen/);
  await fails("link_prototype", { links: [{ from: back.id, action: "back", on: "hover" }] }, /Figma refused this link/);
});

test("get_changes reports the user's edits and not the agent's", async () => {
  const page = await screen("Page", [text("Title", "Satu"), text("Note", "Dua")]);
  const [title, note] = page.children;
  const { emitChanges } = figma._test;
  await sleep(450);
  assert.equal((await run("get_changes")).total, 0);

  figma._test.setup(() => (title.characters = "Baru"));
  emitChanges([{ type: "PROPERTY_CHANGE", node: title, properties: ["characters", "relativeTransform"] }]);
  emitChanges([{ type: "PROPERTY_CHANGE", node: note, properties: ["pluginData"] }]);
  const kept = await run("get_changes", { keep: true });
  assert.deepEqual(kept.changes.map(({ change, nodeId, path, properties, now }) => ({ change, nodeId, path, properties, now })), [
    { change: "changed", nodeId: title.id, path: "Page", properties: ["characters"], now: { text: "Baru" } },
  ]);
  figma._test.setup(() => note.remove());
  emitChanges([{ type: "DELETE", node: note }]);
  assert.deepEqual((await run("get_changes")).changes.map((c) => [c.change, c.name]), [["changed", "Title"], ["deleted", "Note"]]);
  assert.equal((await run("get_changes")).total, 0, "reported once");

  // Right after a command of the agent, local events are its own; a colleague's are not.
  await run("update_nodes", { updates: [{ nodeId: title.id, props: { text: "Agen" } }] });
  emitChanges([{ type: "PROPERTY_CHANGE", node: title, properties: ["characters"] }]);
  assert.equal((await run("get_changes")).total, 0);
  emitChanges([{ type: "PROPERTY_CHANGE", node: title, properties: ["characters"], origin: "REMOTE" }]);
  assert.equal((await run("get_changes")).changes[0].by, "someone else in this file");
});

test("show_in_figma selects and zooms, also on another page", async () => {
  const page = await screen("Page", [button]);
  const [cta] = page.children;
  await run("show_in_figma", { nodeIds: [cta.id.replace(":", "-")] });
  assert.deepEqual(figma.currentPage.selection.map((n) => n.id), [cta.id]);
  assert.deepEqual(figma._test.stats.shown, [cta.id]);

  const second = figma.createPage();
  const there = figma.createFrame();
  second.appendChild(there);
  await fails("show_in_figma", { nodeIds: [cta.id, there.id] }, /another page/);
  plugin.setHidden(true);
  await fails("show_in_figma", { nodeIds: [there.id] }, /cannot be switched now/);
  plugin.setHidden(false);
  assert.equal((await run("show_in_figma", { nodeIds: [there.id] })).page, "Page 2");
  assert.equal(figma.currentPage, second);
});

test("select_file chooses between open files and finds a restarted plugin again", async () => {
  const open = async (fileName) => connectPlugin({ port: PORT, figma: createMockFigma({ fileName }) });
  const active = async () => (await run("get_status")).fileName;
  let shop = await open("Toko Online");
  const bank = await open("Bank");
  assert.equal(await active(), "Bank", "the last one by default");
  const chosen = await run("select_file", { file: "toko" });
  assert.equal(chosen.selectedFile, "Toko Online");
  assert.deepEqual(chosen.connections.filter((c) => c.active).map((c) => c.fileName), ["Toko Online"]);
  assert.equal(await active(), "Toko Online");
  await fails("select_file", { file: "nope" }, /No open file matches "nope".*"Bank"/);

  await shop.close();
  await sleep(50);
  const status = await run("get_status");
  assert.equal(status.connected, false, "never another file without asking");
  assert.match(status.hint, /"Toko Online", chosen with select_file, is no longer connected/);
  shop = await open("Toko Online");
  assert.equal(await active(), "Toko Online");
  const { connections } = await run("select_file", {});
  const second = await open("Toko Online");
  await fails("select_file", { file: "Toko Online" }, /matches several open files.*Pass the number/);
  const number = connections.find((c) => c.fileName === "Toko Online").id;
  assert.equal((await run("select_file", { file: String(number) })).connections.find((c) => c.active).id, number);
  await run("select_file", {});
  await second.close();
  await bank.close();
  await shop.close();
});

test("CSV reading and writing agree", async () => {
  const { parseCsv, toCsv, csvRecords, kebab } = await import(ROOT + "dist/files.js");
  const rows = [["a", "b"], ['say "hi"', "x,y;z"], ["two\nlines", ""]];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.deepEqual(csvRecords("name\tprice\nKopi, susu\t5\n"), [{ name: "Kopi, susu", price: "5" }]);
  assert.throws(() => parseCsv('a,b\n"open,1'), /never closed/);
  assert.deepEqual(["Icon / Search (24)", "IconButton", "Café"].map(kebab), ["icon-search-24", "icon-button", "cafe"]);
});
