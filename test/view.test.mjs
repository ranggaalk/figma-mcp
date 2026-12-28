// Which selection and page a script gets when other edits overlap with it.
// These drive plugin/code.js directly, so every order of events is exact. The
// same rules through the real server and WebSocket are in handoff.test.mjs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { compileSnippet } from "../dist/compile.js";
import { PROTOCOL_VERSION } from "../dist/protocol.js";
import { scriptEffects } from "../dist/script-effects.js";
import { makePng, ROOT, sleep } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const plugin = readFileSync(ROOT + "plugin/code.js", "utf8");
let figma, page, first, second, count;

/** Sends one command the way the server does, and answers its request to start. */
function send(command, params, overlaps) {
  const id = "c" + ++count;
  const done = new Promise((resolve) => replies.set(id, resolve));
  figma.ui.onmessage({ type: "command", id, command, params, overlaps, budgetMs: 8000, protocolVersion: PROTOCOL_VERSION });
  return { id, done };
}
const replies = new Map();
const script = async (code, overlaps) => send("execute_code", { compiled: await compileSnippet(code), timeoutMs: 8000 }, overlaps);
const build = (extra) => send("build_design", { spec: { type: "frame", name: "Built", width: 20, height: 20 }, ...extra });
const selected = () => page.selection.map((node) => node.id);
const refused = (reply, pattern) => {
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.match(reply.error, pattern);
  assert.match(reply.error, /did not start/);
};
const ok = (reply) => { assert.equal(reply.ok, true, reply.error); return reply.result; };
/** Makes the next lookup of `id` wait for release(). */
function hold(id) {
  const lookup = figma.getNodeByIdAsync.bind(figma);
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  figma.getNodeByIdAsync = async (wanted) => {
    if (wanted === id) { entered.resolve(); await gate.promise; }
    return lookup(wanted);
  };
  return { entered: entered.promise, release: gate.resolve };
}

// Each reads the selection in a way that hides the word from a text search.
const READS = {
  "by name": "const [picked] = figma.currentPage.selection;",
  "by a computed key": 'const p = figma.currentPage; const [picked] = p[["sel", "ection"].join("")];',
  "from a parent, by a computed key": 'let p = figma.currentPage.children[0]; while (p.type !== "PAGE") p = p.parent; const k = "sel" + "ection"; const [picked] = p[k];',
  "through an alias of Reflect.get": 'const { get } = Reflect; const [picked] = get(figma.currentPage, "sel" + "ection");',
  "through a lookup of every property": 'const o = Object; const { [`sel${"ection"}`]: [picked] } = Object.fromEntries(["sel" + "ection"].map((k) => [k, figma.currentPage[k]]));',
};
const FADE = " picked.opacity = 0.5; return picked.id;";

beforeEach(() => {
  figma = createMockFigma();
  count = 0;
  new Function("figma", "__html__", plugin)(figma, "");
  figma.ui.postMessage = ({ payload }) => {
    if (payload.type === "ready") figma.ui.onmessage({ type: "start", id: payload.id, budgetMs: 8000 });
    else replies.get(payload.id)?.(payload);
  };
  figma.ui.onmessage({ type: "ws-open", startPermits: true });
  figma.ui.onmessage({ type: "visibility", hidden: false });
  page = figma.currentPage;
  first = figma.createRectangle();
  second = figma.createRectangle();
  page.selection = [first];
});

for (const [how, read] of Object.entries(READS)) {
  test("a script reading the selection " + how + " gets the one from before a build that finished meanwhile", async () => {
    const built = build();
    const { root } = ok(await built.done);
    assert.deepEqual(selected(), [root.id], "the build selects its result when no script waits");
    const result = ok(await (await script(read + FADE, [built.id])).done);
    assert.equal(result.result, first.id);
    assert.equal(first.opacity, 0.5);
    assert.equal((await figma.getNodeByIdAsync(root.id)).opacity, 1);
    assert.deepEqual(selected(), [first.id], "the build's own selection was taken back");
  });

  test("a script reading the selection " + how + " does not start after another script moved it", async () => {
    const move = await script(`figma.currentPage.selection = [await figma.getNodeByIdAsync("${second.id}")];`);
    ok(await move.done);
    const { commits } = figma._test.stats;
    refused(await (await script(read + FADE, [move.id])).done, /concurrent execute_code may have changed the selection/);
    assert.deepEqual([first.opacity, second.opacity], [1, 1]);
    assert.equal(figma._test.stats.commits, commits, "a refused script opens no undo step");
    // Sent after the first reply, the same script means the new selection.
    assert.equal(ok(await (await script(read + FADE)).done).result, second.id);
  });
}

test("overlapping edits that leave the selection alone never refuse a script", async () => {
  const edits = [
    await script("const ns = figma.currentPage.children; for (let i = 0; i < ns.length; i++) ns[i].x = i;"),
    send("update_nodes", { updates: [{ nodeId: second.id, props: { name: "renamed" } }] }),
    send("edit_layers", { operations: [{ action: "delete", nodeId: second.id }] }),
    // Moved and put back: the script still finds what its caller saw.
    await script("const p = figma.currentPage; const was = p.selection; p.selection = []; p.selection = was;"),
  ];
  for (const { done } of edits) ok(await done);
  assert.equal(ok(await (await script(READS["by a computed key"] + FADE, edits.map((e) => e.id))).done).result, first.id);
});

test("several builds are taken back together, and a waiting script keeps later builds from selecting", async () => {
  const a = build(), b = build();
  ok(await a.done);
  ok(await b.done);
  const gate = hold(second.id);
  const c = await script(`const [picked] = figma.currentPage.selection; await figma.getNodeByIdAsync("${second.id}"); return picked.id;`, [a.id, b.id]);
  await gate.entered;
  const d = build();
  const e = await script(READS["by name"] + FADE, [a.id, b.id, c.id, d.id]);
  gate.release();
  assert.equal(ok(await c.done).result, first.id);
  ok(await d.done);
  assert.equal(ok(await e.done).result, first.id);
  assert.deepEqual(selected(), [first.id]);
});

test("a build selects nothing while any script waits, in case the text check missed one", async () => {
  const gate = hold(page.id);
  const built = build();
  await gate.entered;
  const waiting = await script("return 1;", [built.id]);
  gate.release();
  ok(await built.done);
  assert.deepEqual(selected(), [first.id]);
  ok(await waiting.done);
});

test("a script sent after a build finished means the build's selection, also when an earlier script takes it back", async () => {
  const built = build();
  const { root } = ok(await built.done);
  const early = await script(READS["by name"] + "return picked.id;", [built.id]);
  const late = await script(READS["by name"] + FADE, [early.id]);
  assert.equal(ok(await early.done).result, first.id);
  refused(await late.done, /changed the selection/);
  assert.equal((await figma.getNodeByIdAsync(root.id)).opacity, 1);
  assert.equal(first.opacity, 1);
});

for (const [what, interfere] of [
  ["the user selected something else", () => { page.selection = [second]; }],
  ["the user clicked away and back", (root) => {
    for (const next of [second, root]) {
      page.selection = [next];
      for (const listener of figma._test.listeners.selectionchange ?? []) listener();
    }
  }],
  ["the selected layer is gone", () => first.remove()],
]) {
  test("a build's selection is not taken back when " + what, async () => {
    const built = build();
    const root = await figma.getNodeByIdAsync(ok(await built.done).root.id);
    interfere(root);
    const before = selected();
    refused(await (await script(READS["by name"] + FADE, [built.id])).done, /concurrent build_design may have changed the selection/);
    assert.deepEqual(selected(), before);
    assert.deepEqual([second.opacity, root.opacity], [1, 1]);
    // A script that cannot read the selection still runs.
    assert.equal(ok(await (await script("return figma.currentPage.children.length;", [built.id])).done).result, page.children.length);
  });
}

test("no script starts on another page than the one its caller could know", async () => {
  const other = figma.createPage();
  const move = await script(`await figma.setCurrentPageAsync(await figma.getNodeByIdAsync("${other.id}"));`);
  ok(await move.done);
  refused(await (await script("figma.createRectangle();", [move.id])).done, /concurrent execute_code may have changed the page/);
  assert.equal(other.children.length, 0);
  ok(await (await script("figma.createRectangle();")).done);
  assert.equal(other.children.length, 1);
});

test("a deleted selected layer and an unknown edit both refuse a script that reads the selection", async () => {
  page.selection = [first, second];
  const gone = send("edit_layers", { operations: [{ action: "delete", nodeId: first.id }] });
  ok(await gone.done);
  refused(await (await script(READS["by name"] + FADE, [gone.id])).done, /concurrent edit_layers may have changed the selection/);
  refused(await (await script(READS["by name"] + FADE, ["never seen"])).done, /concurrent edit may have changed/);
  assert.equal(second.opacity, 1);
});

test("edits that failed before starting do not count as overlapping", async () => {
  page.selection = [];
  const failed = send("fix_design", {});
  assert.match((await failed.done).error, /Nothing is selected/);
  page.selection = [second];
  assert.equal(ok(await (await script(READS["by name"] + FADE, [failed.id])).done).result, second.id);
});

for (const [what, read, waits] of [
  ["reads the selection by a computed key", "const k = 'sel' + 'ection'; const now = () => figma.currentPage[k][0].id;", true],
  ["adds a layer to the current page", "const now = () => { const r = figma.createRectangle(); const id = r.parent.id; r.remove(); return id; };", true],
  ["uses neither", "const now = () => 1;", false],
]) {
  test("show_in_figma does not move the view under a running script that " + what, async () => {
    const other = figma.createPage();
    const target = figma.createEllipse();
    other.appendChild(target);
    const gate = hold(second.id);
    const running = await script(`${read} const a = now(); await figma.getNodeByIdAsync("${second.id}"); return [a, now()];`);
    await gate.entered;
    const shown = send("show_in_figma", { nodeIds: [target.id] });
    await sleep(60);
    assert.equal(figma.currentPage.id, waits ? page.id : other.id);
    gate.release();
    const [before, after] = ok(await running.done).result;
    assert.equal(after, before);
    ok(await shown.done);
    assert.equal(figma.currentPage.id, other.id);
    assert.equal(target.parent, other);
  });
}

test("a script waits for show_in_figma to finish before comparing the selection", async () => {
  const gate = hold(second.id);
  const shown = send("show_in_figma", { nodeIds: [second.id] });
  await gate.entered;
  const late = await script(READS["by name"] + FADE, [shown.id]);
  await sleep(60);
  gate.release();
  ok(await shown.done);
  assert.equal((await late.done).ok, false);
  assert.deepEqual([first.opacity, second.opacity], [1, 1]);
});

test("a waiting show_in_figma can be cancelled and then never moves the selection", async () => {
  const gate = hold(second.id);
  const running = await script(`const [a] = figma.currentPage.selection; await figma.getNodeByIdAsync("${second.id}"); return a.id;`);
  await gate.entered;
  const shown = send("show_in_figma", { nodeIds: [second.id] });
  await sleep(30);
  figma.ui.onmessage({ type: "cancel", id: shown.id });
  refused(await shown.done, /Cancelled in the queue/);
  gate.release();
  ok(await running.done);
  assert.deepEqual(selected(), [first.id]);
});

test("show_in_figma lets waiting scripts go first if they use the view and were sent before it, and overtakes the rest", async () => {
  const gate = hold(second.id);
  const edit = send("update_nodes", { updates: [{ nodeId: second.id, props: { name: "renamed" } }] });
  await gate.entered;
  const neither = await script("return 1;");
  const early = send("show_in_figma", { nodeIds: [first.id] });
  ok(await early.done);
  const reader = await script(READS["by name"] + " return picked.id;", [edit.id, neither.id, early.id]);
  const late = send("show_in_figma", { nodeIds: [first.id, page.children[0].id] });
  await sleep(40);
  assert.deepEqual(selected(), [first.id]);
  gate.release();
  for (const { done } of [edit, neither, late]) ok(await done);
  assert.equal(ok(await reader.done).result, first.id);
});

/** Figma finishes a page switch only when release() is called, however long ago its call ended. */
function holdPageSwitch(failure) {
  const native = figma.setCurrentPageAsync.bind(figma);
  const gates = [];
  figma.setCurrentPageAsync = async (target) => {
    const gate = Promise.withResolvers();
    gates.push(gate);
    await gate.promise;
    if (failure) throw new Error(failure);
    return native(target);
  };
  return { gates, release: () => gates.splice(0).forEach((gate) => gate.resolve()) };
}

for (const failure of [undefined, "the page is gone"]) {
  test("a page switch that outlives its cancelled call holds up what uses the page, and ends with: " + (failure ?? "a new page"), async () => {
    const other = figma.createPage();
    const target = figma.createEllipse();
    other.appendChild(target);
    const { gates, release } = holdPageSwitch(failure);
    const shown = send("show_in_figma", { nodeIds: [target.id] });
    while (!gates.length) await sleep(5);
    figma.ui.onmessage({ type: "cancel", id: shown.id });
    assert.match((await shown.done).error, /cancelled/i);

    // Neither of these depends on the view.
    assert.equal(ok(await (await script("return 5;")).done).result, 5);
    ok(await send("update_nodes", { updates: [{ nodeId: first.id, props: { name: "renamed" } }] }).done);
    const again = send("show_in_figma", { nodeIds: [second.id] });
    const creates = await script("figma.createEllipse(); return figma.currentPage.id;");
    await sleep(60);
    assert.equal(page.children.length, 2, "the script waits for the switch");
    assert.deepEqual(selected(), [first.id], "so does the next show_in_figma");
    release();
    while (!failure && !gates.length) await sleep(5);
    release();
    const reply = await creates.done;
    if (failure) assert.equal(ok(reply).result, page.id);
    else refused(reply, /page changed while queued/);
    assert.equal(other.children.length, 1, "nothing lands on the page the switch went to");
    ok(await again.done);
    assert.deepEqual([figma.currentPage.id, ...selected()], [page.id, second.id]);
  });
}

test("a script that runs out of time behind an unfinished page switch says so and never starts", async () => {
  const other = figma.createPage();
  const { gates, release } = holdPageSwitch();
  const shown = send("show_in_figma", { nodeIds: [other.id] });
  while (!gates.length) await sleep(5);
  figma.ui.onmessage({ type: "cancel", id: shown.id });
  await shown.done;
  const late = send("execute_code", { compiled: await compileSnippet("figma.createEllipse();"), timeoutMs: 80 });
  refused(await late.done, /expired in the queue[\s\S]*No changes were made\. Figma is still switching the page/);
  release();
  await sleep(20);
  assert.equal(page.children.length + other.children.length, 2);
  ok(await (await script("figma.createEllipse();")).done);
  assert.equal(other.children.length, 1);
});

// One line per branch of the text check. Each only names what that branch looks for.
for (const [branch, code] of Object.entries({
  "the word itself": "return figma.currentPage.selection;",
  "a longer name with the word": "return figma.getSelectionColors();",
  "the word as a literal key": 'return figma["getSelectionColors"]();',
  "an escaped literal key": 'return figma.currentPage["\\x73election"];',
  "a computed key": "return data[key];",
  "a computed key in a destructuring pattern": "const { [key]: s } = data;",
  "code inside a template": "return `${data[key]}`;",
  "code after a quote in a RegExp": 'const q = /"/; const s = data[key]; const r = /"/;',
  "code between two quotes in RegExps on one line": 'return data.replace(/"/, data[key]).replace(/"/, "");',
  "an object spread": "return { ...data };",
  "an object rest": "const { a, ...rest } = data;",
  "eval": 'eval("1");',
  "the Function constructor": 'new Function("return 1");',
  "a constructor property": "return data.constructor;",
  "Reflect": "return Reflect.ownKeys(data);",
  "stringify": "return JSON.stringify(data);",
  "a getter lookup": "return data.__lookupGetter__(key);",
  "an alias of Object": "const o = Object;",
  "Object.entries": "return Object.entries(data);",
  "for in": "for (const k in data) console.log(k);",
  "a folded literal key": 'const R = globalThis["Ref" + "lect"]; return R.get(data, "x");',
  "stringify as a literal key": 'const J = JSON; return J["stringify"](data);',
  "structuredClone": "return structuredClone(data);",
  "a literal key in a pattern": 'const { "selection": s } = data; return s;',
  "a counter that becomes a text": 'let i = 0; i = ["a"].join(""); return data[i];',
  "a counter with a text added": 'let i = 0; i += "x"; return data[i];',
  "a loop over texts": 'for (const i of ["a"]) console.log(data[i]);',
  "the first callback argument": '["a"].forEach((i) => data[i]);',
  "the third callback argument": '["a"].forEach((x, y, i) => data[i]);',
  "the key of a Map": 'new Map([["a", 1]]).forEach((v, k) => data[k]);',
  "the key of a Set": 'new Set(["a"]).forEach((v, k) => data[k]);',
  "a counter reused in a loop over texts": 'let i = 0; for (i of ["a"]) console.log(data[i]);',
  "a list holding something else": "const list = [data]; return list[0][key];",
  "an object replaced later": "let o = {}; o = data; return o[key];",
  "the first of two callback arguments": '["a"].forEach((x, i) => data[x]);',
  // Each of these also gets an object of its own, or a number, at some point.
  "a parameter with a default": "const f = (o = {}) => o[key]; return f(data);",
  "a function parameter that is replaced": "function f(o) { const v = o[key]; o = {}; return v; } return f(data);",
  "a pattern with a default": "const { o = {}, b } = data; return o[key];",
  "a list pattern with a default": "const [o = {}] = [data]; return o[key];",
  "a loop variable that is replaced": 'for (let i of ["a"]) { console.log(data[i]); i = 0; }',
  "a caught error that is replaced": "try { data(); } catch (o) { console.log(o[key]); o = {}; }",
  "nested templates": "return `a${`b${data[key]}`}`;",
})) {
  test("text check: " + branch + " may read the selection", async () => {
    assert.equal(scriptEffects(await compileSnippet(code)).selection, true);
  });
}

test("text check: explicit scripts are independent of the selection", async () => {
  for (const code of [
    'const f = await figma.getNodeByIdAsync("1:2"); f.name = "Make a selection"; f.x = 4;',
    'const [a] = figma.currentPage.children; a.x = [1, 2, 3][0]; if ("fills" in a) a.fills = [];',
    'for (const n of figma.currentPage.children) n.name = n.name.replace(/^Frame (\\d+)$/, "Card $1");',
    "return Object.keys({ a: 1 }).length;",
    "const n = await figma.getNodeByIdAsync('1:2'); const kids = n.children; for (let i = 0; i < kids.length; i++) kids[i].name = `Select ${i + 1}`;",
    "const n = await figma.getNodeByIdAsync('1:2'); n.children.forEach((c, i) => { c.x = n.children[i].width / 2; });",
    "const colors = { a: '#fff' }; const k = 'a'; return colors[k];",
    "const by = {}; for (const n of figma.currentPage.children) (by[n.type] = by[n.type] || []).push(n.id); return by;",
    "await h.build({ type: 'frame', name: 'Select a plan', children: [{ type: 'text', text: 'Your selection' }] });",
    "const c = ['#fff', '#000']; figma.currentPage.children.map((x, i) => { x.name = c[i % c.length]; });",
  ]) assert.equal(scriptEffects(await compileSnippet(code)).selection, false, code);
  assert.equal(scriptEffects(await compileSnippet("return data.length;", '[{"selection":"x[y]"}]')).selection, false);
});

test("text check: what uses the page or the view, and what does not", async () => {
  const uses = async (code) => scriptEffects(await compileSnippet(code)).page;
  for (const code of [
    "return figma.currentPage.name;", "await figma.setCurrentPageAsync(page);", "figma.viewport.zoom = 1;", "figma.createFrame();", 'figma["createFrame"]();',
    "await h.build({ type: 'frame' });", "layer.clone();", 'layer["clone"]();', "const { clone } = layer; clone.call(layer);", "component.createInstance();", "figma.flatten(layers);",
  ]) assert.equal(await uses(code), true, code);
  for (const code of ["layer.x = 3; layer.name = 'createFrame';", "return 1;", "figma.group(layers, parent);"]) assert.equal(await uses(code), false, code);
});

// A command without a target can arrive after edits that were sent before it.
const IMPLICIT = {
  prepare_handoff: [{ status: "ready" }, (result) => result.status.nodeId],
  fix_design: [{}, (result) => result.root.id],
  preview_design: [{ widths: [50], combine: false, maxSize: 200 }, (result) => result.source.id],
  apply_copy: [{ entries: [{ id: "9:99", text: "x" }], copyName: "Copy", force: false }, () => page.children.at(-1).name === "Copy" && page.children.at(-1).width === 33 ? first.id : "another layer"],
};
for (const [command, [params, targetOf]] of Object.entries(IMPLICIT)) {
  test(command + " without a target means the selection from before a build that finished meanwhile", async () => {
    first = figma.createFrame();
    first.resize(33, 33);
    page.selection = [first];
    const builds = [build(), build()];
    for (const { done } of builds) ok(await done);
    assert.notDeepEqual(selected(), [first.id], "the build selected its result");
    const view = selected();
    assert.equal(targetOf(ok(await send(command, params, builds.map((b) => b.id)).done)), first.id);
    assert.deepEqual(selected(), view, "the user's view stays as it is");
  });

  test(command + " without a target is refused when something else moved the selection, and runs with one", async () => {
    first = figma.createFrame();
    second = figma.createFrame();
    for (const interfere of [
      async () => { const moved = await script(`figma.currentPage.selection = [await figma.getNodeByIdAsync("${second.id}")];`); ok(await moved.done); return moved.id; },
      async () => { const shown = send("show_in_figma", { nodeIds: [second.id] }); ok(await shown.done); return shown.id; },
      async () => { const built = build(); ok(await built.done); page.selection = [second]; return built.id; },
      async () => "an edit too old to remember",
    ]) {
      page.selection = [first];
      const before = await interfere();
      const { commits, undos } = figma._test.stats;
      refused(await send(command, params, [before]).done, /A concurrent .* may have changed the .*selection.*explicit node IDs/);
      assert.deepEqual([figma._test.stats.commits, figma._test.stats.undos], [commits, undos]);
      if (command !== "apply_copy") assert.equal(targetOf(ok(await send(command, { ...params, nodeId: first.id }, [before]).done)), first.id);
      else ok(await send(command, { ...params, rootId: first.id }, [before]).done);
    }
  });
}

test("a command without a target follows what the user selected before any edit it overlaps with", async () => {
  first = figma.createFrame();
  page.selection = [first];
  const built = build();
  ok(await built.done);
  assert.notEqual(ok(await send("prepare_handoff", { status: "ready" }).done).status.nodeId, first.id, "a call sent after the reply means the build");
  page.selection = [first];
  const edit = send("update_nodes", { updates: [{ nodeId: second.id, props: { opacity: 0.5 } }] });
  ok(await edit.done);
  assert.equal(ok(await send("prepare_handoff", { status: "ready" }, [edit.id]).done).status.nodeId, first.id);
});

test("edits without a parent are refused on another page than their caller could know", async () => {
  const other = figma.createPage();
  const shown = send("show_in_figma", { nodeIds: [other.id] });
  ok(await shown.done);
  const image = { base64: makePng(4, 4).toString("base64"), name: "Dot", scaleMode: "FILL" };
  const usages = { kind: "variable", from: "a", to: "b", allPages: false, inTokens: false, dryRun: false };
  const spec = { type: "frame", name: "Built", width: 20, height: 20 };
  for (const [command, params] of [["build_design", { spec }], ["place_image", image], ["replace_usages", usages]]) {
    refused(await send(command, params, [shown.id]).done, /A concurrent show_in_figma may have changed the page/);
  }
  assert.equal(other.children.length, 0);
  ok(await send("build_design", { spec, parentId: page.id }, [shown.id]).done);
  ok(await send("place_image", { ...image, nodeId: first.id }, [shown.id]).done);
  assert.deepEqual([page.children.length, other.children.length], [3, 0]);
  ok(await send("build_design", { spec }).done);
  assert.equal(other.children.length, 1);
});

test("a clone lands on the page its script started on, even with show_in_figma behind it", async () => {
  const other = figma.createPage();
  const gate = hold(first.id);
  const copy = await script(`const n = await figma.getNodeByIdAsync("${second.id}"); await figma.getNodeByIdAsync("${first.id}"); return n.clone().parent.id;`);
  await gate.entered;
  const shown = send("show_in_figma", { nodeIds: [other.id] });
  await sleep(40);
  gate.release();
  assert.equal(ok(await copy.done).result, page.id);
  ok(await shown.done);
  assert.deepEqual([page.children.length, other.children.length, figma.currentPage.id], [3, 0, other.id]);
});

const LOOKUP = 'const n = await figma.getNodeByIdAsync("1:2"); ';
test("text check: scripts that may change the document", async () => {
  for (const code of [
    "n[c.type] = 1;", "n[c.id] = 1;", "n[c.type] -= 1;", "n[c.type]++;", "for (n[c.type] of [1, 2]) ;", "const [c] = data; n[c.type] = c.value;",
    "let k = 0; for (k of data) n[k] = 1;", "new Set(data).forEach((v, k) => { n[k] = 1; });", "let o = {}; for (o of n.children) o[k] = 1;",
    "n.x = 1;", "n.x += 1;", "n.x++;", "++n.x;", "n.x <<= 1;", "n.x ||= 1;", "n.x ??= 1;", "delete n.x;", "n[k] = 1;", "n[k]();", "`${n.x = 1}`;",
    "[n.x] = [1];", "[[n.x]] = [[1]];", "({ a: n.x } = { a: 1 });", "for (n.x of [1, 2]) ;", "n.fills[0] = 1; n.locked = !0;", "Object.assign(n, { x: 1 });",
    "n.remove();", 'n["remove"]();', "const { remove } = n; remove.call(n);", "[1].forEach(n.remove);", "const f = n.move; f(1);", "const f = (x) => x; { const f = n.move; f(1); }",
    'n.setPluginData("a", "b");', "n.resize(1, 2);", "n.appendChild(c);", "figma.createFrame();", "const x = figma; x.createFrame();", "figma.currentPage.selection = [];",
    "await figma.setCurrentPageAsync(p);", 'figma.on("run", f);', 'figma.notify("hi");', "const { notify: t } = figma; t('a');", "await h.build({});", 'await h.setText("1:2", "x");',
    "await Promise.all(specs.map(h.build));", "const { build } = h; await build({});", "const out = {}; out[n.id] = n; out[n.id].x = 1;", "const o = { n }; o.n.x = 1;",
    "const l = [n]; l[0].x = 1;", "const l = [n]; const k = 'x'; l[0][k] = 1;", "function go() { n.x = 1; } go();", "const go = (f) => f(); go(g);",
    'eval("1");', "fns[0](n);", "(0, f)(n);", "tag`x`;", "class A { static { figma.x = 1; } }", "import('x');", "figma.somethingNew(n);",
  ]) assert.equal(scriptEffects(await compileSnippet(LOOKUP + code)).writes, true, code);
});

test("text check: scripts that only read", async () => {
  for (const code of [
    'if (!n) throw new Error("missing"); return n.name;', "return n.children.map((c) => ({ id: c.id, w: c.width }));", "const m = await n.getMainComponentAsync(); return `${m.name} ${n.devStatus?.type ?? 'none'}`;",
    "const out = []; for (const t of figma.currentPage.findAll((x) => x.type === 'TEXT')) out.push(t.characters); return out;",
    "const c = {}; for (const x of figma.currentPage.children) c[x.type] = (c[x.type] || 0) + 1; return c;",
    "const ns = n.children; let w = 0; for (let i = 0; i < ns.length; i++) { w += ns[i].width; } return w / ns.length;",
    "const walk = (x) => ({ id: x.id, kids: 'children' in x ? x.children.map(walk) : [] }); return walk(n);", "function width(x) { return x.width; } return n.children.map(width);",
    "figma.skipInvisibleInstanceChildren = true; return figma.currentPage.findAllWithCriteria({ types: ['TEXT'] }).length;",
    "const s = new Set(); for (const x of n.children) s.add(x.name); return Array.from(s);", 'console.log("remove() and x.y = 1"); return 1;', "return h.color('#fff');",
    "if (n.x <= 3 && n.y >= 2 && n.name !== 'a') console.log(n.id);",
  ]) assert.equal(scriptEffects(await compileSnippet(LOOKUP + code)).writes, false, code);
});

test("text check: hostile nesting takes no more than a moment", () => {
  const deep = 40000;
  for (const code of [
    "x" + "[".repeat(deep) + "0" + "]".repeat(deep) + ";", "[".repeat(deep) + "a.devStatus" + "]".repeat(deep) + ";", "a[" + "{".repeat(deep) + "}".repeat(deep) + "];",
    "devStatus;" + "a[".repeat(deep) + "0" + "]".repeat(deep) + ";", "devStatus;" + "a[0".repeat(deep) + "] }".repeat(deep) + ";", "a = ".repeat(deep) + "0;", "(".repeat(deep) + ")".repeat(deep) + ";", "x.devStatus, ".repeat(deep) + "0;", "const { a } = b; ".repeat(deep / 2), "`${".repeat(deep) + "0" + "}`".repeat(deep),
  ]) {
    const start = performance.now();
    scriptEffects(code);
    const took = performance.now() - start;
    assert.ok(took < 1500, `${Math.round(took)} ms for ${code.slice(0, 20)}`);
  }
});
