// Undo steps, automatic rollback, checkpoints and one-at-a-time mutations.
// The mock's undo follows what was observed in real Figma: triggerUndo()
// reverts the uncommitted changes AND the last committed step.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, ROOT, sleep, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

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
  assert.match(textOf(failed), /All changes made by this call were undone/);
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

test("a failing call that set a Dev Mode status is reverted completely", async () => {
  // Figma ends the undo step on every status change; one undo is not enough then.
  const id = jsonOf(await server.call("execute_code", { code: 'const f = figma.createFrame(); f.name = "Screen"; return f.id;' })).result;
  const screen = await figma.getNodeByIdAsync(id);
  screen.opacity = 0.5;
  figma.commitUndo();

  const failed = await server.call("execute_code", {
    code: `const n = await figma.getNodeByIdAsync("${id}"); n.name = "a"; n.devStatus = { type: "READY_FOR_DEV" }; n.x = 9; n.devStatus = { type: "COMPLETED" }; n.y = 9; throw new Error("late");`,
  });
  assert.match(textOf(failed), /All changes made by this call were undone/);
  assert.deepEqual([screen.name, screen.x, screen.y, screen.devStatus, screen.opacity], ["Screen", 0, 0, null, 0.5]);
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

test("commands from an older server without a time limit still run", async () => {
  // Stand-in for an older server: it sends execute_code without timeoutMs.
  const { WebSocketServer } = await import("ws");
  const { compileSnippet } = await import(ROOT + "dist/compile.js");
  const wss = new WebSocketServer({ port: PORT + 50, host: "127.0.0.1" });
  const oldFigma = createMockFigma();
  const connected = new Promise((resolve) => wss.once("connection", resolve));
  const old = await connectPlugin({ port: PORT + 50, figma: oldFigma });
  const socket = await connected;
  try {
    const compiled = await compileSnippet('await new Promise((r) => setTimeout(r, 30)); figma.createRectangle().name = "late"; return "ok";');
    const reply = await new Promise((resolve) => {
      socket.on("message", (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.id === "old-1") resolve(msg);
      });
      socket.send(JSON.stringify({ type: "command", id: "old-1", command: "execute_code", params: { compiled } }));
    });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.result.result, "ok");
    assert.deepEqual(oldFigma.currentPage.children.map((n) => n.name), ["late"]);
  } finally {
    await old.close();
    wss.close();
  }
});

test("save_checkpoint saves a named version", async () => {
  const result = jsonOf(await server.call("save_checkpoint", { title: "Before restyle", description: "colors" }));
  assert.equal(result.title, "Before restyle");
  assert.ok(result.versionId);
  assert.deepEqual(figma._test.stats.versions.at(-1), { title: "Before restyle", description: "colors" });
});
