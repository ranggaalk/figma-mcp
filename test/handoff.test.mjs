// Working with code and with the user: get_code_context, export_assets,
// sync_copy, preview_design, prepare_handoff, link_prototype, get_changes,
// show_in_figma and select_file.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, loadFonts, makePng, ROOT, sleep, startServer, testPort, textOf } from "./helpers.mjs";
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

test("aborting export_assets leaves completed files alone and skips later writes", async () => {
  const second = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let renders = 0;
  await connect({ exportImpl: async () => {
    if (++renders === 2) { second.resolve(); await finish.promise; }
    return new TextEncoder().encode("<svg/>");
  } });
  const controller = new AbortController();
  const directory = join(dir, "aborted");
  const nodeIds = [1, 2, 3].map(() => figma.createRectangle().id);
  const editing = server.client.callTool({
    name: "export_assets", arguments: { directory, nodeIds, names: ["one", "two", "three"] },
  }, undefined, { signal: controller.signal });
  try {
    await second.promise;
    controller.abort();
    await assert.rejects(editing, /abort|cancel/i);
    await run("get_status");
  } finally {
    finish.resolve();
  }
  await sleep(100);
  assert.deepEqual(readdirSync(directory), ["one.svg"]);
  assert.equal(renders, 2);
});

for (const name of ["sync_copy", "export_tokens"]) {
  test("aborting " + name + " cancels its read and prevents a late file write", async () => {
    const frame = await screen("Example", [text("Title", "Hello")]);
    await run("define_tokens", { paintStyles: { Brand: "#123456" } });
    const path = join(dir, name + ".json");
    const args = name === "sync_copy" ? { action: "export", nodeId: frame.id, path } : { path, format: "json" };
    const controller = new AbortController();
    const held = Promise.withResolvers();
    const send = figma.ui.postMessage;
    const wire = [];
    const capture = (data) => wire.push(JSON.parse(data.toString()));
    plugin.ws.on("message", capture);
    figma.ui.postMessage = (message) => {
      figma.ui.postMessage = send;
      held.resolve(message);
    };
    try {
      const pending = server.client.callTool({ name, arguments: args }, undefined, { signal: controller.signal });
      const reply = await held.promise;
      assert.equal(reply.payload.ok, true);
      controller.abort();
      await assert.rejects(pending, /abort|cancel/i);
      await run("get_status");
      send(reply);
      await sleep(90);
      assert.equal(existsSync(path), false);
      assert.deepEqual(wire.filter((m) => m.type === "cancel").map((m) => m.id), [reply.payload.id]);
    } finally {
      figma.ui.postMessage = send;
      plugin.ws.off("message", capture);
    }
    assert.equal((await run(name, args)).status, "created");
  });

  test(name + " checks the signal again between its read and file output", async () => {
    const { registerSystemTools } = await import(ROOT + "dist/tools/system.js");
    const { registerEditingTools } = await import(ROOT + "dist/tools/editing.js");
    const controller = new AbortController();
    const handlers = {};
    const context = {
      server: { registerTool(name, _, fn) { handlers[name] = fn; } },
      guarded: (fn) => fn(),
      bridge: { request: async () => {
        controller.abort();
        return name === "sync_copy" ? { root: { name: "A" }, texts: [{ id: "1:2", text: "B" }] } :
          { fileName: "A", collections: [], textStyles: [], effectStyles: [], paintStyles: [{ name: "Brand", color: "#123456" }] };
      } },
    };
    registerSystemTools(context);
    registerEditingTools(context);
    const path = join(dir, name + "-keep.json");
    writeFileSync(path, "keep");
    await assert.rejects(handlers[name]({ action: "export", path, overwrite: true, format: "json", includeStyles: true }, controller), /abort/i);
    assert.equal(readFileSync(path, "utf8"), "keep");
  });
}

test("get_status reports a committed mutation cancelled during screenshot rendering", async () => {
  const rendering = Promise.withResolvers();
  const finish = Promise.withResolvers();
  await connect({ exportImpl: async () => { rendering.resolve(); await finish.promise; return new Uint8Array([1]); } });
  const controller = new AbortController();
  const request = server.client.callTool({
    name: "build_design", arguments: { spec: { type: "frame", name: "Once", width: 50, height: 60 }, screenshot: true },
  }, undefined, { signal: controller.signal });
  try {
    await rendering.promise;
    controller.abort();
    await assert.rejects(request, /abort|cancel/i);
    const { lastCancellation } = await run("get_status");
    assert.ok(lastCancellation, "a committed edit must remain visible after an interrupted screenshot");
    assert.equal(lastCancellation.command, "build_design");
    assert.equal(lastCancellation.outcome, "committed");
    assert.match(lastCancellation.hint, /avoid duplicates/);
  } finally {
    finish.resolve();
  }
  assert.deepEqual(figma.currentPage.children.map((n) => n.name), ["Once"]);
});

test("a multi-step export cannot switch to a second file with matching layer ids", async () => {
  const folder = join(dir, "switched");
  const layer = figma.createRectangle();
  figma.currentPage.selection = [layer];
  const other = createMockFigma({ fileName: "Other" });
  assert.equal(other.createRectangle().id, layer.id);
  // Hold the selection reply until another file takes over as the default.
  const send = figma.ui.postMessage;
  let release;
  const selection = new Promise((resolve) => {
    figma.ui.postMessage = (msg) => {
      figma.ui.postMessage = send;
      release = () => send(msg);
      resolve();
    };
  });
  const pending = server.call("export_assets", { directory: folder });
  await selection;
  const second = await connectPlugin({ port: PORT, figma: other });
  try {
    release();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match(textOf(result), /connection changed/);
    assert.equal(existsSync(folder), false);
  } finally {
    await second.close();
  }
});

test("preview_design does not call a shared fault new because one of the layers no longer has it", async () => {
  // Both cards are too low by the same amount: one finding, listed under the first.
  const card = (name, label) => ({ type: "frame", name, width: 200, height: 66, padding: 16, gap: 8, stroke: "#767676", children: [text("Label", label), { type: "rect", name: "Bar", width: 100, height: 20 }] });
  const page = await screen("Page", [card("One", "1"), card("Two", "2")]);
  const { issues } = await run("check_design", { nodeId: page.id });
  const shared = issues.find((issue) => issue.rule === "padding-eaten");
  assert.equal(shared?.alsoNodeIds?.length, 1, JSON.stringify(issues));
  const result = await server.call("preview_design", { nodeId: page.id, widths: [500] });
  const [, wide] = result.content.filter((c) => c.type === "text").map((c) => JSON.parse(c.text));
  assert.deepEqual(wide.newProblems, []);
  const one = page.findOne((n) => n.name === "One");
  const clone = page.clone.bind(page);
  page.clone = () => {
    const copy = clone();
    copy.findOne((n) => n.name === "One").resize(200, 80);
    return copy;
  };
  const again = await server.call("preview_design", { nodeId: page.id, widths: [500] });
  const [, repaired] = again.content.filter((c) => c.type === "text").map((c) => JSON.parse(c.text));
  assert.deepEqual([one.height, repaired.newProblems], [66, []]);
});

test("preview_design tries widths, modes and longer text, and removes its own copies", async () => {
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
  assert.equal(figma._test.undoDepth(), depth + 1, "the mock records one step for temporary copies");
  assert.equal(page.children[1].characters, "Judul");
  await fails("preview_design", { nodeId: page.id, modes: ["Sepia"] }, /mode "Sepia".*Light, Dark/);
  await fails("preview_design", { nodeId: page.id }, /Nothing to try out/);
});

test("blank optional targets cannot fall back to the selection", async () => {
  const selected = await screen("Selected", [button]);
  for (const nodeId of ["", " \t "]) {
    await fails("fix_design", { nodeId }, /nodeId/);
    await fails("prepare_handoff", { nodeId, status: "ready" }, /nodeId/);
    await fails("prepare_handoff", { links: [{ nodeId, url: "https://example.com" }] }, /nodeId/);
    await fails("preview_design", { nodeId, widths: [200] }, /nodeId/);
  }
  assert.equal(selected.devStatus, null);
  assert.equal(figma._test.stats.lastExport, undefined);
});

test("queued mutations keep their original implicit page and selection", async () => {
  const exportedOn = [];
  await connect({ exportImpl: async (copy) => { exportedOn.push(copy.parent.id); return new Uint8Array([1]); } });
  const page = figma.currentPage;
  const selected = await screen("Selected", [button]);
  const png = join(dir, "queued.png");
  const csv = join(dir, "queued.csv");
  writeFileSync(png, makePng(10, 20));
  // A deleted first text forces the selection fallback. The second row
  // must still translate the correct frame on the original page.
  writeFileSync(csv, "id,text\n#99:99,missing\n#" + selected.children[0].children[0].id + ",Login\n");
  const other = figma.createFrame();
  figma.createPage().appendChild(other);
  page.selection = [selected];
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = (id) => {
    if (id !== "gate") return lookup.call(figma, id);
    started.resolve();
    return gate.promise;
  };
  const slow = server.call("execute_code", { code: 'await figma.getNodeByIdAsync("gate");' });
  const pending = [];
  try {
    await started.promise;
    for (const [name, args] of [
      ["build_design", { spec: { type: "frame", name: "Pinned", width: 10, height: 10 } }],
      ["prepare_handoff", { status: "ready" }],
      ["fix_design", {}],
      ["preview_design", { widths: [200] }],
      ["place_image", { path: png }],
      ["sync_copy", { action: "apply", path: csv, copyName: "Translated" }],
      // show_in_figma overtakes the edits, but not a script sent before it. The script gets its own page switch.
      ["show_in_figma", { nodeIds: [other.id] }],
      ["execute_code", { code: "figma.createRectangle();" }],
    ]) {
      const sent = new Promise((resolve) => plugin.ws.once("message", resolve));
      const reply = server.call(name, args);
      await sent;
      if (name === "show_in_figma") assert.equal((await reply).isError, undefined, textOf(await reply));
      else pending.push(reply);
    }
    assert.equal(figma.currentPage.id, other.parent.id);
    await figma.setCurrentPageAsync(page);
    await figma.setCurrentPageAsync(other.parent);
  } finally {
    gate.resolve(null);
    await slow;
    figma.getNodeByIdAsync = lookup;
  }
  const [built, handoff, fixed, preview, placed, translated, script] = await Promise.all(pending);
  assert.equal((await node(jsonOf(built).root.id)).parent.id, page.id);
  assert.equal(jsonOf(handoff).status.nodeId, selected.id);
  assert.equal(jsonOf(fixed).root.id, selected.id);
  assert.equal(jsonOf(preview).source.id, selected.id);
  assert.deepEqual(exportedOn, [page.id], "the temporary copy was rendered on the pinned page");
  assert.equal((await node(jsonOf(placed).node.id)).parent.id, page.id);
  assert.equal(jsonOf(translated).changed, 1);
  const copy = await node(jsonOf(translated).copy.id);
  assert.equal(copy.parent.id, page.id);
  assert.equal(copy.children[0].children[0].characters, "Login");
  assert.match(textOf(script), /page changed while queued[\s\S]*did not start/);
  assert.deepEqual(figma.currentPage.children.map((n) => n.id), [other.id]);
  assert.equal(other.devStatus, null);
});

for (const click of [false, true]) {
  test("a build or a click cannot redirect selection writes, and neither stops a queued independent script, click = " + click, async () => {
    const page = figma.currentPage;
    const initial = figma.createRectangle();
    const user = figma.createEllipse();
    page.selection = [initial];
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync.bind(figma);
    figma.getNodeByIdAsync = async (id) => {
      if (id === page.id) { started.resolve(); await gate.promise; }
      return lookup(id);
    };
    const build = server.call("build_design", { spec: { type: "frame", name: "New", width: 20, height: 20 } });
    let write, independent;
    try {
      await started.promise;
      write = server.call("execute_code", { code: "figma.currentPage.selection[0].opacity = .5;" });
      const received = new Promise((resolve) => {
        const listener = (data) => {
          const m = JSON.parse(data.toString());
          if (m.command === "execute_code" && m.params.compiled.includes("return 123")) {
            plugin.ws.off("message", listener);
            resolve();
          }
        };
        plugin.ws.on("message", listener);
      });
      independent = server.call("execute_code", { code: "return 123;" });
      await received;
      if (click) page.selection = [user];
    } finally {
      gate.resolve();
      figma.getNodeByIdAsync = lookup;
    }
    const root = await node(jsonOf(await build).root.id);
    if (click) assert.match(textOf(await write), /selection changed while queued|concurrent build_design.*selection.*did not start/i);
    else assert.equal((await write).isError, undefined, textOf(await write));
    assert.deepEqual([initial.opacity, user.opacity, root.opacity], [click ? 1 : .5, 1, 1]);
    initial.opacity = 1;
    assert.equal(page.selection[0].id, click ? user.id : initial.id);
    assert.equal(jsonOf(await independent).result, 123);
    // A new request after both completed can target the current selection.
    await run("execute_code", { code: "figma.currentPage.selection[0].opacity = .5;" });
    assert.equal((click ? user : initial).opacity, .5);
    assert.equal(root.opacity, 1);
  });
}

test("parallel page loops, lookups and spread run independently of selection", async () => {
  const page = figma.currentPage;
  const layer = figma.createRectangle();
  layer.name = "original";
  page.selection = [layer];
  const list = "return figma.currentPage.children.map(n => n.name)";
  const loop = "const ns = figma.currentPage.findAll(() => true); const out=[]; for(let i=0;i<ns.length;i++) out.push(ns[i].name); return out;";
  const map = "const by={}; for (const n of figma.currentPage.children) by[n.name]=n.id; return by;";
  const spread = "const o = { x: 1 }; return { ...o, n: figma.currentPage.children.length };";
  const read = (code) => server.call("execute_code", { code });
  const results = await Promise.all([list, loop, map, spread].map(read));
  for (const result of results) assert.equal(result.isError, undefined, textOf(result));
  assert.deepEqual(results.map((result) => jsonOf(result).result),
    [["original"], ["original"], { original: layer.id }, { x: 1, n: 1 }]);
  const [, result] = await Promise.all([screen("new"), read(loop)]);
  assert.equal(result.isError, undefined, textOf(result));
  assert.ok(jsonOf(result).result.includes("original"));
  assert.equal(page.children.length, 2);
});

test("scripts with computed keys run in parallel with each other and with a build, on the original selection", async () => {
  const page = figma.currentPage;
  const layer = await screen("Original", [button, button]);
  const codes = [
    `const f = figma.currentPage.children[0]; const out = []; for (let i = 0; i < f.children.length; i++) out.push(f.children[i].name); return out;`,
    `const p = figma.currentPage; const [picked] = p[["sel", "ection"].join("")]; return picked.id;`,
    `const labels = {\n  Original: "yes",\n};\nreturn figma.currentPage.children.map((n) => labels[n.name]);`,
  ];
  for (let round = 0; round < 5; round++) {
    page.selection = [layer];
    const [built, ...results] = await Promise.all([
      server.call("build_design", { spec: { type: "frame", name: "New", width: 10, height: 10 } }),
      ...codes.map((code) => server.call("execute_code", { code })),
    ]);
    assert.equal(built.isError, undefined, textOf(built));
    for (const result of results) assert.equal(result.isError, undefined, textOf(result));
    assert.deepEqual(jsonOf(results[0]).result, ["Button", "Button"]);
    assert.equal(jsonOf(results[1]).result, layer.id, "never the layer the build made");
  }
});

for (const command of ["execute_code", "show_in_figma"]) {
  test(command + " cannot redirect parallel selection writes from small, large or dataPath scripts", async () => {
    const page = figma.currentPage;
    const original = figma.createRectangle();
    const other = figma.createFrame();
    const dataPath = join(dir, "large-selection.json");
    const data = JSON.stringify(["x".repeat(1_000_000)]);
    writeFileSync(dataPath, data);
    const code = "const picked = figma.currentPage.selection[0]; picked.opacity = .4; return picked.id;";
    for (const args of [{ code }, { code: "const pad = " + data + ";" + code }, { code, dataPath }]) {
      page.selection = [original];
      original.opacity = 1;
      const first = command === "show_in_figma" ? { nodeIds: [other.id] }
        : { code: "figma.currentPage.selection = [figma.currentPage.children[1]];" };
      const [moved, result] = await Promise.all([server.call(command, first), server.call("execute_code", args)]);
      // The call that arrived first always goes first, however long the other takes to compile.
      assert.equal(moved.isError, undefined, textOf(moved));
      assert.equal(page.selection[0].id, other.id);
      assert.equal(result.isError, true);
      assert.match(textOf(result), /selection[\s\S]*did not start/i);
      assert.deepEqual([original.opacity, other.opacity], [1, 1]);
      // The other way round, the script gets the selection its caller saw.
      page.selection = [original];
      const [script, later] = await Promise.all([server.call("execute_code", args), server.call(command, first)]);
      assert.equal(jsonOf(script).result, original.id);
      assert.equal(later.isError, undefined, textOf(later));
      assert.deepEqual([page.selection[0].id, other.opacity], [other.id, 1]);
    }
  });
}

test("show_in_figma sent with scripts stops only the later ones that read the selection", async () => {
  const page = figma.currentPage;
  const [original, other] = [figma.createRectangle(), figma.createFrame()];
  const reads = { code: "return figma.currentPage.selection[0].id;" };
  const explicit = { code: `const n = await figma.getNodeByIdAsync("${original.id}"); n.x += 1; return n.id;` };
  for (let round = 0; round < 5; round++) {
    page.selection = [original];
    original.x = 0;
    const before = [reads, explicit, reads, reads].map((args) => server.call("execute_code", args));
    const shown = server.call("show_in_figma", { nodeIds: [other.id] });
    const after = [explicit, reads, explicit, reads].map((args) => server.call("execute_code", args));
    for (const reply of await Promise.all(before)) assert.equal(jsonOf(reply).result, original.id);
    assert.equal((await shown).isError, undefined, textOf(await shown));
    const [a, b, c, d] = await Promise.all(after);
    for (const reply of [a, c]) assert.equal(jsonOf(reply).result, original.id);
    for (const reply of [b, d]) assert.match(textOf(reply), /selection[\s\S]*did not start/i);
    assert.equal(original.x, 3);
    assert.equal(page.selection[0].id, other.id);
  }
});

const nextCommand = () => new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));

for (const commit of [false, true]) {
  test("cancelled handoff preserves concurrent edits and reports Dev Mode effects, user commit = " + commit, async () => {
    const frame = await screen("Login");
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const add = frame.addDevResourceAsync.bind(frame);
    frame.addDevResourceAsync = async (...args) => {
      await add(...args);
      entered.resolve();
      await gate.promise;
    };
    const sent = nextCommand();
    const url = "https://example.com/login";
    const undos = figma._test.stats.undos;
    const pending = server.call("prepare_handoff", { nodeId: frame.id, status: "ready", links: [{ url }] });
    try {
      await entered.promise;
      assert.equal(frame.devStatus.type, "READY_FOR_DEV");
      const user = figma.createEllipse();
      frame.name = "Manual rename";
      if (commit) figma.commitUndo();
      const { id } = await sent;
      await figma.ui.onmessage({ type: "cancel", id });
      const reply = textOf(await pending);
      assert.match(reply, /links.*outside undo history/i);
      assert.ok(reply.includes("Command ID: " + id));
      assert.equal(figma._test.stats.undos, undos);
      assert.equal(user.removed, false);
      assert.equal(frame.name, "Manual rename");
      assert.equal(frame.devStatus.type, "READY_FOR_DEV");
      assert.equal((await frame.getDevResourcesAsync())[0].url, url);
      const { lastCancellation } = await run("get_status");
      assert.equal(lastCancellation.id, id);
      assert.equal(lastCancellation.outcome, "unconfirmed");
      assert.equal(lastCancellation.undo, "not attempted");
      assert.match(lastCancellation.hint, /Dev Mode links/);
    } finally {
      gate.resolve();
    }
  });

  for (const cancel of [false, true]) {
    test("preview preserves concurrent edits and removes only its clone, cancel = " + cancel + ", user commit = " + commit, async () => {
      const frame = await screen("Screen");
      const entered = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const lookup = figma.getNodeByIdAsync.bind(figma);
      // Pause at export's lookup of the clone, before the native render timer.
      figma.getNodeByIdAsync = async (id) => {
        const copy = await lookup(id);
        if (copy?.type === "FRAME" && copy.id !== frame.id) {
          entered.resolve(copy);
          await gate.promise;
        }
        return copy;
      };
      const sent = nextCommand();
      const undos = figma._test.stats.undos;
      const pending = server.call("preview_design", { nodeId: frame.id, widths: [200, 250] });
      try {
        const copy = await entered.promise;
        assert.notEqual(copy.id, frame.id);
        const user = figma.createEllipse();
        frame.name = "Manual rename";
        if (commit) figma.commitUndo();
        const { id } = await sent;
        if (cancel) await figma.ui.onmessage({ type: "cancel", id });
        else gate.resolve();
        const result = await pending;
        if (cancel) assert.match(textOf(result), /command cancelled/i);
        else {
          assert.equal(result.isError, undefined, textOf(result));
          await figma.ui.onmessage({ type: "cancel", id });
        }
        assert.equal(figma._test.stats.undos, undos);
        assert.equal(copy.removed, true);
        assert.equal(frame.name, "Manual rename");
        assert.deepEqual(figma.currentPage.children.map((n) => n.id), [frame.id, user.id]);
        const { lastCancellation } = await run("get_status");
        assert.equal(lastCancellation.id, id);
        assert.equal(lastCancellation.outcome, cancel ? "unconfirmed" : "preview complete");
        assert.equal(lastCancellation.undo, "not attempted");
        assert.match(lastCancellation.hint, /undo history/i);
        if (commit && !cancel) {
          // The mock keeps copy creation and removal in different steps.
          figma.triggerUndo();
          assert.equal(copy.removed, false, "manual undo can bring back the first preview copy");
          assert.equal(user.removed, false);
        }
      } finally {
        gate.resolve();
        figma.getNodeByIdAsync = lookup;
      }
    });
  }
}

test("failed preview cleanup does not rewind the user's history", async () => {
  const frame = await screen("Screen");
  const clone = frame.clone.bind(frame);
  const undos = figma._test.stats.undos;
  frame.clone = () => {
    const copy = clone();
    copy.remove = () => { throw new Error("remove refused"); };
    return copy;
  };
  await fails("preview_design", { nodeId: frame.id, widths: [200] }, /remove refused[\s\S]*preview copy may remain/i);
  assert.equal(figma.currentPage.children.length, 2);
  assert.equal(figma._test.stats.undos, undos);
});

test("a preview remove that returns without removing must fail and identify the copy", async () => {
  const frame = await screen("Screen");
  const clone = frame.clone.bind(frame);
  const undos = figma._test.stats.undos;
  let calls = 0;
  frame.clone = () => {
    const copy = clone();
    copy.remove = () => { calls++; };
    return copy;
  };
  const result = await server.call("preview_design", { nodeId: frame.id, widths: [200, 300] });
  assert.equal(result.isError, true);
  assert.equal(calls, 1);
  assert.equal(figma.currentPage.children.length, 2);
  assert.ok(textOf(result).includes(figma.currentPage.children[1].id));
  assert.match(textOf(result), /preview copy may remain/i);
  assert.equal(figma._test.stats.undos, undos);
});

for (const cancel of [false, true]) for (const move of [false, true]) {
  test("preview cleanup preserves " + (move ? "a moved copy" : "a manual addition inside a copy") + ", cancel = " + cancel, async () => {
    const frame = await screen("Screen", [button]);
    const lookup = figma.getNodeByIdAsync.bind(figma);
    const entered = Promise.withResolvers();
    const held = Promise.withResolvers();
    figma.getNodeByIdAsync = async (id) => {
      const target = await lookup(id);
      if (target?.type === "FRAME" && target !== frame && target.parent === figma.currentPage) {
        entered.resolve(target);
        await held.promise;
      }
      return target;
    };
    const sent = nextCommand();
    const pending = server.call("preview_design", { nodeId: frame.id, widths: [200] });
    try {
      const copy = await entered.promise;
      const manual = figma.createFrame();
      if (move) manual.appendChild(copy);
      else copy.children[0].appendChild(manual);
      if (cancel) await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
      else held.resolve();
      const result = await pending;
      assert.equal(result.isError, true);
      assert.ok(textOf(result).includes(copy.id));
      assert.match(textOf(result), move ? /was moved/i : /new layer/i);
      if (move) assert.equal(copy.parent, manual);
      assert.equal(manual.removed, false);
      assert.equal(copy.removed, false);
      assert.equal(figma._test.stats.undos, 0);
    } finally {
      held.resolve();
      figma.getNodeByIdAsync = lookup;
    }
  });
}

test("two matching handoff notes in one request add a single annotation", async () => {
  const frame = await screen("Screen");
  const note = { nodeId: frame.id, text: "Same note" };
  const result = await run("prepare_handoff", { nodeId: frame.id, notes: [note, { ...note }] });
  assert.equal(frame.annotations.length, 1);
  assert.equal(result.notes[1].alreadyThere, true);
});

test("a refused Dev Mode status closes the partial note step before the next manual edit", async () => {
  const frame = await screen("Screen");
  Object.defineProperty(frame, "devStatus", {
    get: () => null, set: () => { throw new Error("status refused"); },
  });
  const depth = figma._test.undoDepth();
  await fails("prepare_handoff", {
    nodeId: frame.id, status: "ready", notes: [{ nodeId: frame.id, text: "Already applied" }],
  }, /status refused[\s\S]*partial changes may remain.*notes and status/i);
  assert.equal(figma._test.undoDepth(), depth + 1);
  const manual = figma.createEllipse();
  figma.commitUndo();
  figma.triggerUndo();
  assert.equal(manual.removed, true);
  assert.equal(frame.annotations.length, 1);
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
  const invalid = { nodeId: "88:999", url: "https://example.com/gone" };
  await fails("prepare_handoff", { ...args, links: [...args.links, invalid] }, /links\[1\]\.nodeId/);
  assert.deepEqual(await login.getDevResourcesAsync(), [], "validate the last link before adding the first");
  assert.deepEqual([login.devStatus, cta.annotations.length], [null, 0]);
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

  // Refused before anything is written, also when the links themselves are fine.
  const { undos, commits } = figma._test.stats;
  const reactions = back.reactions.length;
  await fails("link_prototype", { links: [{ from: back.id, action: "none" }], startAt: cta.id }, new RegExp(`startAt.*not a screen.*${login.id}`));
  assert.equal(back.reactions.length, reactions);
  assert.deepEqual(figma.currentPage.flowStartingPoints, [{ nodeId: login.id, name: "Masuk" }]);
  assert.deepEqual([figma._test.stats.undos, figma._test.stats.commits], [undos, commits]);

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

test("get_changes does without layers Figma cannot look up", async () => {
  const [kept, ...lost] = Array.from({ length: 4 }, () => figma.createRectangle());
  await run("get_changes");
  const edit = (node) => ({ type: "PROPERTY_CHANGE", node, properties: ["x"], origin: "REMOTE" });
  figma._test.emitChanges([...lost, kept].map(edit));
  const getNode = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = async (id) => {
    if (id === kept.id) return getNode.call(figma, id);
    await sleep(300);
    throw new Error("Unable to establish connection to Figma after 10 seconds.");
  };
  try {
    const start = Date.now();
    assert.deepEqual((await run("get_changes")).changes.map((c) => c.nodeId), [kept.id]);
    assert.ok(Date.now() - start < 800, "it waits for all of them at once");
  } finally {
    figma.getNodeByIdAsync = getNode;
    for (const node of [kept, ...lost]) node.remove();
  }
});

test("get_changes preserves unreported layers and edits arriving during a read", async () => {
  const nodes = [figma.createRectangle(), figma.createRectangle(), figma.createRectangle()];
  const edit = (node, property) => ({ type: "PROPERTY_CHANGE", node, properties: [property], origin: "REMOTE" });
  figma._test.emitChanges(nodes.map((n) => edit(n, "x")));
  const peek = await run("get_changes", { limit: 1, keep: true });
  const first = await run("get_changes", { limit: 1 });
  assert.deepEqual(first, peek);
  assert.equal(first.omitted, 2);
  const getNode = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = (id) => {
    if (id === nodes[2].id) figma._test.emitChanges([edit(nodes[1], "y")]);
    return getNode.call(figma, id);
  };
  try {
    const rest = await run("get_changes");
    assert.deepEqual(rest.changes.map((c) => c.nodeId), nodes.slice(1).map((n) => n.id));
  } finally {
    figma.getNodeByIdAsync = getNode;
  }
  const later = await run("get_changes");
  assert.equal(later.total, 1);
  assert.equal(later.changes[0].nodeId, nodes[1].id);
  assert.ok(later.changes[0].properties.includes("y"));
  assert.equal((await run("get_changes")).total, 0);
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

test("select_file never switches documents by name when the chosen plugin disconnects", async () => {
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
  assert.equal((await run("get_status")).connected, false, "a new plugin with the same file name needs selection");
  const { connections } = await run("select_file", { file: "Toko Online" });
  const second = await open("Toko Online");
  await fails("select_file", { file: "Toko Online" }, /matches several open files.*Pass the number/);
  const number = connections.find((c) => c.fileName === "Toko Online").id;
  assert.equal((await run("select_file", { file: String(number) })).connections.find((c) => c.active).id, number);
  await shop.close();
  await sleep(50);
  assert.equal((await run("get_status")).connected, false);
  await fails("build_design", { spec: { type: "frame", width: 120, height: 120 } }, /select_file/);
  assert.equal(second.figma.currentPage.children.length, 0);
  await run("select_file", {});
  assert.equal(await active(), "Toko Online");
  await second.close();
  await bank.close();
});

test("CSV reading and writing agree", async () => {
  const { parseCsv, toCsv, csvRecords, kebab } = await import(ROOT + "dist/files.js");
  const rows = [["a", "b"], ['say "hi"', "x,y;z"], ["two\nlines", ""]];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.deepEqual(csvRecords("name\tprice\nKopi, susu\t5\n"), [{ name: "Kopi, susu", price: "5" }]);
  assert.throws(() => parseCsv('a,b\n"open,1'), /never closed/);
  assert.deepEqual(["Icon / Search (24)", "IconButton", "Café"].map(kebab), ["icon-search-24", "icon-button", "cafe"]);
});
