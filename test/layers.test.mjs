// Arranging layers and components: edit_layers, create_component_set, the grid
// layout, fill_from_data, and the newer check_design rules.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, imageOf, jsonOf, loadFonts, makePng, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";
import { PROTOCOL_VERSION } from "../dist/protocol.js";

const PORT = testPort(3909);
let server;
let plugin;
let figma;
const dir = mkdtempSync(join(tmpdir(), "bridge-layers-"));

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
  writeFileSync(join(dir, "dot.png"), makePng(4, 4));
  writeFileSync(join(dir, "copy.csv"), "id,text\n#9:98,Hello\n");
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

  // Missing IDs are caught before deleting anything.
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

test("create_component_set validates variant properties before conversion", async () => {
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

test("create_component_set catches a missing layer before converting the frame", async () => {
  const frame = await build({ type: "frame", name: "Chip", children: [{ type: "text", name: "Label", text: "x" }] });
  const properties = [{ name: "Label", type: "text", layer: "Label" }, { name: "Icon", type: "boolean", layer: "Nope" }];
  await fails("create_component_set", { name: "Changed", variants: [{ nodeId: frame.id }], properties }, /no layer named "Nope"[\s\S]*skipped automatic undo/i);
  assert.deepEqual([figma.currentPage.children.map((n) => [n.type, n.name]), frame.removed], [[["FRAME", "Chip"]], false]);
});

for (const issue of ["default", "options", "type", "axis", "font", "same source", "blank", "boolean", "missing main"]) {
  test("component preflight leaves original frames retryable after invalid " + issue, async () => {
    const icon = figma.createComponent();
    icon.name = "Icon";
    const make = (name) => build({ type: "frame", name, children: [
      { type: "text", name: "Caption", text: "x" }, { type: "instance", name: "Glyph", component: icon.id },
    ] });
    const a = await make("A");
    const b = await make("B");
    const variants = [{ nodeId: a.id, props: { State: "1" } }, { nodeId: b.id, props: { State: "2" } }];
    const label = { name: "Label", type: "text", layer: "Caption" };
    const swap = { name: "Icon", type: "swap", layer: "Glyph", default: icon.id, options: [icon.id] };
    const properties = [label, { ...swap }];
    const load = figma.loadFontAsync;
    if (issue === "default") properties[1].default = "Missing";
    if (issue === "blank") properties[1].name = "  ";
    if (issue === "boolean") properties[1].default = false;
    if (issue === "missing main") {
      delete properties[1].default;
      a.children[1].getMainComponentAsync = async () => null;
    }
    if (issue === "options") properties[1].options = [icon.id, "Missing"];
    if (issue === "type") properties[1].name = "Label";
    if (issue === "axis") properties[1].name = "State";
    if (issue === "same source") variants[1].nodeId = a.id;
    if (issue === "font") figma.loadFontAsync = async () => { throw new Error("font unavailable"); };
    const before = figma._test.undoDepth();
    const undos = figma._test.stats.undos;
    const convert = figma.createComponentFromNode;
    let conversions = 0;
    figma.createComponentFromNode = (source) => { conversions++; return convert(source); };
    try {
      const pattern = { default: /properties\[1\]\.default/, options: /properties\[1\]\.options\[1\]/,
        blank: /must not be blank/, boolean: /expected a component name/, "missing main": /no main component/i,
        type: /Label.*text property/, axis: /State.*variant property/, font: /font unavailable/, "same source": /duplicate variant layer/ };
      await fails("create_component_set", { variants, properties }, pattern[issue]);
      assert.equal(conversions, 0);
      assert.equal(figma._test.undoDepth(), before);
      assert.equal(figma._test.stats.undos, undos);
      assert.equal(await node(a.id), a);
      assert.equal(await node(b.id), b);
      assert.deepEqual([a.type, b.type, a.name, b.name], ["FRAME", "FRAME", "A", "B"]);
    } finally {
      figma.loadFontAsync = load;
      figma.createComponentFromNode = convert;
    }
    variants[1].nodeId = b.id;
    const result = await run("create_component_set", { variants, properties: [label, swap] });
    assert.equal(result.variants.length, 2);
    assert.equal(result.properties[1].default, icon.id);
  });
}

test("existing property types are checked before converting another variant", async () => {
  const a = await build({ type: "frame", name: "A", children: [box("Dot")] });
  const b = await build({ type: "frame", name: "B", children: [box("Dot")] });
  const result = await run("create_component_set", {
    variants: [{ nodeId: a.id, props: { Kind: "1" } }, { nodeId: b.id, props: { Kind: "2" } }],
    properties: [{ name: "Label", type: "boolean", layer: "Dot" }],
  });
  const extra = await build({ type: "frame", name: "C", children: [{ type: "text", name: "Title", text: "x" }] });
  await fails("create_component_set", {
    componentId: result.component.id, variants: [{ nodeId: extra.id, props: { Kind: "3" } }],
    properties: [{ name: "Label", type: "text", layer: "Title" }],
  }, /Label.*boolean property/);
  assert.equal(await node(extra.id), extra);
  assert.equal((await node(result.component.id)).children.length, 2);
});

for (const stage of ["second conversion", "combine", "property creation"]) {
  test("component failure reports the new IDs and closes the partial step after " + stage, async () => {
    const a = await build({ type: "frame", name: "A", children: [box("Dot")] });
    const b = await build({ type: "frame", name: "B", children: [box("Dot")] });
    const variants = [{ nodeId: a.id, props: { Kind: "1" } }, { nodeId: b.id, props: { Kind: "2" } }];
    const convert = figma.createComponentFromNode;
    const combine = figma.combineAsVariants;
    const converted = [];
    let user, owner;
    const refuse = () => {
      user = figma.createEllipse();
      user.name = "Manual addition";
      if (stage === "combine") figma.commitUndo();
      throw new Error("native refused");
    };
    figma.createComponentFromNode = (source) => {
      if (stage === "second conversion" && converted.length) refuse();
      const result = convert(source);
      converted.push(result);
      return result;
    };
    figma.combineAsVariants = (...args) => {
      if (stage === "combine") refuse();
      owner = combine(...args);
      const add = owner.addComponentProperty.bind(owner);
      owner.addComponentProperty = (...values) => { add(...values); refuse(); };
      return owner;
    };
    const undos = figma._test.stats.undos;
    const reply = await server.call("create_component_set", { variants, properties: [{ name: "Show", type: "boolean", layer: "Dot" }] });
    assert.equal(reply.isError, true);
    assert.match(textOf(reply), /native refused[\s\S]*skipped automatic undo.*partial changes/i);
    assert.equal(converted.length, stage === "second conversion" ? 1 : 2);
    converted.forEach((item, i) => assert.ok(textOf(reply).includes(variants[i].nodeId + " -> " + item.id), textOf(reply)));
    if (owner) assert.ok(textOf(reply).includes("set " + owner.id));
    assert.equal(user.removed, false);
    assert.equal(figma._test.stats.undos, undos);
    // A later manual undo must only remove the newly added layer.
    const later = figma.createRectangle();
    figma.commitUndo();
    figma.triggerUndo();
    assert.equal(later.removed, true);
    assert.equal(user.removed, false);
    assert.ok(converted.every((n) => !n.removed));
  });
}

for (const refuse of [false, true]) {
  test("component IDs survive cancellation after a reply, final commit refused = " + refuse, async () => {
    const frame = figma.createFrame();
    const sourceId = frame.id;
    const commit = figma.commitUndo;
    figma.commitUndo = () => {
      if (refuse && figma.currentPage.children[0]?.type === "COMPONENT") throw new Error("commit refused");
      commit();
    };
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const result = await server.call("create_component_set", { variants: [{ nodeId: sourceId }] });
    const component = figma.currentPage.children[0];
    assert.equal(component.type, "COMPONENT");
    const mapping = sourceId + " -> " + component.id;
    if (refuse) {
      assert.equal(result.isError, true);
      assert.match(textOf(result), /commit refused/);
      assert.ok(textOf(result).includes(mapping));
    } else assert.equal(result.isError, undefined, textOf(result));
    const { id } = await sent;
    await figma.ui.onmessage({ type: "cancel", id });
    const { lastCancellation } = await run("get_status");
    assert.equal(lastCancellation.id, id);
    assert.equal(lastCancellation.outcome, refuse ? "unconfirmed" : "committed");
    assert.ok(lastCancellation.hint.includes(mapping));
    assert.equal(figma._test.stats.undos, 0);
  });
}

test("a component result inspection failure reports the committed conversion IDs", async () => {
  const frame = await build(box("Source"));
  const sourceId = frame.id;
  const commit = figma.commitUndo;
  const undos = figma._test.stats.undos;
  let converted;
  figma.commitUndo = () => {
    commit();
    const layer = figma.currentPage.children[0];
    if (layer?.type === "COMPONENT") {
      converted = layer.id;
      Object.defineProperty(layer, "removed", {
        configurable: true, get() { throw new Error("inspection unavailable"); },
      });
    }
  };
  try {
    const reply = await server.call("create_component_set", { variants: [{ nodeId: sourceId }] });
    assert.equal(reply.isError, true);
    assert.match(textOf(reply), /committed[\s\S]*inspection unavailable/i);
    assert.ok(textOf(reply).includes(sourceId + " -> " + converted));
    assert.equal(figma._test.stats.undos, undos);
  } finally {
    figma.commitUndo = commit;
    delete figma.currentPage.children[0].removed;
  }
});

for (const [label, interfere, pattern] of [
  ["Figma refuses a later move", (_, last) => { last.appendChild = () => { throw new Error("native failure"); }; }, /native failure[\s\S]*undo marker disappeared/],
  // Only the user can do this: the batch itself was followed before it started.
  ["the user deletes a later layer in the meantime", (second, last) => {
    const lookup = figma.getNodeByIdAsync.bind(figma);
    let left = 0;
    figma.getNodeByIdAsync = async (id) => {
      const found = await lookup(id);
      // The third time is the turn of the first operation, after the checks.
      if (id === last.id && ++left === 3) figma._test.setup(() => second.remove());
      return found;
    };
    return () => { figma.getNodeByIdAsync = lookup; };
  }, /operations\[1\][\s\S]*removed[\s\S]*undo marker disappeared/],
]) {
  test("edit_layers opens the write phase before the first change and rolls back when " + label, async () => {
    const oldParent = figma.createFrame(), first = figma.createFrame(), second = figma.createFrame(), last = figma.createFrame();
    oldParent.appendChild(first);
    figma.commitUndo();
    const { commits, undos } = figma._test.stats;
    const append = last.appendChild.bind(last);
    const restore = interfere(second, last);
    let moves = 0;
    if (Object.hasOwn(last, "appendChild")) {
      const refuse = last.appendChild;
      last.appendChild = (node) => (moves++ ? refuse() : append(node));
    }
    try {
      await fails("edit_layers", { operations: [
        { action: "move", nodeId: first.id, parentId: last.id },
        { action: "move", nodeId: second.id, parentId: last.id },
      ] }, pattern);
    } finally {
      restore?.();
      delete last.appendChild;
    }
    assert.equal(figma._test.stats.undos, undos + 1);
    assert.equal(figma._test.stats.commits, commits + 2);
    assert.deepEqual([first.parent, last.children.length], [oldParent, 0]);
  });
}

// Each second operation is impossible because of the first. Nothing may be
// written, committed or undone, so the user's own unfinished edit stays.
for (const [label, operations, pattern] of [
  ["a move into the layer it just received", (n) => [{ action: "move", nodeId: n.child.id, parentId: n.other.id }, { action: "move", nodeId: n.other.id, parentId: n.child.id }], /operations\[1\]\.parentId.*inside the layer that is being moved/],
  ["a move next to a layer inside itself", (n) => [{ action: "move", nodeId: n.other.id, parentId: n.child.id }, { action: "move", nodeId: n.parent.id, before: n.other.id }], /operations\[1\]\.before.*inside the layer that is being moved/],
  ["a move next to itself", (n) => [{ action: "copy", nodeId: n.child.id }, { action: "move", nodeId: n.child.id, after: n.child.id }], /operations\[1\]\.after.*the layer itself/],
  ["a layer inside one deleted earlier", (n) => [{ action: "delete", nodeId: n.parent.id }, { action: "delete", nodeId: n.child.id }], /operations\[1\]\.nodeId.*removed by an earlier operation/],
  ["a layer deleted earlier", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "delete", nodeId: n.child.id }], /operations\[1\]\.nodeId.*removed by an earlier operation/],
  ["a move of a layer deleted earlier", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "move", nodeId: n.child.id, x: 5 }], /operations\[1\]\.nodeId.*removed by an earlier operation/],
  ["a layer moved into one deleted later", (n) => [{ action: "move", nodeId: n.other.id, parentId: n.child.id }, { action: "delete", nodeId: n.parent.id }, { action: "copy", nodeId: n.other.id }], /operations\[2\]\.nodeId.*removed by an earlier operation/],
  ["a move into a deleted parent", (n) => [{ action: "delete", nodeId: n.parent.id }, { action: "move", nodeId: n.other.id, parentId: n.child.id }], /operations\[1\]\.parentId.*removed by an earlier operation/],
  ["a move next to a deleted layer", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "move", nodeId: n.other.id, before: n.child.id }], /operations\[1\]\.before.*removed by an earlier operation/],
  ["a position inside auto layout", (n) => [{ action: "move", nodeId: n.child.id, parentId: n.row.id }, { action: "move", nodeId: n.child.id, x: 5 }], /operations\[1\].*auto layout/],
  ["a move into an instance", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "move", nodeId: n.other.id, parentId: n.instance.id }], /operations\[1\]\.parentId.*inside an instance/],
  ["deleting a component that is still in use", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "delete", nodeId: n.component.id }], /operations\[1\].*1 instance/],
  ["a component moved into a layer deleted later", (n) => [{ action: "move", nodeId: n.component.id, parentId: n.other.id }, { action: "delete", nodeId: n.other.id }], /operations\[1\].*1 instance/],
  ["a component in a layer moved into one deleted later", (n) => [{ action: "move", nodeId: n.component.id, parentId: n.child.id }, { action: "move", nodeId: n.parent.id, parentId: n.other.id }, { action: "delete", nodeId: n.other.id }], /operations\[2\].*1 instance/],
  ["an instance saved from the layer that holds its component", (n) => { n.other.appendChild(n.component); n.other.appendChild(n.instance); figma.commitUndo(); return [{ action: "move", nodeId: n.instance.id, parentId: n.row.id }, { action: "delete", nodeId: n.other.id }]; }, /operations\[1\].*1 instance/],
  ["a copy that would stay inside an instance", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "copy", nodeId: n.instance.children[0].id }], /operations\[1\].*inside the instance.*Pass parentId, before or after/],
  ["a page as a neighbour", (n) => [{ action: "delete", nodeId: n.child.id }, { action: "move", nodeId: n.other.id, before: figma.currentPage.id }], /operations\[1\]\.before.*is a page/],
]) {
  test("edit_layers finds a mistake before it changes anything: " + label, async () => {
    const [parent, child, other, row] = ["Parent", "Child", "Other", "Row"].map((name) => Object.assign(figma.createFrame(), { name }));
    parent.appendChild(child);
    row.layoutMode = "HORIZONTAL";
    const component = figma.createComponent();
    component.appendChild(figma.createRectangle());
    const instance = component.createInstance();
    figma.commitUndo();
    other.name = "Typed by the user just now";
    const batch = operations({ parent, child, other, row, component, instance });
    const { commits, undos } = figma._test.stats;
    const tree = () => JSON.stringify(figma.currentPage.children.map(function walk(n) { return [n.id, n.name, n.x, ...(n.children ?? []).map(walk)]; }));
    const before = tree();
    const lookup = figma.getNodeByIdAsync;
    try {
      // Figma does not promise the same object for the same node every time.
      for (const get of [lookup, async (id) => new Proxy(await lookup.call(figma, id), {
        get: (target, key) => { const value = target[key]; return typeof value === "function" ? value.bind(target) : value; },
      })]) {
        figma.getNodeByIdAsync = get;
        const reply = await server.call("edit_layers", { operations: batch });
        assert.equal(reply.isError, true);
        assert.match(textOf(reply), pattern);
        assert.match(textOf(reply), /write phase did not start/);
        assert.equal(tree(), before);
        assert.deepEqual([figma._test.stats.commits, figma._test.stats.undos], [commits, undos]);
      }
    } finally {
      figma.getNodeByIdAsync = lookup;
    }
  });
}

test("edit_layers accepts what an earlier operation makes possible", async () => {
  const row = await build(box("Row", { layout: "horizontal", children: [box("inside")] }));
  const [inside] = row.children;
  const component = figma.createComponent();
  const instance = component.createInstance();
  await run("edit_layers", { operations: [
    { action: "move", nodeId: inside.id, parentId: figma.currentPage.id },
    { action: "move", nodeId: inside.id, x: 70, y: 80 },
    { action: "delete", nodeId: row.id },
    { action: "delete", nodeId: instance.id },
    { action: "delete", nodeId: component.id },
  ] });
  assert.deepEqual([inside.x, inside.y, row.removed, instance.removed, component.removed], [70, 80, true, true, true]);
});

for (const [label, operations] of [
  ["its component was moved out", (n) => [{ action: "move", nodeId: n.component.id, parentId: n.other.id }]],
  ["its component was moved out inside another layer", (n) => { n.inner.appendChild(n.component); return [{ action: "move", nodeId: n.inner.id, parentId: n.other.id }]; }],
  ["the instance was moved in", (n) => [{ action: "move", nodeId: n.instance.id, parentId: n.frame.id }]],
  ["the component was already deleted on purpose", (n) => [{ action: "delete", nodeId: n.component.id, evenIfUsed: true }]],
]) {
  test("edit_layers deletes a layer once " + label, async () => {
    const [frame, inner, other] = [figma.createFrame(), figma.createFrame(), figma.createFrame()];
    const component = figma.createComponent();
    const instance = component.createInstance();
    frame.appendChild(inner);
    frame.appendChild(component);
    const before = operations({ frame, inner, other, component, instance });
    figma.commitUndo();
    const { undos } = figma._test.stats;
    await run("edit_layers", { operations: [...before, { action: "delete", nodeId: frame.id }] });
    assert.deepEqual([frame.removed, figma._test.stats.undos], [true, undos]);
    if (before[0].action === "move" && before[0].nodeId !== instance.id) assert.deepEqual([component.removed, instance.removed], [false, false]);
  });
}

test("edit_layers applies each operation to the result of the ones before it", async () => {
  const root = await build(box("Root", { children: [box("a"), box("b"), box("c")] }));
  const other = await build(box("Other"));
  const [a, b, c] = root.children;
  await run("edit_layers", { operations: [
    { action: "move", nodeId: a.id, parentId: other.id },
    { action: "move", nodeId: b.id, before: a.id },
    { action: "copy", nodeId: c.id, after: a.id, name: "d" },
    { action: "delete", nodeId: root.id },
  ] });
  assert.deepEqual([names(other), root.removed, a.removed], ["bad", true, false]);
});

for (const [label, command, args] of [
  ["a later source", "edit_layers", (id) => ({ operations: [
    { action: "move", nodeId: id, x: 100 }, { action: "delete", nodeId: "9:99" },
  ] })],
  ["a later destination", "edit_layers", (id) => ({ operations: [
    { action: "move", nodeId: id, x: 100 }, { action: "copy", nodeId: id, before: "9:99" },
  ] })],
  ["a later screen", "link_prototype", (id) => ({ links: [
    { from: id, action: "back" }, { from: id, to: "9:99" },
  ] })],
  ["the flow start", "link_prototype", (id) => ({ links: [{ from: id, action: "back" }], startAt: "9:99" })],
]) {
  test(command + " checks " + label + " before writing a batch", async () => {
    const target = figma.createFrame();
    figma.commitUndo();
    const { undos, commits } = figma._test.stats;
    const lookup = figma.getNodeByIdAsync.bind(figma);
    let manual, state;
    figma.getNodeByIdAsync = (id) => {
      if (id === "9:99") {
        state = [target.x, target.reactions.length];
        manual = figma.createEllipse();
      }
      return lookup(id);
    };
    await fails(command, args(target.id), /9:99/);
    assert.deepEqual(state, [0, 0]);
    assert.equal(manual.removed, false);
    assert.equal(figma._test.stats.undos, undos);
    assert.equal(figma._test.stats.commits, commits);
  });
}

test("a deadline reached inside a synchronous lookup prevents entering the write phase", async () => {
  await plugin.close();
  figma = createMockFigma();
  let elapsed = 0;
  class Clock extends Date { static now() { return Date.now() + elapsed; } }
  plugin = await connectPlugin({ port: PORT, figma, clock: Clock });
  const target = figma.createFrame();
  target.name = "Manual";
  const { commits, undos } = figma._test.stats;
  const lookup = figma.getNodeByIdAsync.bind(figma);
  figma.getNodeByIdAsync = (id) => {
    if (id === target.id) elapsed = 600000;
    return lookup(id);
  };
  await fails("update_nodes", { updates: [{ nodeId: target.id, props: { name: "agent" } }] }, /did not finish/i);
  assert.equal(target.name, "Manual");
  assert.equal(figma._test.stats.commits, commits);
  assert.equal(figma._test.stats.undos, undos);
});

test("a fix with no actionable issue does not commit the user's open step", async () => {
  const frame = figma.createFrame();
  const { commits } = figma._test.stats;
  assert.equal((await run("fix_design", { nodeId: frame.id, rules: ["text-overflow"] })).fixed, 0);
  assert.equal(figma._test.stats.commits, commits);
});

const extraTargets = (id) => ({
  place_image: { path: join(dir, "dot.png"), parentId: id },
  sync_copy: { action: "apply", path: join(dir, "copy.csv"), nodeId: id, copyName: "Copy" },
  build_design: { parentId: id, spec: { type: "frame", name: "agent" } },
  link_prototype: { links: [{ from: id, action: "back" }] },
  fill_from_data: { nodeId: id, records: [{ a: "one" }, { a: "two" }] },
  fix_design: { nodeId: id },
});
for (const command of ["update_nodes", "edit_layers", "create_component_set", ...Object.keys(extraTargets("9:99"))]) {
  test(command + " does not undo a user edit during a failed lookup", async () => {
    const target = figma.createFrame();
    figma.commitUndo();
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = (id) => {
      if (id !== "9:99") return lookup.call(figma, id);
      entered.resolve();
      return gate.promise;
    };
    const args = {
      update_nodes: { updates: [{ nodeId: target.id, props: { name: "agent" } }, { nodeId: "9:99", props: { name: "missing" } }] },
      edit_layers: { operations: [{ nodeId: "9:99", action: "delete" }] },
      create_component_set: { variants: [{ nodeId: "9:99" }] },
      ...extraTargets("9:99"),
    };
    const { undos, commits } = figma._test.stats;
    const pending = server.call(command, args[command]);
    try {
      await entered.promise;
      const manual = figma.createRectangle();
      target.name = "User rename";
      gate.resolve(null);
      const reply = await pending;
      assert.equal(reply.isError, true);
      assert.match(textOf(reply), /9:99/);
      assert.equal(manual.removed, false);
      assert.equal(target.name, "User rename");
      assert.equal(figma._test.stats.undos, undos);
      assert.equal(figma._test.stats.commits, commits);
    } finally {
      gate.resolve(null);
      figma.getNodeByIdAsync = lookup;
    }
  });

  test(command + " cancellation during preflight skips undo and cannot resume a late lookup", async () => {
    const target = figma.createFrame();
    figma.commitUndo();
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const lookup = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = (id) => {
      if (id !== target.id) return lookup.call(figma, id);
      entered.resolve();
      return gate.promise;
    };
    const args = {
      update_nodes: { updates: [{ nodeId: target.id, props: { name: "Agent" } }] },
      edit_layers: { operations: [{ nodeId: target.id, action: "delete" }] },
      create_component_set: { variants: [{ nodeId: target.id }] },
      ...extraTargets(target.id),
    };
    const { undos, commits } = figma._test.stats;
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const pending = server.call(command, args[command]);
    try {
      await entered.promise;
      target.name = "Manual";
      const { id } = await sent;
      await figma.ui.onmessage({ type: "cancel", id });
      const reply = textOf(await pending);
      assert.ok(reply.includes("Command ID: " + id));
      const { lastCancellation } = await run("get_status");
      assert.equal(lastCancellation.id, id);
      assert.equal(lastCancellation.undo, "not attempted");
      assert.equal(lastCancellation.outcome, "unconfirmed");
    } finally {
      figma.getNodeByIdAsync = lookup;
      gate.resolve(target);
    }
    await run("get_document_info");
    assert.equal(await node(target.id), target);
    assert.equal(target.name, "Manual");
    assert.equal(target.children.length, 0);
    assert.equal(figma.currentPage.children.length, 1);
    assert.equal(target.reactions.length, 0);
    assert.equal(figma._test.stats.undos, undos);
    assert.equal(figma._test.stats.commits, commits);
  });
}
test("place_image is one undo step, as a new layer and as a fill", async () => {
  const manual = figma.createRectangle();
  const placed = await node((await run("place_image", { path: join(dir, "dot.png") })).node.id);
  assert.equal(placed.removed, false);
  figma.triggerUndo();
  assert.deepEqual([placed.removed, manual.removed], [true, false]);
  const fills = JSON.stringify(manual.fills);
  manual.name = "User rename";
  await run("place_image", { path: join(dir, "dot.png"), nodeId: manual.id });
  assert.equal(manual.fills[0].type, "IMAGE");
  figma.triggerUndo();
  assert.deepEqual([JSON.stringify(manual.fills), manual.name], [fills, "User rename"]);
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

test("fill_from_data rejects blank targets before replaceSiblings can use the selection", async () => {
  const list = await build({ ...cardSpec, children: [...cardSpec.children, ...cardSpec.children] });
  const ids = list.children.map((n) => n.id);
  figma.currentPage.selection = [list.children[0]];
  const depth = figma._test.undoDepth();
  for (const nodeId of ["", "  \t ", undefined]) {
    const params = { nodeId, records: [{ title: "Changed" }], replaceSiblings: true };
    await fails("fill_from_data", params, /nodeId/);
    // Also exercise the plugin boundary without the MCP input schema.
    const send = figma.ui.postMessage;
    let reply;
    try {
      figma.ui.postMessage = (msg) => {
        if (msg.payload.type === "ready") return figma.ui.onmessage({ type: "start", id: msg.payload.id, budgetMs: 5000 });
        reply = msg.payload;
      };
      await figma.ui.onmessage({
        type: "command", command: "fill_from_data", id: "blank", params,
        protocolVersion: PROTOCOL_VERSION, budgetMs: 5000,
      });
    } finally {
      figma.ui.postMessage = send;
    }
    assert.equal(reply.ok, false);
    assert.match(reply.error, /nodeId/);
    assert.deepEqual(list.children.map((n) => n.id), ids);
    assert.equal(list.children[0].children[0].characters, "Nama");
    assert.equal(figma._test.undoDepth(), depth);
  }
});

test("replaceSiblings allows references wholly within the deletion set but protects the template", async () => {
  const list = await build(cardSpec);
  const [template] = list.children;
  const rows = [figma.createFrame(), figma.createFrame()];
  for (const row of rows) { row.name = template.name; list.appendChild(row); }
  const component = figma.createComponent();
  rows[0].appendChild(component);
  rows[1].appendChild(component.createInstance());
  const retained = component.createInstance();
  template.appendChild(retained);
  figma.commitUndo();
  const args = { nodeId: template.id, records: [{ title: "Only" }], replaceSiblings: true };
  await fails("fill_from_data", args, /still has 1 instance/);
  assert.equal(list.children.length, 3);
  retained.remove();
  assert.equal((await run("fill_from_data", args)).removed, 2);
  assert.equal(list.children.length, 1);
});

test("fill_from_data checks all matching siblings for components still used elsewhere", async () => {
  const list = await build(cardSpec);
  const [template] = list.children;
  const spare = figma.createFrame();
  const protectedRow = figma.createFrame();
  spare.name = protectedRow.name = template.name;
  list.appendChild(spare);
  list.appendChild(protectedRow);
  const component = figma.createComponent();
  component.name = "Used Button";
  protectedRow.appendChild(component);
  const instance = component.createInstance();
  const page = figma.createPage();
  page.appendChild(instance);
  figma.commitUndo();
  const depth = figma._test.undoDepth();
  const args = { nodeId: template.id, records: [{ title: "A" }, { title: "B" }], replaceSiblings: true };
  await fails("fill_from_data", args, /replaceSiblings.*Used Button.*1 instance/);
  assert.deepEqual(list.children.map((n) => n.id), [template.id, spare.id, protectedRow.id]);
  assert.equal(template.children[0].characters, "Nama");
  assert.equal(await instance.getMainComponentAsync(), component);
  assert.equal(figma._test.undoDepth(), depth);
  instance.remove();
  assert.equal((await run("fill_from_data", args)).removed, 2, "unused siblings can still be replaced");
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
  card.opacity = 0.5;
  const { commits, undos } = figma._test.stats;
  await fails("fill_from_data", { nodeId: card.id, records: [{ foo: 1 }, { foo: 2 }] }, /No column matches a layer of "Card".*foo.*Title[\s\S]*write phase did not start/);
  assert.deepEqual([list.children.length, card.opacity], [1, 0.5]);
  assert.deepEqual([figma._test.stats.commits, figma._test.stats.undos], [commits, undos], "the user's edit is left alone");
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
