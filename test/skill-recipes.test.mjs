// Exercise the JSON in the reference pages against the mock, substituting only ids and paths.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connectPlugin, jsonOf, startServer, testPort, textOf } from "./helpers.mjs";

const port = testPort(3924);
let server, plugin, page;
before(async () => {
  server = await startServer({ port });
  plugin = await connectPlugin({ port });
  page = (await run("get_status")).currentPage.id;
});
after(async () => {
  await plugin?.close();
  await server?.close();
});

async function call(name, args) {
  const result = await server.call(name, args);
  assert.equal(result.isError, undefined, textOf(result));
  return result;
}
const run = async (name, args) => jsonOf(await call(name, args));
async function examples(name, file) {
  const text = textOf(await call("get_skill", { name, file }));
  return [...text.matchAll(/^```json\n([\s\S]*?)^```/gm)].map((m) => JSON.parse(m[1]));
}
const frame = (name, children = []) => ({ type: "frame", name, children });
const build = async (spec) => (await run("build_design", { parentId: page, spec })).nodes.map((n) => n.id);

test("shared-file recipe targets the returned id even with another screen selected", async () => {
  const [root, heading, edit] = await examples("design-direction", "shared-files");
  root.parentId = page;
  heading.parentId = (await run("build_design", root)).root.id;
  edit.updates[0].nodeId = (await run("build_design", heading)).root.id;
  const [other] = await build(frame("Unrelated"));
  await run("show_in_figma", { nodeIds: [other] });
  await run("update_nodes", edit);
  const tree = await run("get_node", { nodeId: heading.parentId, depth: 1 });
  assert.deepEqual(tree.children.map((n) => n.characters), ["Return an item"]);
  assert.equal((await run("get_node", { nodeId: other })).name, "Unrelated");
});

test("width trials and combined text trials leave the source intact", async () => {
  const [buildCall, narrow, combined] = await examples("design-direction", "responsive");
  buildCall.parentId = page;
  const nodeId = (await run("build_design", buildCall)).root.id;
  const read = () => run("get_node", { nodeId, depth: 2 });
  const before = await read();
  for (const config of [narrow, combined]) {
    config.nodeId = nodeId;
    const result = await call("preview_design", config);
    const [, ...trials] = result.content.filter((c) => c.type === "text").map((c) => JSON.parse(c.text));
    assert.deepEqual(trials.map((t) => t.width), config.widths);
    assert.ok(trials.every((t) => t.label.includes("40% longer") === !!config.combine));
  }
  assert.deepEqual(await read(), before);
});

test("contrast example crosses the regular text threshold without touching the document", async () => {
  const [args] = await examples("accessibility", "audit");
  const depth = plugin.figma._test.undoDepth();
  const { pairs } = await run("make_palette", args);
  assert.ok(pairs[0].ratio < 4.5 && pairs[1].ratio >= 4.5);
  assert.equal(plugin.figma._test.undoDepth(), depth);
});

test("prototype and accessibility note can be read back on the correct controls", async () => {
  const [read, links] = await examples("design-handoff", "prototype");
  const [note] = await examples("accessibility", "interactions");
  const [screen, review] = await build(frame("Request", [frame("Review")]));
  const [dialog, edit, send] = await build(frame("Review return", [frame("Edit"), frame("Send")]));
  const [receipt] = await build(frame("Receipt"));
  const ids = { "12:40": screen, "12:52": review, "12:60": dialog, "12:61": edit, "12:62": send, "12:70": receipt };
  const resolve = (spec) => JSON.parse(JSON.stringify(spec), (_, v) => typeof v === "string" ? ids[v] ?? v : v);
  assert.equal((await run("link_prototype", resolve(links))).startsAt.id, screen);
  await run("prepare_handoff", resolve(note));
  const { tree } = await run("get_code_context", resolve(read));
  assert.deepEqual(tree.children[0].notes, [note.notes[0].text]);
  const overlay = await run("get_code_context", { ...read, nodeId: dialog });
  assert.deepEqual([tree.children[0], ...overlay.tree.children].flatMap((n) => n.interactions), [
    { on: "ON_CLICK", do: "OVERLAY", to: dialog },
    { on: "ON_CLICK", do: "CLOSE" },
    { on: "ON_CLICK", do: "NAVIGATE", to: receipt },
  ]);
});

test("pilot leaves another screen and the alias untouched", async () => {
  const [find, plan] = await examples("design-system", "migration");
  const variables = { "text/old": "#333333", "text/primary": "#111111", "text/subtle": "{text/old}" };
  await run("define_tokens", { collections: [{ name: "Theme", variables }] });
  const make = (name) => build(frame(name, [{ type: "text", text: "Name", color: { variable: find.name } }]));
  const [pilot] = await make("Pilot");
  const [, other] = await make("Control");
  plan.withinNodeId = pilot;
  assert.equal((await run("replace_usages", plan)).replaced, 1);
  assert.equal((await run("find_usages", find)).total, 2);
  await run("replace_usages", { ...plan, dryRun: false });
  const after = await run("find_usages", find);
  assert.deepEqual(after.nodes.map((n) => n.id), [other]);
  assert.deepEqual(after.aliasedBy, ["text/subtle"]);
  assert.equal((await run("find_usages", { ...find, name: plan.to, withinNodeId: pilot })).total, 1);
});

test("table distinguishes zero from a missing report", async () => {
  const [table, fill] = await examples("data-visualization", "data-checks");
  table.parentId = page;
  const { root, nodes } = await run("build_design", table);
  fill.nodeId = nodes.find((n) => n.path === "spec.children[1]").id;
  const result = await run("fill_from_data", fill);
  assert.equal(result.rows, 3);
  assert.equal(result.removed, 0);
  const tree = await run("get_node", { nodeId: root.id, depth: 2 });
  assert.deepEqual(tree.children.slice(1).map((r) => r.children.map((t) => t.characters)),
    [["Central", "12"], ["North", "0"], ["South", "No report"]]);
});

test("translation preserves a concurrent edit and changes only the copy", async () => {
  const [out, apply] = await examples("ux-writing", "localization");
  const line = (text) => ({ type: "text", name: text, text });
  const [source, title] = await build(frame("Returns", [line("Items"), line("Back")]));
  const dir = mkdtempSync(join(tmpdir(), "skill-copy-"));
  try {
    assert.equal(out.path, apply.path);
    out.nodeId = apply.nodeId = source;
    out.path = apply.path = join(dir, "returns-id.json");
    await run("sync_copy", out);
    const file = JSON.parse(readFileSync(out.path, "utf8"));
    file.texts[0].text = "Barang";
    file.texts[1].text = "Kembali";
    writeFileSync(out.path, JSON.stringify(file));
    await run("update_nodes", { updates: [{ nodeId: title, props: { text: "Products" } }] });
    const result = await run("sync_copy", apply);
    assert.equal(result.conflicts[0].inFigma, "Products");
    assert.equal(result.changed, 1);
    const values = async (nodeId) => (await run("get_node", { nodeId })).children.map((n) => n.characters);
    assert.deepEqual(await values(source), ["Products", "Back"]);
    assert.deepEqual(await values(result.copy.id), ["Products", "Kembali"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
