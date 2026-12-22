// Arranging layers and components: edit_layers, create_component_set, the grid
// layout, fill_from_data, and the newer check_design rules.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, imageOf, jsonOf, loadFonts, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3909);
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
const names = (parent) => parent.children.map((child) => child.name).join("");
const box = (name, extra = {}) => ({ type: "frame", name, width: 20, height: 20, ...extra });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bridge-layers-"));
  server = await startServer({ port: PORT });
});
after(async () => {
  await plugin?.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await plugin?.close();
  figma = createMockFigma();
  await loadFonts(figma);
  plugin = await connectPlugin({ port: PORT, figma });
});

test("edit_layers reorders inside a parent, forwards and backwards", async () => {
  const row = await build({ type: "frame", layout: "horizontal", children: [box("A"), box("B"), box("C"), box("D")] });
  const [a, b, c, d] = row.children.map((n) => n.id);
  const move = (op) => run("edit_layers", { operations: [{ action: "move", ...op }] });
  await move({ nodeId: a, index: 2 });
  assert.equal(names(row), "BCAD", "the index counts after the move");
  await move({ nodeId: d, index: 0 });
  assert.equal(names(row), "DBCA");
  await move({ nodeId: d, before: a });
  assert.equal(names(row), "BCDA");
  await move({ nodeId: a, after: b });
  assert.equal(names(row), "BACD");
  assert.equal((await move({ nodeId: c, index: 99 })).done[0].index, 3);
  assert.equal(names(row), "BADC");
});

test("edit_layers copies, moves and deletes in one undo step", async () => {
  const list = await build({ type: "frame", name: "List", gap: 4, children: [box("Row"), box("Old")] });
  const [row, old] = list.children.map((n) => n.id);
  const depth = figma._test.undoDepth();
  const result = await run("edit_layers", {
    operations: [
      { action: "copy", nodeId: row, count: 2, name: "Row copy" },
      { action: "delete", nodeId: old },
    ],
  });
  assert.equal(figma._test.undoDepth(), depth + 1);
  assert.deepEqual(list.children.map((n) => n.name), ["Row", "Row copy", "Row copy"]);
  assert.deepEqual(result.done[0].copies, list.children.slice(1).map((n) => n.id));
  assert.equal(await node(old), null);

  // One bad operation undoes the ones before it.
  await fails("edit_layers", { operations: [{ action: "delete", nodeId: row }, { action: "move", nodeId: "99:99", index: 0 }] }, /operations\[1\]\.nodeId.*99:99/);
  assert.equal(list.children.length, 3);
  await fails("edit_layers", { operations: [{ action: "move", nodeId: list.id, parentId: row }] }, /inside the layer that is being moved/);
  await fails("edit_layers", { operations: [{ action: "move", nodeId: row, x: 10 }] }, /auto layout/);
});

test("edit_layers protects components in use and layers inside instances", async () => {
  const chip = await build({ type: "component", name: "Chip", padding: 4, children: [{ type: "text", name: "Label", text: "Chip" }] });
  const page = await build({ type: "frame", name: "Page", children: [{ type: "instance", component: "Chip" }] });
  const [instance] = page.children;
  await fails("edit_layers", { operations: [{ action: "delete", nodeId: chip.id }] }, /"Chip" still has 1 instance.*replace_usages/);
  await fails("edit_layers", { operations: [{ action: "delete", nodeId: instance.children[0].id }] }, /inside the instance "Chip"/);
  await run("edit_layers", { operations: [{ action: "delete", nodeId: chip.id, evenIfUsed: true }] });
  assert.equal(await node(chip.id), null);
});

test("edit_layers gives copies the colors of the mode they land in", async () => {
  await run("define_tokens", { collections: [{ name: "Theme", modes: ["Light", "Dark"], variables: { bg: { Light: "#FFFFFF", Dark: "#000000" } } }] });
  const [theme] = await figma.variables.getLocalVariableCollectionsAsync();
  const dark = await build({ type: "frame", name: "Dark", children: [box("Card", { fill: { variable: "bg" } })] });
  dark.setExplicitVariableModeForCollection(theme, theme.modes[1].modeId);
  const light = await build({ type: "frame", name: "Light", width: 100, height: 100 });
  assert.equal(dark.children[0].fills[0].color.r, 0);
  await run("edit_layers", { operations: [{ action: "copy", nodeId: dark.children[0].id, parentId: light.id }] });
  assert.equal(light.children[0].fills[0].color.r, 1);
});

test("build_design lays out a grid with spans", async () => {
  const grid = await build({
    type: "frame",
    name: "Grid",
    layout: "grid",
    columns: 3,
    gap: 10,
    width: 320,
    children: [
      box("Wide", { columnSpan: 2, width: "fill", height: 40 }),
      box("B", { width: "fill", height: 40 }),
      box("C", { width: "fill", height: 30 }),
    ],
  });
  assert.deepEqual(grid.children.map((n) => [n.x, n.y, n.width]), [
    [0, 0, 210],
    [220, 0, 100],
    [0, 50, 100],
  ]);
  assert.equal(grid.height, 80);
  assert.equal(grid.gridItemsPositioning, "ROW_AUTO_FLOW", "later children keep flowing");
  const read = await run("get_node", { nodeId: grid.id, depth: 0 });
  assert.deepEqual([read.layoutMode, read.gridColumns, read.gridColumnGap], ["GRID", ["FLEX", "FLEX", "FLEX"], 10]);
});

test("a grid wraps items whose span does not fit, and supports fixed columns and row spans", async () => {
  const grid = await build({
    type: "frame",
    layout: "grid",
    columns: [200, "fill"],
    gap: 0,
    width: 500,
    children: [
      box("Side", { rowSpan: 2, width: "fill", height: 20 }),
      box("A", { width: "fill" }),
      box("B", { width: "fill" }),
      box("Full", { columnSpan: 2, width: "fill" }),
    ],
  });
  assert.deepEqual(grid.children.map((n) => [n.name, n.x, n.width]), [
    ["Side", 0, 200],
    ["A", 200, 300],
    ["B", 200, 300],
    ["Full", 0, 500],
  ]);
  assert.deepEqual(grid.children.map((n) => n.gridRowAnchorIndex), [0, 0, 1, 2]);
});

test("grid mistakes are explained", async () => {
  const grid = (extra, child = {}) => ({ spec: { type: "frame", layout: "grid", ...extra, children: [box("A", child)] } });
  await fails("build_design", grid({}), /needs "columns"/);
  await fails("build_design", grid({ columns: 2 }, { columnSpan: 3 }), /spec\.children\[0\]\.columnSpan.*2 columns/);
  await fails("build_design", grid({ columns: 2, align: "center" }), /spec\.align.*grid/);
  await fails("build_design", { spec: { type: "frame", columns: 2 } }, /spec\.columns.*only applies to layout "grid"/);
  await fails("build_design", { spec: { type: "frame", children: [box("A", { columnSpan: 2 })] } }, /only applies inside a parent with layout "grid"/);
});

test("update_nodes turns a list into a grid", async () => {
  const list = await build({ type: "frame", width: 210, children: ["A", "B", "C"].map((name) => box(name)) });
  await run("update_nodes", { updates: [{ nodeId: list.id, props: { layout: "grid", columns: 2, gap: 10 } }] });
  assert.deepEqual(list.children.map((n) => [n.x, n.y]), [[0, 0], [110, 0], [0, 30]]);
  const size = () => [list.width, list.height, list.layoutSizingHorizontal, list.layoutSizingVertical];
  assert.deepEqual(size(), [210, 50, "FIXED", "HUG"], "still hugs its height");
  await run("update_nodes", { updates: [{ nodeId: list.id, props: { layout: "vertical", gap: 0 } }] });
  assert.deepEqual(size(), [210, 60, "FIXED", "HUG"]);
});

test("create_component_set combines variants and connects properties", async () => {
  const button = (name, fill) => ({ type: "frame", name, padding: [8, 16], gap: 4, layout: "horizontal", fill, children: [{ type: "text", name: "Label", text: "Button" }, box("Icon")] });
  const ids = [];
  for (const [name, fill] of [["a", "#0969DA"], ["b", "#0550AE"]]) ids.push((await build(button(name, fill))).id);
  const args = {
    name: "Button",
    description: "Main action",
    variants: [
      { nodeId: ids[0], props: { Kind: "Primary", State: "Default" } },
      { nodeId: ids[1], props: { State: "Hover", Kind: "Primary" } },
    ],
    properties: [
      { name: "Label", type: "text", layer: "Label" },
      { name: "Show icon", type: "boolean", layer: "Icon", default: false },
    ],
    screenshot: true,
  };
  const depth = figma._test.undoDepth();
  const response = await server.call("create_component_set", args);
  assert.ok(imageOf(response), textOf(response));
  const result = jsonOf(response);
  assert.equal(figma._test.undoDepth(), depth + 3, "Figma ends a step at each of the two properties");
  assert.deepEqual(result.variants.map((v) => v.name), ["Kind=Primary, State=Default", "Kind=Primary, State=Hover"], "same order of properties");

  const page = await build({ type: "frame", children: [{ type: "instance", component: "Button", variant: { State: "Hover" }, props: { Label: "Simpan", "Show icon": true } }] });
  const [instance] = page.children;
  assert.equal(instance.findOne((n) => n.name === "Label").characters, "Simpan");
  assert.equal(instance.findOne((n) => n.name === "Icon").visible, true);
  assert.equal((await instance.getMainComponentAsync()).name, "Kind=Primary, State=Hover");

  // Another variant for the set that exists now.
  const third = await build(button("c", "#94A3B8"));
  const extended = await run("create_component_set", { componentId: "Button", variants: [{ nodeId: third.id, props: { Kind: "Primary", State: "Disabled" } }] });
  assert.equal(extended.status, "updated");
  assert.equal(extended.variants.length, 3);
});

test("create_component_set explains mistakes and undoes everything", async () => {
  const a = await build(box("A"));
  const b = await build(box("B"));
  const variants = (one, two) => ({ variants: [{ nodeId: a.id, props: one }, { nodeId: b.id, props: two }] });
  await fails("create_component_set", variants({ S: "1" }, { S: "1" }), /variants\[1\]\.props.*S=1 is already variants\[0\]/);
  await fails("create_component_set", variants({ S: "1" }, { T: "1" }), /same properties \(S\)/);
  await fails("create_component_set", { ...variants({ S: "1" }, { S: "2" }), properties: [{ name: "L", type: "text", layer: "Label" }] }, /properties\[0\]\.layer: no text layer named "Label"/);
  assert.deepEqual(figma.currentPage.children.map((n) => [n.type, n.name]), [["FRAME", "A"], ["FRAME", "B"]]);
  assert.equal(await node(a.id), a);
});

const cardSpec = {
  type: "frame",
  name: "Cards",
  gap: 8,
  children: [
    {
      type: "frame",
      name: "Card",
      padding: 8,
      children: [
        { type: "text", name: "Title", text: "Nama" },
        { type: "text", name: "Meta", text: "Harga {{price}} / {{unit}}" },
        { type: "frame", name: "Promo", width: 10, height: 10 },
      ],
    },
  ],
};

test("create_component_set undoes everything when a later property fails", async () => {
  const frame = await build({ type: "frame", name: "Chip", children: [{ type: "text", name: "Label", text: "x" }] });
  const properties = [{ name: "Label", type: "text", layer: "Label" }, { name: "Icon", type: "boolean", layer: "Nope" }];
  await fails("create_component_set", { name: "Changed", variants: [{ nodeId: frame.id }], properties }, /no layer named "Nope"[\s\S]*All changes made by this call were undone/);
  assert.deepEqual([figma.currentPage.children.map((n) => [n.type, n.name]), frame.removed], [[["FRAME", "Chip"]], false]);
});

test("fill_from_data repeats a card per record", async () => {
  const list = await build(cardSpec);
  const records = [
    { title: "Kopi", price: "18.000", unit: "gelas", promo: true },
    { title: "Teh", price: "9.000", unit: "gelas", promo: false },
  ];
  const result = await run("fill_from_data", { nodeId: list.children[0].id, records: [...records, { ...records[0], title: "Roti", stock: 3 }] });
  assert.equal(result.rows, 3);
  assert.deepEqual(result.unusedColumns, ["stock"]);
  const read = () => list.children.map((card) => [card.children[0].characters, card.children[1].characters, card.children[2].visible]);
  assert.deepEqual(read(), [
    ["Kopi", "Harga 18.000 / gelas", true],
    ["Teh", "Harga 9.000 / gelas", false],
    ["Roti", "Harga 18.000 / gelas", true],
  ]);
  // The placeholders are gone now, so a second run needs layer names; earlier copies go first.
  const again = await run("fill_from_data", { nodeId: list.children[0].id, records: [{ nama: "Susu" }], mapping: { Title: "nama" }, replaceSiblings: true });
  assert.deepEqual([again.rows, again.removed], [1, 2]);
  assert.equal(list.children[0].children[0].characters, "Susu");
});

test("fill_from_data shows or hides text layers for true/false columns", async () => {
  const badge = { type: "frame", name: "Promo", children: [{ type: "text", name: "Promo", text: "Promo" }] };
  const list = await build({
    type: "frame",
    name: "Cards",
    children: [{ type: "frame", name: "Card", children: [{ type: "text", name: "Title", text: "Nama" }, { type: "text", name: "Sold out", text: "Habis" }, badge] }],
  });
  const result = await run("fill_from_data", {
    nodeId: list.children[0].id,
    records: [
      { title: "Kopi", sold_out: false, promo: "true" },
      { title: "true", sold_out: true, promo: "false" },
      { title: "Teh", sold_out: null, promo: "" },
    ],
  });
  assert.equal(result.problems, undefined);
  const read = () => list.children.map(({ children: [title, soldOut, promo] }) => [title.characters, soldOut.characters, soldOut.visible, promo.visible, promo.children[0].characters]);
  assert.deepEqual(read(), [
    ["Kopi", "Habis", false, true, "Promo"],
    ["true", "Habis", true, false, "Promo"],
    ["Teh", "Habis", true, true, "Promo"],
  ]);
});

test("fill_from_data reads CSV files and fills component properties", async () => {
  const row = await build({ type: "component", name: "Row", padding: 4, children: [{ type: "text", name: "Text", text: "Label" }] });
  await run("create_component_set", { componentId: row.id, properties: [{ name: "Label", type: "text", layer: "Text" }] });
  const list = await build({ type: "frame", name: "List", children: [{ type: "instance", component: "Row" }] });
  const path = join(dir, "rows.csv");
  // As Excel saves it where the comma is a decimal mark, with a line break in a cell.
  writeFileSync(path, '\uFEFFlabel;harga\r\n"Kopi; susu";18,5\r\n"Teh ""manis""";9\r\n');
  const result = await run("fill_from_data", { nodeId: list.children[0].id, path });
  assert.deepEqual(result.unusedColumns, ["harga"]);
  assert.deepEqual(list.children.map((n) => n.findOne((c) => c.type === "TEXT").characters), ["Kopi; susu", 'Teh "manis"']);
  assert.ok(list.children.every((n) => n.type === "INSTANCE"));
});

test("fill_from_data explains what does not match", async () => {
  const list = await build(cardSpec);
  const [card] = list.children;
  await fails("fill_from_data", { nodeId: card.id, records: [{ foo: 1 }, { foo: 2 }] }, /No column matches a layer of "Card".*foo.*Title/);
  assert.equal(list.children.length, 1, "copies are rolled back");
  await fails("fill_from_data", { nodeId: card.id, records: [{ a: 1 }], mapping: { Judul: "a" } }, /no layer or property named "Judul"/);
  await fails("fill_from_data", { nodeId: card.id }, /either records or path/);
  await fails("fill_from_data", { nodeId: card.id, path: join(dir, "nope.json") }, /No file at/);
});

test("check_design finds small touch targets and faint controls", async () => {
  const screen = await build({
    type: "frame",
    name: "Phone",
    width: 390,
    height: 300,
    padding: 16,
    gap: 16,
    fill: "#FFFFFF",
    children: [
      { type: "frame", name: "Icon button", width: 20, height: 20, fill: "#0F172A" },
      { type: "frame", name: "Save button", width: 120, height: 36, fill: "#0F172A" },
      { type: "frame", name: "Email input", width: 300, height: 48, fill: "#FFFFFF", stroke: "#E2E8F0" },
      { type: "frame", name: "Card", width: 300, height: 48, stroke: "#E2E8F0" },
    ],
  });
  const { issues } = await run("check_design", { nodeId: screen.id });
  const of = (rule) => issues.filter((i) => i.rule === rule).map((i) => [i.severity, i.path.split(" / ").pop()]);
  assert.deepEqual(of("target-size"), [["warning", "Icon button"], ["info", "Save button"]]);
  assert.deepEqual(of("non-text-contrast"), [["warning", "Email input"]], "a decorative card border is fine");
});

test("find_nodes returns whole texts on request", async () => {
  const long = "Lorem ipsum ".repeat(20).trim();
  const frame = await build({ type: "frame", children: [{ type: "text", text: long }] });
  const find = async (extra) => (await run("find_nodes", { withinNodeId: frame.id, text: "lorem", ...extra })).nodes[0].characters;
  assert.equal((await find({})).length, 81);
  assert.equal(await find({ fullText: true }), long);
});
