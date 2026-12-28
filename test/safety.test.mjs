// Undo steps, automatic rollback, checkpoints and one-at-a-time mutations.
// The mock's undo follows what was observed in real Figma: triggerUndo()
// reverts the uncommitted changes AND the last committed step.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, ROOT, sleep, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";
import { PROTOCOL_VERSION } from "../dist/protocol.js";

const PORT = testPort(3903);
let server;
let plugin;
let figma;

const names = () => figma.currentPage.children.map((n) => n.name);

before(async () => {
  server = await startServer({ port: PORT });
  figma = createMockFigma();
  plugin = await connectPlugin({ port: PORT, figma });
});
after(async () => {
  await plugin.close();
  await server.close();
});
beforeEach(() => {
  for (const node of figma.currentPage.children) figma._test.setup(() => node.remove());
  figma._test.resetUndo();
});

test("a failing call removes the nodes it created and keeps the previous step", async () => {
  await server.call("execute_code", { code: 'figma.createRectangle().name = "keep";' });
  const failed = await server.call("execute_code", {
    code: 'const r = figma.createRectangle(); r.name = "temp"; throw new Error("boom");',
  });
  assert.equal(failed.isError, true);
  assert.match(textOf(failed), /boom/);
  assert.match(textOf(failed), /undo marker disappeared.*concurrent edits may also have been undone/i);
  assert.deepEqual(names(), ["keep"]);
});

test("a failing call without changes does not undo the previous step", async () => {
  // This is the case where a bare triggerUndo() would remove "keep".
  await server.call("execute_code", { code: 'figma.createRectangle().name = "keep";' });
  const failed = await server.call("execute_code", { code: 'throw new Error("nothing changed");' });
  assert.equal(failed.isError, true);
  assert.deepEqual(names(), ["keep"]);
});

test("property changes are reverted, and the user's own edits survive", async () => {
  const id = jsonOf(await server.call("execute_code", { code: 'const r = figma.createRectangle(); r.name = "box"; return r.id;' })).result;
  const box = await figma.getNodeByIdAsync(id);

  // The user edits the node by hand; Figma commits that as its own step.
  box.opacity = 0.5;
  figma.commitUndo();

  const failed = await server.call("execute_code", {
    code: `const n = await figma.getNodeByIdAsync("${id}"); n.x = 999; n.name = "renamed"; n.fills = []; throw new Error("late failure");`,
  });
  assert.equal(failed.isError, true);
  assert.equal(box.x, 0);
  assert.equal(box.name, "box");
  assert.equal(box.fills.length, 1);
  assert.equal(box.opacity, 0.5, "the user's edit is kept");
});

test("a failed Dev Mode script does not walk back through multiple undo steps", async () => {
  const undos = figma._test.stats.undos;
  const id = jsonOf(await server.call("execute_code", { code: 'const f = figma.createFrame(); f.name = "Screen"; return f.id;' })).result;
  const screen = await figma.getNodeByIdAsync(id);
  screen.opacity = 0.5;
  figma.commitUndo();

  const failed = await server.call("execute_code", {
    code: `const n = await figma.getNodeByIdAsync("${id}"); n.name = "a"; n.devStatus = { type: "READY_FOR_DEV" }; n.x = 9; n.devStatus = { type: "COMPLETED" }; n.y = 9; throw new Error("late");`,
  });
  assert.match(textOf(failed), /skipped automatic undo.*partial changes may remain/i);
  assert.equal(figma._test.stats.undos, undos);
  assert.deepEqual([screen.name, screen.x, screen.y, screen.devStatus.type, screen.opacity], ["a", 9, 9, "COMPLETED", 0.5]);
});

for (const [label, body] of [
  ["object spread", "const s={...{a:1}};"],
  ["object rest", "const {a,...rest}={a:1,b:2}; f.name=String(rest.b);"],
  ["local map", "const seen = {}; for (const n of figma.currentPage.children) seen[n.id] = true;"],
  ["counter", "const counts = {}; counts[f.type] = (counts[f.type] || 0) + 1;"],
  ["array index", "const fills = [...f.fills]; fills[0] = { type: 'SOLID', color: {r:1,g:0,b:0} }; f.fills=fills;"],
  ["property loop", "for (const k of ['paddingTop', 'paddingLeft']) f[k] = 8;"],
  ["lookup table", "const table = { draw: () => figma.createEllipse() }; const key='draw'; table[key]();"],
  ["nested grid", "const grid = [[]]; const x=0, y=0; grid[y][x]=figma.createFrame();"],
  ["last index", "const parts = f.name.split(' '); parts[parts.length-1]='x';"],
  ["assign fills", "Object.assign(f, {fills: [f.fills[0]]});"],
  ["entries", "for (const [k, v] of Object.entries({ paddingTop: 8, paddingLeft: 4 })) f[k] = v;"],
  ["callback keys", "['paddingTop', 'paddingLeft'].forEach((side) => { f[side] = 16; });"],
  ["assign constant", "const BOX = { paddingTop: 8 }; Object.assign(f, BOX);"],
  ["reduce", "figma.currentPage.children.reduce((all, n) => { all[n.type] = (all[n.type] || 0) + 1; return all; }, {});"],
  ["let map", "let seen = {}; for (const n of figma.currentPage.children) seen[n.name] = true;"],
  ["fill loop", "const fills = f.fills.slice(); for (let i = 0; i < fills.length; i++) fills[i] = { ...fills[i], opacity: 0.5 }; f.fills = fills;"],
  ["template and map", "const by = {}; by[f.name] = `${f.name} ${1 + 1}`;"],
  ["a status report", "const report = {}; for (const n of figma.currentPage.children) report[n.id] = n.devStatus?.type ?? 'none';"],
  ["a status object", "const report = {}; for (const n of figma.currentPage.children) report[n.id] = { devStatus: n.devStatus };"],
  ["a destructured status", "const report = {}; for (const n of figma.currentPage.children) { const { devStatus } = n; report[n.name] = { devStatus }; }"],
  ["a status list", "const ns = figma.currentPage.children; const out = []; for (let i = 0; i < ns.length; i++) out[i] = { id: ns[i].id, devStatus: ns[i].devStatus };"],
  ["a reduced status", "figma.currentPage.children.reduce((all, n) => { all[n.id] = { devStatus: n.devStatus }; return all; }, {});"],
  ["a copied status", "Object.assign({}, { devStatus: f.devStatus });"],
]) {
  test("ordinary failed script undoes its writes twice with " + label, async () => {
    const frame = figma.createFrame();
    frame.name = "User layer";
    frame.layoutMode = "VERTICAL";
    figma.commitUndo();
    const { undos } = figma._test.stats;
    const paints = frame.fills;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = await server.call("execute_code", { code: `
        const f = figma.currentPage.children[0];
        ${body}
        for(let i=0;i<3;i++) figma.createRectangle();
        null.x;` });
      assert.equal(result.isError, true);
      assert.match(textOf(result), /null.*x|x.*null/i);
      assert.deepEqual(names(), ["User layer"]);
      assert.equal(frame.paddingTop, 0);
      assert.equal(frame.paddingLeft, 0);
      assert.deepEqual(frame.fills, paints);
      assert.equal(figma._test.stats.undos, undos + attempt);
    }
  });
}

for (const source of [
  "const devStatus = f.devStatus; console.log(devStatus);",
  "console.log(f?.devStatus === null, f['devStatus'], typeof f.addComponentProperty);",
  "const key = 'devStatus'; if (f[key] !== null) console.log('changed');",
  'console.log(f[["dev", "Status"].join("")] === null);',
  "const [screen] = figma.currentPage.children; console.log(screen.devStatus);",
  'console.log("devStatus", "f.devStatus = null", "n.addComponentProperty()");',
  "/*! f.devStatus = null */ // f.editComponentProperty('x', {})",
]) {
  test("a Dev Mode read or mention leaves no failed script layers: " + source, async () => {
    const f = figma.createFrame();
    figma.commitUndo();
    const undos = figma._test.stats.undos;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const reply = await server.call("execute_code", { code: `
        const f = figma.currentPage.children[0];
        ${source}
        for (let i = 0; i < 3; i++) figma.createRectangle();
        throw new Error("deliberate failure");` });
      assert.match(textOf(reply), /deliberate failure[\s\S]*undo marker disappeared/);
      assert.deepEqual(figma.currentPage.children.map((n) => n.id), [f.id]);
      assert.equal(figma._test.stats.undos, undos + attempt);
    }
  });
}

for (const write of [
  'f["devStatus"] = { type: "READY_FOR_DEV" };',
  'Object.assign(f, { devStatus: { type: "READY_FOR_DEV" } });',
  'Object.assign(f, { "devStatus": { type: "READY_FOR_DEV" } });',
  'const before = /"/; f.devStatus = { type: "READY_FOR_DEV" }; const after = /"/;',
  'Reflect.set(f, "devStatus", { type: "READY_FOR_DEV" });',
  '[f.devStatus] = [{ type: "READY_FOR_DEV" }];',
  '[f["devStatus"]] = [{ type: "READY_FOR_DEV" }];',
  '[f.devStatus, f.x] = [{ type: "READY_FOR_DEV" }, 12];',
  '({ s: f.devStatus } = { s: { type: "READY_FOR_DEV" } });',
  'for (f.devStatus of [{ type: "READY_FOR_DEV" }]) {}',
  'const put = Reflect.set; put(f, "devStatus", { type: "READY_FOR_DEV" });',
  'const { assign } = Object; assign(f, { devStatus: { type: "READY_FOR_DEV" } });',
  'const props = { devStatus: { type: "READY_FOR_DEV" } }; Object.assign(f, props);',
  'console.log(`status ${f.devStatus = { type: "READY_FOR_DEV" }}`);',
  'Reflect.apply(c.addComponentProperty, c, ["Flag", "BOOLEAN", true]);',
  'c.addComponentProperty("Flag", "BOOLEAN", true);',
  'const { addComponentProperty: add } = c; add.call(c, "Flag", "BOOLEAN", true);',
  'const key = "addComponentProperty"; c[key]("Flag", "BOOLEAN", true);',
  'const method = "add" + "ComponentProperty"; const add = c[method]; add.call(c, "Flag", "BOOLEAN", true);',
  '({ a: { s: f.devStatus } } = { a: { s: { type: "READY_FOR_DEV" } } });',
  'const R = Reflect; R.set(f, "devStatus", { type: "READY_FOR_DEV" });',
  'Object["assign"](f, { devStatus: { type: "READY_FOR_DEV" } });',
  // Beside a report that only collects the status
  'const r = {}; r[f.id] = { devStatus: f.devStatus }; const k = "devStatus"; f[k] = { type: "READY_FOR_DEV" };',
  'const p = { devStatus: { type: "READY_FOR_DEV" } }; for (const [k, v] of Object.entries(p)) f[k] = v;',
  'let o = {}; o = f; const p = { devStatus: { type: "READY_FOR_DEV" } }; for (const k of Object.keys(p)) o[k] = p[k];',
  'const o = [f]; const p = { devStatus: { type: "READY_FOR_DEV" } }; for (const k of Object.keys(p)) o[0][k] = p[k];',
]) {
  test("a history-splitting script skips undo after " + write, async () => {
    const f = figma.createFrame();
    const c = figma.createComponent();
    figma.commitUndo();
    const undos = figma._test.stats.undos;
    const result = await server.call("execute_code", { code: `
      const f = await figma.getNodeByIdAsync("${f.id}"), c = await figma.getNodeByIdAsync("${c.id}");
      ${write}
      figma.createEllipse();
      throw new Error("after native write");` });
    assert.match(textOf(result), /after native write[\s\S]*skipped automatic undo/i);
    assert.ok(f.devStatus || Object.keys(c.componentPropertyDefinitions).length);
    assert.equal(figma._test.stats.undos, undos);
    assert.equal(figma.currentPage.children.length, 3);
  });
}

// The text gives no sign of these, and guessing from computed keys would cost
// ordinary scripts their undo. One undo removes what followed the native
// split; it cannot reach the user's step, and the result says what may remain.
for (const write of [
  'const key = ["dev", "Status"].join(""); f[key] = { type: "READY_FOR_DEV" };',
  'const target = [f][0]; target[["dev", "Status"].join("")] = { type: "READY_FOR_DEV" };',
  'const add = c[["add", "ComponentProperty"].join("")]; add.call(c, "Flag", "BOOLEAN", true);',
  'Object.assign(f, JSON.parse("{\\"dev" + "Status\\": {\\"type\\": \\"READY_FOR_DEV\\"}}"));',
]) {
  test("a hidden history split still gets one undo that keeps the user's step: " + write, async () => {
    const f = figma.createFrame();
    const c = figma.createComponent();
    f.name = "User edit";
    figma.commitUndo();
    const undos = figma._test.stats.undos;
    const result = await server.call("execute_code", { code: `
      const f = await figma.getNodeByIdAsync("${f.id}"), c = await figma.getNodeByIdAsync("${c.id}");
      f.x = 7;
      ${write}
      figma.createEllipse();
      throw new Error("after native write");` });
    assert.match(textOf(result), /after native write[\s\S]*undo marker disappeared\. Earlier changes may remain/i);
    assert.equal(figma._test.stats.undos, undos + 1);
    assert.deepEqual(figma.currentPage.children.map((n) => n.id), [f.id, c.id]);
    assert.equal(f.name, "User edit");
    assert.equal(f.x, 7, "the part before the split is reported, not rolled back");
    assert.ok(f.devStatus || Object.keys(c.componentPropertyDefinitions).length);
  });
}

// The user keeps editing while the agent looks around. A script that cannot
// change anything has nothing to undo, and must not touch the user's step.
for (const [how, code] of [
  ["throws at once", 'throw new Error("deliberate");'],
  ["throws after a lookup", 'const n = await figma.getNodeByIdAsync("1:1"); if (!n || n) throw new Error("deliberate");'],
  ["reads a property of nothing", "return figma.currentPage.findOne((n) => n.name === 'deliberate' && false).name;"],
  ["collects a report first", `const r = {}; const count = (n) => { r[n.type] = (r[n.type] || 0) + 1; if ("children" in n) n.children.forEach(count); };
    count(figma.currentPage); for (const n of figma.currentPage.children) r[n.id] = \`\${n.name} \${n.devStatus?.type ?? "none"}\`; throw new Error("deliberate " + Object.keys(r).length);`],
]) {
  test("a script that only reads leaves the user's unfinished edit alone when it " + how, async () => {
    const layer = figma.createRectangle();
    figma.commitUndo();
    layer.name = "Typed by the user just now";
    const { commits, undos } = figma._test.stats;
    const failed = await server.call("execute_code", { code });
    assert.equal(failed.isError, true);
    assert.match(textOf(failed), /deliberate|null/);
    assert.match(textOf(failed), /Skipped automatic undo\. The script contains nothing that changes the document/);
    assert.equal(layer.name, "Typed by the user just now");
    assert.deepEqual([figma._test.stats.commits, figma._test.stats.undos], [commits, undos]);
    // The next edit still gets an undo step of its own.
    const wrote = await server.call("execute_code", { code: 'figma.currentPage.children[0].x = 9; throw new Error("late");' });
    assert.match(textOf(wrote), /undo marker disappeared/);
    assert.deepEqual([layer.name, layer.x], ["Typed by the user just now", 0]);
  });
}

for (const key of ["type", "id", "key"]) {
  test("changes read from data are one undo step, and are undone on failure, with the property name in ." + key, async () => {
    const rect = figma.createRectangle();
    rect.name = "Before";
    figma.commitUndo();
    const code = `const n = await figma.getNodeByIdAsync("${rect.id}"); for (const c of ${JSON.stringify([{ [key]: "name", value: "After" }])}) n[c.${key}] = c.value;`;
    const failed = await server.call("execute_code", { code: code + ' throw new Error("stop");' });
    assert.equal(failed.isError, true);
    assert.doesNotMatch(textOf(failed), /nothing that changes the document/);
    assert.equal(rect.name, "Before");
    assert.equal((await server.call("execute_code", { code })).isError, undefined);
    rect.x = 77;
    figma.commitUndo();
    figma.triggerUndo();
    assert.deepEqual([rect.name, rect.x], ["After", 0], "the user's undo leaves the script's step alone");
  });
}

test("a cancelled script that only reads says that it changed nothing", async () => {
  const lookup = figma.getNodeByIdAsync;
  const entered = Promise.withResolvers();
  figma.getNodeByIdAsync = () => { entered.resolve(); return new Promise(() => {}); };
  const abort = new AbortController();
  const { undos } = figma._test.stats;
  try {
    const call = server.client.callTool({ name: "execute_code", arguments: { code: 'return (await figma.getNodeByIdAsync("1:1")).name;' } }, undefined, { signal: abort.signal }).catch(() => {});
    await entered.promise;
    abort.abort();
    await call;
    await sleep(60);
    const { lastCancellation } = jsonOf(await server.call("get_status"));
    assert.equal(lastCancellation.undo, "not attempted");
    assert.match(lastCancellation.hint, /contains nothing that changes the document/);
    assert.equal(figma._test.stats.undos, undos);
  } finally {
    figma.getNodeByIdAsync = lookup;
  }
});

test("a call that changes nothing leaves no undo step", async () => {
  const before = figma._test.undoDepth();
  await server.call("execute_code", { code: "return figma.currentPage.children.length;" });
  assert.equal(figma._test.undoDepth(), before);
  await server.call("execute_code", { code: "figma.createEllipse();" });
  assert.equal(figma._test.undoDepth(), before + 1);
});

test("code that manages undo or closes the plugin is rejected before it runs", async () => {
  for (const call of ["figma.commitUndo()", "figma.triggerUndo()", "figma.closePlugin()"]) {
    const result = await server.call("execute_code", { code: `figma.createRectangle(); ${call};` });
    assert.equal(result.isError, true, call);
    assert.match(textOf(result), /was not run/);
  }
  assert.deepEqual(names(), []);
});

test("a call that never finishes is rolled back and does not block later calls", async () => {
  const hung = await server.call("execute_code", {
    code: 'figma.createRectangle().name = "half-done"; await new Promise(() => {});',
    timeoutMs: 1000,
  });
  assert.equal(hung.isError, true);
  assert.match(textOf(hung), /Did not finish within 1000 ms/);
  assert.deepEqual(names(), []);
  const next = await server.call("execute_code", { code: 'figma.createRectangle().name = "after"; return 1;' });
  assert.equal(next.isError, undefined, textOf(next));
  assert.deepEqual(names(), ["after"]);
});

test("a call that timed out does nothing more when its wait ends", async () => {
  const late = await server.call("execute_code", {
    code: `
      const box = figma.createRectangle();
      box.name = "half-done";
      try {
        await new Promise((r) => setTimeout(r, 1300));
        figma.createRectangle().name = "after await";
      } finally {
        figma.createRectangle().name = "finally";
      }`,
    timeoutMs: 1000,
  });
  assert.equal(late.isError, true);
  assert.match(textOf(late), /Did not finish within 1000 ms/);
  const depth = figma._test.undoDepth();
  const next = await server.call("execute_code", { code: 'figma.createRectangle().name = "next";' });
  assert.equal(next.isError, undefined, textOf(next));
  await sleep(600);
  assert.deepEqual(names(), ["next"]);
  figma.commitUndo();
  assert.equal(figma._test.undoDepth(), depth + 1, "only the later call left an undo step");
});

// When one branch of a Promise.all fails, the call fails at once while the other
// branches are still waiting. Each entry is one way for code to come back later.
const COMES_BACK_LATER = {
  "async function": "(async () => { await wait(50); mark(); })()",
  "caught error": "(async () => { try { await wait(50).then(() => { throw 1; }); } catch { mark(); } })()",
  "for await": "(async () => { for await (const _ of (async function* () { await wait(50); yield 1; })()) mark(); })()",
  "then on a promise": "wait(50).then(mark)",
  "then on a Figma promise": 'figma.getNodeByIdAsync("slow").then(mark)',
  "builder helper": 'h.build({ type: "text", text: "built late" })',
  "nested timers": "new Promise(() => setTimeout(() => setTimeout(mark, 25), 25))",
  interval: "new Promise(() => setInterval(mark, 50))",
};

for (const [name, branch] of Object.entries(COMES_BACK_LATER)) {
  test(`after a failed call nothing continues: ${name}`, async () => {
    const id = jsonOf(await server.call("execute_code", { code: 'const r = figma.createRectangle(); r.name = "box"; return r.id;' })).result;
    const { getNodeByIdAsync, loadFontAsync } = figma;
    figma.getNodeByIdAsync = async (nodeId) => (nodeId === "slow" ? sleep(50) : getNodeByIdAsync.call(figma, nodeId));
    figma.loadFontAsync = async (font) => {
      await sleep(50);
      return loadFontAsync.call(figma, font);
    };
    try {
      const failed = await server.call("execute_code", {
        code: `
          const box = await figma.getNodeByIdAsync("${id}");
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const mark = () => { box.name = "changed late"; };
          await Promise.all([${branch}, (async () => { await wait(10); throw new Error("one branch failed"); })()]);`,
      });
      assert.equal(failed.isError, true);
      assert.match(textOf(failed), /one branch failed/);
      await sleep(150);
      assert.deepEqual(names(), ["box"]);
    } finally {
      Object.assign(figma, { getNodeByIdAsync, loadFontAsync });
    }
  });
}

test("the same code runs to the end when nothing fails", async () => {
  for (const [name, branch] of Object.entries(COMES_BACK_LATER)) {
    if (name === "nested timers" || name === "interval" || name === "then on a Figma promise") continue;
    const ok = await server.call("execute_code", {
      code: `
        const box = figma.createRectangle();
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const mark = () => { box.name = "changed"; };
        await ${branch};
        return figma.currentPage.children.map((n) => n.name);`,
    });
    assert.equal(ok.isError, undefined, `${name}: ${textOf(ok)}`);
    const expected = name === "builder helper" ? "built late" : "changed";
    assert.ok(jsonOf(ok).result.includes(expected), `${name}: ${textOf(ok)}`);
  }
});

test("mutations run one at a time and never interleave", async () => {
  const slow = server.call("execute_code", {
    code: 'figma.createRectangle().name = "slow-a"; await new Promise((r) => setTimeout(r, 200)); figma.createRectangle().name = "slow-b";',
  });
  const fast = server.call("execute_code", { code: 'figma.createRectangle().name = "fast";' });
  await Promise.all([slow, fast]);
  const order = names();
  assert.equal(order.length, 3);
  assert.equal(order.indexOf("slow-b"), order.indexOf("slow-a") + 1, `interleaved: ${order}`);
});

for (const user of [undefined, "selection", "page"]) {
  test("a queued independent script follows an earlier script's selection and only stops for another page, user changes: " + user, async () => {
    const page = figma.currentPage;
    const gate = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = () => { ready.resolve(); return gate.promise; };
    const first = server.call("execute_code", { code: `
      const frame = figma.createFrame();
      await figma.getNodeByIdAsync("gate");
      figma.currentPage.selection = [frame];
      return frame.id;` });
    let second;
    try {
      await ready.promise;
      const sent = new Promise((resolve) => plugin.ws.once("message", resolve));
      second = server.call("execute_code", { code: "return figma.currentPage.children[0].id;" });
      await sent;
      if (user === "selection") figma.currentPage.selection = [figma.createRectangle()];
      if (user === "page") {
        await figma.setCurrentPageAsync(figma.createPage());
        await figma.setCurrentPageAsync(page);
      }
    } finally {
      figma.getNodeByIdAsync = lookup;
      gate.resolve(null);
    }
    const id = jsonOf(await first).result;
    const result = await second;
    if (user === "page") assert.match(textOf(result), /page changed while queued[\s\S]*did not start/);
    else {
      assert.equal(result.isError, undefined, textOf(result));
      assert.equal(jsonOf(result).result, id);
    }
  });
}

// Block the first edit until each later command has actually reached the plugin.
async function queued(firstCode, calls, interact = async () => {}) {
  const gate = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = (id) => {
    if (id !== "gate") return lookup.call(figma, id);
    ready.resolve();
    return gate.promise;
  };
  const first = server.call("execute_code", { code: 'await figma.getNodeByIdAsync("gate");' + firstCode });
  const pending = [first];
  try {
    await ready.promise;
    for (const [command, params] of calls) {
      const sent = new Promise((resolve) => plugin.ws.once("message", resolve));
      pending.push(server.call(command, params));
      await Promise.race([sent, pending[pending.length - 1]]);
    }
    await interact();
  } finally {
    figma.getNodeByIdAsync = lookup;
    gate.resolve(null);
  }
  return Promise.all(pending);
}

// These waiters must reach the plugin even when an earlier script is
// pending. Selection-dependent scripts are also guarded on the server.
const readPage = ["execute_code", { code: "return figma.currentPage.id;" }];
const readSelection = ["execute_code", { code: "return figma.currentPage.selection.length;" }];
const useNeither = ["execute_code", { code: "return 27;" }];

for (const code of [
  "figma.currentPage.selection[0].opacity = .3",
  "const {selection: picked} = figma.currentPage; picked[0].opacity = .3",
  'const key = ["sel", "ection"].join(""); figma.currentPage[key][0].opacity = .3',
]) {
  test("a queued selection write cannot follow a script's changed target: " + code, async () => {
    const page = figma.currentPage;
    const picked = figma.createRectangle();
    page.selection = [picked];
    const [, blocked, ok] = await queued("figma.currentPage.selection = [figma.createFrame()];", [
      ["execute_code", { code: "figma.createEllipse();" + code }],
      ["execute_code", { code: "return 27;" }],
    ]);
    assert.match(textOf(blocked), /concurrent execute_code.*selection.*did not start/i);
    assert.equal(jsonOf(ok).result, 27);
    assert.notEqual(page.selection[0].id, picked.id);
    assert.deepEqual(page.children.map((n) => n.opacity), [1, 1]);
  });
}

test("deleting a selected layer through edit_layers lets the queued script run", async () => {
  const victim = figma.createRectangle();
  figma.currentPage.selection = [victim];
  const [, deleted, script] = await queued("", [
    ["edit_layers", { operations: [{ action: "delete", nodeId: victim.id }] }], ["execute_code", { code: "return figma.currentPage.children.length;" }],
  ]);
  assert.equal(deleted.isError, undefined, textOf(deleted));
  assert.equal(victim.removed, true);
  assert.equal(script.isError, undefined, textOf(script));
  assert.equal(jsonOf(script).result, 0);
});

test("the plugin rejects a selection write after deleting the first selected layer", async () => {
  const a = figma.createRectangle();
  const b = figma.createRectangle();
  figma.currentPage.selection = [a, b];
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = (id) => {
    if (id !== a.id) return lookup.call(figma, id);
    entered.resolve();
    return gate.promise;
  };
  const first = server.call("edit_layers", { operations: [{ action: "delete", nodeId: a.id }] });
  let script;
  try {
    await entered.promise;
    const sent = new Promise((resolve) => plugin.ws.once("message", resolve));
    script = server.call("execute_code", { code: "figma.currentPage.selection[0].opacity = 0.2;" });
    await Promise.race([script, sent]);
  } finally {
    gate.resolve(a);
    figma.getNodeByIdAsync = lookup;
  }
  assert.equal((await first).isError, undefined);
  assert.match(textOf(await script), /concurrent edit_layers.*selection.*did not start/);
  assert.equal(b.opacity, 1);
});

for (const click of [false, true]) {
  test("undoing a bridge selection respects pending user input, click = " + click, async () => {
    const user = figma.createRectangle();
    const [failed, script, reader] = await queued('figma.currentPage.selection = [figma.createFrame()]; throw new Error("fail");',
      [["execute_code", { code: "return figma.currentPage.children.length;" }], readSelection], () => { if (click) figma.currentPage.selection = [user]; });
    assert.match(textOf(failed), /fail/);
    assert.deepEqual(figma.currentPage.children.map((n) => n.id), [user.id]);
    assert.equal(jsonOf(script).result, 1);
    if (click) assert.match(textOf(reader), /selection changed while queued[\s\S]*did not start/);
  });
}

test("a queued build follows an earlier bridge selection without a waiting script", async () => {
  const [, built] = await queued("figma.currentPage.selection = [figma.createRectangle()];", [
    ["build_design", { spec: { type: "frame", name: "New", width: 90, height: 90 } }],
  ]);
  assert.equal(figma.currentPage.selection[0].id, jsonOf(built).root.id);
});

test("an inline selection event for the bridge's own setter does not invalidate the queue", async () => {
  const page = figma.currentPage;
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(page), "selection");
  Object.defineProperty(page, "selection", {
    configurable: true, get: descriptor.get,
    set(value) {
      descriptor.set.call(this, value);
      for (const listener of figma._test.listeners.selectionchange ?? []) listener();
    },
  });
  try {
    const [, result] = await queued("figma.currentPage.selection = [figma.createRectangle()];", [["execute_code", { code: "return figma.currentPage.children.map(n => n.id);" }]]);
    assert.equal(result.isError, undefined, textOf(result));
    assert.deepEqual(jsonOf(result).result, [page.children[0].id]);
  } finally {
    delete page.selection;
  }
});

for (const event of ["selectionchange", "currentpagechange"]) {
  test("an observable user round trip stops the queued scripts it matters to, on " + event, async () => {
    const page = figma.currentPage;
    const layer = figma.createFrame();
    const other = figma.createPage();
    const [, script, reader, neither] = await queued("", [readPage, readSelection, useNeither], async () => {
      if (event === "selectionchange") {
        page.selection = [layer];
        for (const listener of figma._test.listeners.selectionchange ?? []) listener();
        page.selection = [];
      } else {
        await figma.setCurrentPageAsync(other);
        await figma.setCurrentPageAsync(page);
      }
    });
    if (event === "selectionchange") {
      assert.match(textOf(reader), /selection changed while queued[\s\S]*did not start/);
      assert.equal(jsonOf(script).result, page.id);
      assert.equal(jsonOf(neither).result, 27);
    } else for (const reply of [script, reader, neither]) assert.match(textOf(reply), /page changed while queued[\s\S]*did not start/);
  });
}

test("show_in_figma overtakes edits, but lets the scripts sent before it use the view first", async () => {
  const page = figma.currentPage;
  const target = figma.createRectangle();
  const other = figma.createPage();
  other.appendChild(figma.createFrame());
  let shown;
  try {
    const [, script, reader] = await queued("", [readPage, readSelection, ["show_in_figma", { nodeIds: [other.children[0].id] }]], async () => {
      await sleep(60);
      assert.equal(figma.currentPage.id, page.id, "the page stays while a script that uses it waits");
    });
    assert.equal(jsonOf(script).result, page.id);
    assert.equal(jsonOf(reader).result, 0);
    assert.equal(figma.currentPage.id, other.id);
    await figma.setCurrentPageAsync(page);
    await queued("", [["execute_code", { code: "return 1;" }], ["update_nodes", { updates: [{ nodeId: target.id, props: { name: "Later" } }] }]], async () => {
      shown = await server.call("show_in_figma", { nodeIds: [target.id] });
      assert.notEqual(target.name, "Later");
    });
    assert.equal(shown.isError, undefined, textOf(shown));
    assert.deepEqual([page.selection[0].id, target.name], [target.id, "Later"]);
  } finally {
    await figma.setCurrentPageAsync(page);
  }
});

test("a page switch inside the earlier script blocks its waiter even without page events", async () => {
  const page = figma.currentPage;
  const { listeners } = figma._test;
  const callbacks = listeners.currentpagechange;
  listeners.currentpagechange = [];
  try {
    const [first, script] = await queued("await figma.setCurrentPageAsync(figma.createPage());", [readPage]);
    assert.equal(first.isError, undefined, textOf(first));
    assert.notEqual(figma.currentPage.id, page.id);
    assert.match(textOf(script), /page changed while queued[\s\S]*did not start/);
  } finally {
    listeners.currentpagechange = callbacks;
    await figma.setCurrentPageAsync(page);
  }
});

test("a mutation that expires in the queue never starts, even after the previous call finishes", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const lookup = figma.getNodeByIdAsync;
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  figma.getNodeByIdAsync = (id) => {
    if (id !== "gate") return lookup.call(figma, id);
    started();
    return gate;
  };
  const slow = server.call("execute_code", {
    code: 'figma.createRectangle().name = "first"; await figma.getNodeByIdAsync("gate");',
    timeoutMs: 8000,
  });
  let expired;
  try {
    await ready;
    expired = await server.call("execute_code", { code: 'figma.createRectangle().name = "expired";', timeoutMs: 1000 });
  } finally {
    release();
    figma.getNodeByIdAsync = lookup;
  }
  assert.equal((await slow).isError, undefined);
  const next = await server.call("execute_code", { code: 'figma.createRectangle().name = "next";' });
  assert.equal(next.isError, undefined, textOf(next));
  assert.deepEqual(names(), ["first", "next"]);
  assert.match(textOf(expired), /queue.*did not start/i);
});

test("a cancellation targets one running mutation and leaves the next call intact", async () => {
  const command = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const running = server.call("execute_code", {
    code: 'figma.createRectangle().name = "partial"; await new Promise(() => {});',
    timeoutMs: 5000,
  });
  const { id, budgetMs } = await command;
  assert.equal(budgetMs, 5000);
  await sleep(50);
  assert.deepEqual(names(), ["partial"]);
  const next = server.call("execute_code", { code: 'figma.createRectangle().name = "kept";' });
  await figma.ui.onmessage({ type: "cancel", id });
  const result = await running;
  assert.match(textOf(result), /cancelled[\s\S]*undo marker disappeared/i);
  assert.equal((await next).isError, undefined);
  assert.deepEqual(names(), ["kept"]);
});

test("cancelling the running edit then its waiter reports two distinct outcomes by id", async () => {
  const nextMessage = () => new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const ready = Promise.withResolvers();
  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = () => { ready.resolve(); return new Promise(() => {}); };
  try {
    const first = nextMessage();
    const running = server.call("execute_code", { code: 'figma.createRectangle(); await figma.getNodeByIdAsync("wait");' });
    await ready.promise;
    const second = nextMessage();
    const waiting = server.call("execute_code", { code: "figma.createEllipse();" });
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual([a.command, b.command], ["execute_code", "execute_code"]);
    await Promise.all([a, b].map(({ id }) => figma.ui.onmessage({ type: "cancel", id })));
    assert.match(textOf(await running), /undo marker disappeared/);
    assert.match(textOf(await waiting), /did not start/);
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.lastCancellation.id, b.id);
    assert.ok(status.recentCancellations);
    assert.deepEqual(status.recentCancellations.slice(0, 2).map(({ id, outcome }) => [id, outcome]),
      [[b.id, "not started"], [a.id, "unconfirmed"]]);
    assert.equal(status.recentCancellations[1].undo, "marker removed");
    assert.match(status.recentCancellations[1].hint, /earlier changes may remain.*may still finish/i);
    assert.deepEqual(names(), []);
  } finally {
    figma.getNodeByIdAsync = lookup;
  }
});

test("a split undo retains the user's step and reports the earlier edit as unconfirmed", async () => {
  const lookup = figma.getNodeByIdAsync;
  const first = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const second = Promise.withResolvers();
  figma.getNodeByIdAsync = (id) => {
    if (id === "first") { first.resolve(); return resume.promise; }
    second.resolve();
    return new Promise(() => {});
  };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const call = server.call("execute_code", { code: `
    figma.createRectangle().name = "agent 1";
    await figma.getNodeByIdAsync("first");
    figma.createRectangle().name = "agent 2";
    await figma.getNodeByIdAsync("second");` });
  try {
    await first.promise;
    figma.createEllipse().name = "user";
    figma.commitUndo();
    resume.resolve(null);
    await second.promise;
    const { id } = await sent;
    await figma.ui.onmessage({ type: "cancel", id });
    const result = await call;
    assert.deepEqual(names(), ["agent 1", "user"]);
    assert.match(textOf(result), /earlier changes may remain/i);
    assert.ok(textOf(result).includes("Command ID: " + id));
    const { lastCancellation: entry } = jsonOf(await server.call("get_status"));
    assert.equal(entry.id, id);
    assert.equal(entry.outcome, "unconfirmed");
    assert.equal(entry.undo, "marker removed");
  } finally {
    resume.resolve(null);
    figma.getNodeByIdAsync = lookup;
  }
});

test("a rejected final commit never causes a second attempt or a blind undo", async () => {
  const commit = figma.commitUndo;
  const undos = figma._test.stats.undos;
  let calls = 0;
  figma.commitUndo = () => {
    if (++calls === 2) throw new Error("commit refused");
    commit();
  };
  try {
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const reply = await server.call("execute_code", { code: 'figma.createRectangle().name = "pending";' });
    assert.match(textOf(reply), /commit refused[\s\S]*could not close/i);
    assert.equal(calls, 2);
    assert.equal(figma._test.stats.undos, undos);
    assert.deepEqual(names(), ["pending"]);
    await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
    const { lastCancellation } = jsonOf(await server.call("get_status"));
    assert.equal(lastCancellation.outcome, "unconfirmed");
    assert.equal(lastCancellation.undo, "not attempted");
  } finally {
    figma.commitUndo = commit;
    commit();
  }
});

for (const failure of ["marker intact", "throws", "marker unreadable"]) {
  test("a failed undo is reported as unconfirmed and never retried: " + failure, async () => {
    const undo = figma.triggerUndo;
    const ready = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = () => { ready.resolve(); return new Promise(() => {}); };
    let calls = 0;
    const read = figma.root.getPluginData;
    if (failure === "marker unreadable") figma.root.getPluginData = () => "";
    figma.triggerUndo = () => {
      calls++;
      if (failure === "throws") throw new Error("undo refused");
    };
    try {
      const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
      const call = server.call("execute_code", { code: 'figma.createRectangle(); await figma.getNodeByIdAsync("hold");' });
      await ready.promise;
      await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
      assert.match(textOf(await call), /Command cancelled[\s\S]*could not verify undo/i);
      assert.equal(calls, failure === "marker unreadable" ? 0 : 1);
      assert.equal(names().length, 1);
      const status = jsonOf(await server.call("get_status"));
      assert.equal(status.lastCancellation.outcome, "unconfirmed");
      assert.equal(status.lastCancellation.undo, "unverified");
      assert.equal(status.lastCancellation.id, (await sent).id);
      assert.match(status.lastCancellation.hint, /could not verify undo/i);
    } finally {
      figma.root.getPluginData = read;
      figma.getNodeByIdAsync = lookup;
      figma.triggerUndo = undo;
      figma.triggerUndo();
    }
  });
}

test("a cancel crossing a just-sent reply still identifies the committed operation", async () => {
  const command = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const result = await server.call("execute_code", { code: 'figma.createRectangle().name = "once";' });
  assert.equal(result.isError, undefined, textOf(result));
  const { id } = await command;
  await figma.ui.onmessage({ type: "cancel", id });
  const status = jsonOf(await server.call("get_status"));
  assert.equal(status.lastCancellation?.id, id);
  assert.equal(status.lastCancellation.outcome, "committed");
  assert.match(status.lastCancellation.hint, /avoid duplicates/);
  assert.deepEqual(names(), ["once"]);
});

test("late cancellation remembers exactly 32 finished commands and lists the last 10 cancellations", async () => {
  const ids = [];
  const record = (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.type === "command") ids.push(msg.id);
  };
  plugin.ws.on("message", record);
  try {
    for (let i = 0; i < 33; i++) {
      const reply = await server.call("execute_code", { code: "return 1;" });
      assert.equal(reply.isError, undefined, textOf(reply));
    }
  } finally {
    plugin.ws.off("message", record);
  }
  assert.equal(ids.length, 33);
  const cancel = (id) => figma.ui.onmessage({ type: "cancel", id });
  const history = async () => jsonOf(await server.call("get_status")).recentCancellations;
  await cancel(ids[0]);
  assert.ok(!(await history()).some((e) => e.id === ids[0]));
  await cancel(ids[1]);
  assert.equal((await history())[0]?.id, ids[1]);
  for (const id of ids.slice(2)) await cancel(id);
  const recent = await history();
  assert.deepEqual(recent.map((e) => e.id), ids.slice(-10).reverse());
  await cancel(ids[1]);
  await cancel(ids[30]);
  assert.deepEqual(await history(), recent, "duplicates must not re-order or resurrect records");
});

test("a stalled plugin receiving a command after server timeout never starts it ahead of cancel", async () => {
  const receive = figma.ui.onmessage;
  const held = [];
  const cancelled = Promise.withResolvers();
  const create = figma.createRectangle;
  let starts = 0;
  figma.createRectangle = () => { starts++; return create.call(figma); };
  figma.ui.onmessage = (message) => {
    held.push(message);
    if (message.type === "cancel") cancelled.resolve();
  };
  try {
    const timed = await server.call("execute_code", { code: "figma.createRectangle();", timeoutMs: 1000 });
    assert.match(textOf(timed), /Timed out after 3000/);
    await cancelled.promise;
    assert.deepEqual(held.map((m) => m.type), ["command", "cancel"]);
    assert.equal(held[0].budgetMs, 1000);
    figma.ui.onmessage = receive;
    const result = receive(held[0]);
    // Deliberately give the stale command an entire event loop turn first.
    await sleep(30);
    await receive(held[1]);
    await result;
    assert.equal(starts, 0, "even a transient write would be unsafe");
    const status = jsonOf(await server.call("get_status"));
    assert.equal(status.lastCancellation.id, held[0].id);
    assert.equal(status.lastCancellation.outcome, "not started");
    assert.deepEqual(names(), []);
  } finally {
    figma.ui.onmessage = receive;
    figma.createRectangle = create;
  }
});

test("delivery time consumes the wire budget even before the server timeout", async () => {
  const receive = figma.ui.onmessage;
  const messages = [];
  figma.ui.onmessage = async (message) => {
    messages.push(message);
    if (message.type === "command") await sleep(1150);
    return receive(message);
  };
  try {
    const result = await server.call("execute_code", { code: "figma.createRectangle();", timeoutMs: 1000 });
    assert.match(textOf(result), /did not start/);
    assert.equal(messages.find((m) => m.type === "start")?.budgetMs, 0);
    assert.deepEqual(names(), []);
  } finally {
    figma.ui.onmessage = receive;
  }
});

test("a cancellation waiting just behind a start permit gets a turn before the edit", async () => {
  const receive = figma.ui.onmessage;
  const commits = figma._test.stats.commits;
  figma.ui.onmessage = (msg) => {
    const result = receive(msg);
    if (msg.type === "start") setTimeout(() => receive({ type: "cancel", id: msg.id }), 0);
    return result;
  };
  try {
    const result = await server.call("execute_code", { code: "figma.createRectangle();" });
    assert.match(textOf(result), /cancelled.*did not start/i);
    assert.deepEqual(names(), []);
    assert.equal(figma._test.stats.commits, commits);
  } finally {
    figma.ui.onmessage = receive;
  }
});

test("invalid start permits consume the one chance to start without touching undo", async () => {
  const { compileSnippet } = await import(ROOT + "dist/compile.js");
  const compiled = await compileSnippet("figma.createRectangle();");
  const send = figma.ui.postMessage;
  const commits = figma._test.stats.commits;
  try {
    let i = 0;
    for (const budgetMs of [NaN, Infinity, "900", null, undefined, 0, -1, 900.5, Number.MAX_SAFE_INTEGER + 1]) {
      const id = "invalid-" + i++;
      let reply;
      figma.ui.postMessage = ({ payload }) => {
        if (payload.type === "ready") {
          figma.ui.onmessage({ type: "start", id, budgetMs });
          figma.ui.onmessage({ type: "start", id, budgetMs: 500 });
        } else reply = payload;
      };
      await figma.ui.onmessage({ type: "command", id, command: "execute_code", protocolVersion: PROTOCOL_VERSION,
        budgetMs: 1000, params: { compiled, timeoutMs: 1000 } });
      assert.equal(reply.ok, false, String(budgetMs));
      assert.match(reply.error, /did not start/);
      assert.deepEqual(names(), []);
      assert.equal(figma._test.stats.commits, commits);
    }
  } finally {
    figma.ui.postMessage = send;
  }
});

test("a delayed start permit cannot renew a shorter server budget", async () => {
  const send = figma.ui.postMessage;
  let reply;
  figma.ui.postMessage = ({ payload }) => {
    if (payload.type === "ready") {
      setTimeout(() => figma.ui.onmessage({ type: "start", id: payload.id, budgetMs: 20 }), 80);
    } else reply = payload;
  };
  try {
    const { compileSnippet } = await import(ROOT + "dist/compile.js");
    const compiled = await compileSnippet("figma.createRectangle();");
    await figma.ui.onmessage({ type: "command", id: "delayed", command: "execute_code",
      protocolVersion: PROTOCOL_VERSION, budgetMs: 2000, params: { compiled, timeoutMs: 2000 } });
    assert.equal(reply.ok, false);
    assert.match(reply.error, /did not start/);
    assert.deepEqual(names(), []);
  } finally {
    figma.ui.postMessage = send;
  }
});

test("MCP abort rolls back a running edit and client timeout cancels only its queued mutation", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = (id) => {
    if (id !== "gate") return lookup.call(figma, id);
    started.resolve();
    return gate.promise;
  };
  const wire = [];
  const capture = (data) => wire.push(JSON.parse(data.toString()));
  plugin.ws.on("message", capture);
  const running = server.client.callTool({
    name: "execute_code",
    arguments: { code: 'figma.createRectangle().name = "partial"; await figma.getNodeByIdAsync("gate");' },
  }, undefined, { signal: controller.signal });
  try {
    await started.promise;
    assert.deepEqual(names(), ["partial"]);
    await assert.rejects(server.client.callTool({
      name: "build_design", arguments: { spec: { type: "frame", name: "late", width: 10, height: 10 } },
    }, undefined, { timeout: 300 }), /timed out/i);
    controller.abort();
    await assert.rejects(running, /abort|cancel/i);
    // A read travels over the same socket and acts as a barrier for both cancellations.
    const status = jsonOf(await server.call("get_status"));
    const ids = wire.filter((m) => m.type === "cancel").map((m) => m.id).reverse();
    const entries = status.bridge.recentInterruptions;
    assert.ok(entries, "a local abort can prevent the client from seeing the server error");
    assert.deepEqual(entries.slice(0, 2).map((e) => e.id), ids);
    assert.deepEqual(status.recentCancellations.slice(0, 2).map((e) => e.id), ids);
    for (const entry of entries.slice(0, 2)) {
      assert.equal(entry.reason, "client cancelled");
      assert.ok(Number.isFinite(Date.parse(entry.observedAt)));
    }
  } finally {
    plugin.ws.off("message", capture);
    gate.resolve(null);
    figma.getNodeByIdAsync = lookup;
  }
  const next = await server.call("execute_code", { code: 'figma.createRectangle().name = "kept";' });
  assert.equal(next.isError, undefined, textOf(next));
  assert.deepEqual(names(), ["kept"]);
  const commands = wire.filter((m) => m.type === "command").map((m) => m.command);
  assert.deepEqual(commands, ["execute_code", "build_design", "get_status"]);
  const ids = wire.filter((m) => m.type === "command").map((m) => m.id);
  assert.deepEqual(wire.filter((m) => m.type === "cancel").map((m) => m.id), [ids[1], ids[0]]);
});

test("clock offsets in either direction allow ordinary edits and preserve plugin timeouts", async () => {
  for (const offset of [61000, -61000]) {
    class Clock extends Date { static now() { return Date.now() + offset; } }
    const peer = await connectPlugin({ port: PORT, clock: Clock });
    try {
      const built = await server.call("build_design", { spec: { type: "frame", name: "kept", width: 10, height: 10 } });
      assert.equal(built.isError, undefined, textOf(built));
      const timed = await server.call("execute_code", {
        code: 'figma.createRectangle().name = "temporary"; await new Promise(() => {});', timeoutMs: 1000,
      });
      assert.match(textOf(timed), /Did not finish within 1000 ms[\s\S]*undo marker disappeared/);
      assert.deepEqual(peer.figma.currentPage.children.map((n) => n.name), ["kept"]);
    } finally {
      await peer.close();
      // The next call must not still be meant for this connection, as the status itself can be.
      for (let status = ""; !/"connections":\s*\[\s*\{[^{}]*\}\s*\]/.test(status); status = textOf(await server.call("get_status"))) await sleep(10);
    }
  }
});

test("synchronous code exceeding its budget is rolled back before the timer gets a turn", async () => {
  const result = await server.call("execute_code", {
    code: 'figma.createRectangle(); const t = Date.now(); while (Date.now() - t < 1100) {}',
    timeoutMs: 1000,
  });
  assert.match(textOf(result), /Did not finish within 1000 ms[\s\S]*undo marker disappeared/);
  assert.deepEqual(names(), []);
});

test("an exhausted wire budget prevents work even when the local time limit is long", async () => {
  const { compileSnippet } = await import(ROOT + "dist/compile.js");
  const compiled = await compileSnippet('figma.createRectangle().name = "expired";');
  const depth = figma._test.undoDepth();
  const send = figma.ui.postMessage;
  let reply;
  figma.ui.postMessage = (msg) => { reply = msg.payload; };
  try {
    await figma.ui.onmessage({
      type: "command", command: "execute_code", id: "stale", protocolVersion: PROTOCOL_VERSION,
      budgetMs: 0, params: { compiled, timeoutMs: 5000 },
    });
  } finally {
    figma.ui.postMessage = send;
  }
  assert.equal(reply.ok, false);
  assert.match(reply.error, /did not start/);
  assert.deepEqual(names(), []);
  assert.equal(figma._test.undoDepth(), depth);
});

test("a successful call cannot leave background mutations in the next undo step", async () => {
  const result = await server.call("execute_code", {
    code: 'setTimeout(() => { figma.createRectangle().name = "late"; }, 60); figma.createRectangle().name = "first";',
  });
  assert.equal(result.isError, undefined);
  await server.call("execute_code", { code: 'await new Promise(r => setTimeout(r, 140)); figma.createRectangle().name = "second";' });
  assert.deepEqual(names(), ["first", "second"]);
  figma.triggerUndo();
  assert.deepEqual(names(), ["first"]);
});

test("mixed protocols: a current plugin permits reads but refuses unsafe commands from older servers", async () => {
  const { WebSocketServer } = await import("ws");
  const { compileSnippet } = await import(ROOT + "dist/compile.js");
  const wss = new WebSocketServer({ port: PORT + 50, host: "127.0.0.1" });
  const oldFigma = createMockFigma();
  const connected = new Promise((resolve) => wss.once("connection", resolve));
  const old = await connectPlugin({ port: PORT + 50, figma: oldFigma });
  const socket = await connected;
  try {
    const compiled = await compileSnippet('figma.createRectangle().name = "late";');
    let count = 0;
    const request = (command, params, version) => new Promise((resolve) => {
      const id = String(++count);
      const receive = (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.id !== id) return;
        socket.off("message", receive);
        resolve(msg);
      };
      socket.on("message", receive);
      socket.send(JSON.stringify({ type: "command", id, command, params, ...version }));
    });
    const deadline = Date.now() + 10000;
    for (const version of [
      {}, { deadline }, { protocolVersion: 1, deadline }, { protocolVersion: 2, deadline }, { protocolVersion: 3, budgetMs: 5000 },
      { protocolVersion: PROTOCOL_VERSION + 1, budgetMs: 5000 }, { protocolVersion: PROTOCOL_VERSION },
    ]) {
      const status = await request("get_status", {}, version);
      assert.equal(status.ok, true);
      assert.match(status.result.warning, /update.*server.*plugin/i);
      const dry = await request("define_tokens", { dryRun: true, collections: [{ name: "Test", variables: { x: 1 } }] }, version);
      assert.equal(dry.result.dryRun, true);
      for (const [name, params] of [
        ["execute_code", { compiled }],
        ["preview_design", {}],
        ["define_tokens", { collections: [{ name: "Test", variables: { x: 1 } }] }],
        ["replace_usages", { kind: "variable", from: "red", to: "blue", withinNodeId: "1:2", inTokens: true }],
      ]) {
        const reply = await request(name, params, version);
        assert.equal(reply.ok, false, JSON.stringify(reply));
        assert.match(reply.error, /update.*server.*plugin/i);
      }
    }
    assert.deepEqual(oldFigma.currentPage.children, []);
    assert.equal(oldFigma._test.stats.commits, 0);
  } finally {
    await old.close();
    wss.close();
  }
});

test("save_checkpoint failure warns about version history instead of promising rollback", async () => {
  const save = figma.saveVersionHistoryAsync;
  figma.saveVersionHistoryAsync = async () => { throw new Error("lost reply"); };
  try {
    const failed = await server.call("save_checkpoint", { title: "Maybe saved" });
    assert.equal(failed.isError, true);
    assert.match(textOf(failed), /lost reply[\s\S]*check version history[\s\S]*cannot be cancelled/i);
    assert.doesNotMatch(textOf(failed), /undone/i);
  } finally {
    figma.saveVersionHistoryAsync = save;
  }
});

test("save_checkpoint saves a named version", async () => {
  const result = jsonOf(await server.call("save_checkpoint", { title: "Before restyle", description: "colors" }));
  assert.equal(result.title, "Before restyle");
  assert.ok(result.versionId);
  assert.deepEqual(figma._test.stats.versions.at(-1), { title: "Before restyle", description: "colors" });
});
