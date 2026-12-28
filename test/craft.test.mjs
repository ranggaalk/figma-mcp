// The craft rules of check_design. Every rule has a design that must fire and the near
// misses that must not: a rule that fires on good designs gets good designs "fixed".

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";
import * as fintrack from "./fixtures/fintrack.mjs";
import * as good from "./fixtures/good-screens.mjs";

const PORT = testPort(3921);
const CRAFT = [
  "padding-eaten", "near-alignment", "nested-radius", "grouping", "sibling-mismatch", "icon-size", "small-text",
  "invisible-surface", "focal-point", "uppercase-labels", "duplicate-heading", "mixed-formats",
];
let server;
let plugin;
let figma;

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
  figma._test.setup(() => {
    for (const child of figma.currentPage.children) child.remove();
  });
});

// --------------------------------------------------------------- helpers

const INK = "#171717", MUTED = "#525252", LINE = "#E5E5E5", EDGE = "#737373";
const text = (characters, size = 14, weight = 400, extra = {}) => ({ type: "text", text: characters, size, weight, color: INK, ...extra });
const icon = (width = 16, color = "#404040") => ({ type: "svg", icon: "star", width, color });
const row = (name, children, extra = {}) => ({ type: "frame", name, layout: "horizontal", crossAlign: "center", width: "fill", children, ...extra });
const stack = (name, children, extra = {}) => ({ type: "frame", name, width: "fill", children, ...extra });
const box = (name, width, height, extra = {}) => ({ type: "rect", name, width, height, fill: "#BFBFBF", ...extra });
/** A white frame of 400 px, tall enough for whatever is in it, so that it has no faults of its own. */
const board = (children, extra = {}) => ({ type: "frame", name: "Board", width: 400, padding: 20, gap: 40, fill: "#FFFFFF", children, ...extra });

async function build(spec) {
  const result = await server.call("build_design", { spec });
  assert.ok(!result.isError, textOf(result));
  return jsonOf(result);
}

const check = async (nodeId, extra = {}) => jsonOf(await server.call("check_design", { nodeId, maxIssues: 200, ...extra }));
const node = (built, name) => figma.getNodeByIdAsync(built.nodes.find((n) => n.name === name).id);

/** Craft findings on a design. `change` gets the built layers by name, for what a spec cannot say. */
async function craft(spec, change) {
  const built = await build(spec);
  if (change) {
    const layers = {};
    for (const { id, name } of built.nodes) layers[name] = await figma.getNodeByIdAsync(id);
    figma._test.setup(() => change(layers));
  }
  const report = await check(built.nodes[0].id);
  return report.issues.filter((issue) => CRAFT.includes(issue.rule));
}

async function removeTokens() {
  for (const variable of await figma.variables.getLocalVariablesAsync()) variable.remove();
  for (const collection of await figma.variables.getLocalVariableCollectionsAsync()) collection.remove();
  for (const style of await figma.getLocalTextStylesAsync()) style.remove();
}

const summary = (issues) => issues.map((issue) => `${issue.rule}: ${issue.name}`);
const quiet = async (spec, change) => assert.deepEqual((await craft(spec, change)).map((i) => `${i.rule} ${i.path}: ${i.message}`), []);
const only = async (rule, spec, change) => {
  const issues = await craft(spec, change);
  assert.deepEqual(issues.map((issue) => issue.rule), [rule], JSON.stringify(issues, null, 1));
  return issues[0];
};

// ------------------------------------------------------------------ icons

test("an icon in a tile is measured against the tile, not against what is behind it", async () => {
  const tile = (fill, color, extra = {}) => ({ type: "frame", name: "Tile", layout: "horizontal", align: "center", crossAlign: "center", width: 32, height: 32, radius: 8, ...(fill ? { fill } : {}), children: [icon(16, color)], ...extra });
  const measured = async (spec, change) => {
    const built = await build(board([spec]));
    if (change) figma._test.setup(change.bind(null, await node(built, "Tile")));
    return (await check(built.nodes[0].id)).issues.filter((issue) => issue.rule === "non-text-contrast");
  };
  assert.deepEqual(await measured(tile("#171717", "#FFFFFF")), [], "white on a dark tile");
  const [pale] = await measured(tile("#171717", "#404040"));
  assert.match(pale.message, /^Icon has 1\.\d+:1 contrast against #171717/);
  assert.equal(pale.name, "Icon / star", "names the drawing, where the color is set");
  const [bare] = await measured(tile(undefined, "#EEEEEE"));
  assert.match(bare.message, /against #FFFFFF/, "a tile without a fill shows what is behind it");

  const gradient = { type: "GRADIENT_LINEAR", visible: true, opacity: 1, gradientStops: [], gradientTransform: [[1, 0, 0], [0, 1, 0]] };
  const picture = { type: "IMAGE", visible: true, opacity: 1, scaleMode: "FILL", imageHash: "x" };
  for (const paint of [gradient, picture]) {
    assert.deepEqual(await measured(tile("#171717", "#FFFFFF"), (layer) => (layer.fills = [paint])), [], `${paint.type} cannot be measured`);
  }

  // A drawing with a fill of its own next to its line: one part that stands out is enough.
  const twoTone = await measured(tile("#FFFFFF", "#171717", { stroke: EDGE }), (layer) => {
    const [drawing] = layer.children;
    const area = figma.createNodeFromSvg('<svg width="16" height="16"><path fill="#000"/></svg>').children[0];
    drawing.insertChild(0, area);
    area.fills = [figma.util.solidPaint("#F5F5F5")];
    area.strokes = [];
  });
  assert.deepEqual(twoTone, []);

  const button = (fill, color) => ({ type: "frame", name: "Save button", layout: "horizontal", crossAlign: "center", padding: [12, 16], gap: 8, radius: 8, fill, children: [icon(16, color), text("Save", 14, 600, { color })] });
  assert.deepEqual(await measured(button("#171717", "#FFFFFF")), []);
  assert.match((await measured(button("#171717", "#404040")))[0].message, /against #171717/);
});

// ---------------------------------------------------------------- spacing

test("padding-eaten: content longer than the room inside the padding", async () => {
  const card = (extra, children = [box("Photo", 100, 60), box("Bar", 100, 40)]) => board([{ type: "frame", name: "Card", width: 200, height: 140, padding: 16, gap: 12, stroke: LINE, children, ...extra }]);
  const down = await only("padding-eaten", card({ height: 130 }));
  assert.equal(down.severity, "warning");
  assert.equal(down.name, "Card");
  assert.equal(down.message, "Its content is 14 px taller than the room inside the padding, so the bottom padding is 2 px instead of 16.");
  assert.equal(down.suggestion, 'Set its height to "hug", or to 144 px.');
  assert.deepEqual([down.field, down.expected], ["height", 144]);
  assert.match((await only("padding-eaten", card({ height: 130, align: "end" }))).message, /the top padding is 2 px instead of 16/);

  const across = await only("padding-eaten", card({ height: "hug" }, [box("Photo", 176, 60), box("Title", 172, 20)]));
  assert.equal(across.name, "Photo", "one finding for the frame, on the widest child");
  assert.equal(across.message, 'Is 8 px wider than the room inside "Card", so the right padding is 8 px instead of 16.');
  assert.equal(across.suggestion, 'Set its width to "fill", or to 168 px at most.');

  const low = await only("padding-eaten", board([{ type: "frame", name: "Button", layout: "horizontal", height: 40, padding: [12, 16], radius: 8, fill: INK, children: [text("Save", 15, 600, { color: "#FFFFFF", lineHeight: 24 })] }]));
  assert.match(low.message, /the bottom padding is 4 px instead of 12/);
  assert.match(low.suggestion, /crossAlign: "center"/);

  const filled = await only("padding-eaten", board([row("Split", [card({ height: "fill" }).children[0], box("Side", 60, 132)], { height: 132, gap: 16 })]));
  assert.match(filled.suggestion, /Give "Card" 12 px more height \(it fills its parent\)/);
  assert.match((await only("padding-eaten", board([{ type: "frame", name: "Grid", layout: "grid", columns: [100, 100], rows: [60, 60], gap: 12, padding: 16, width: 244, height: 150, children: [1, 2, 3, 4].map((n) => box(`Cell ${n}`, 100, 60)) }]))).message, /the bottom padding is 2 px instead of 16/);

  assert.equal(filled.expected, undefined, "a height that comes from the parent is not to be set");
  const bars = await only("padding-eaten", board([row("Bars", [40, 80, 100].map((height) => box(`Bar ${height}`, 24, height)), { height: 120, padding: 16, gap: 8, crossAlign: "end" })]));
  assert.match(bars.suggestion, /hug its height \(132 px\), or make this smaller\.$/, "centered, the bars would lose their baseline");

  // Many rows with one fault are one finding.
  const rows = await only("padding-eaten", board([stack("Table", [1, 2, 3].map((n) => row(`Row ${n}`, [box("Cell", 40, 30)], { height: 40, padding: 8, crossAlign: "start" })))]));
  assert.match(rows.message, / The same in 2 more places\.$/);
  assert.equal(rows.alsoNodeIds.length, 2);
});

test("padding-eaten stays quiet where the padding is fine or given up on purpose", async () => {
  const frame = (extra, children) => ({ type: "frame", name: "Frame", width: 200, height: 100.5, padding: 16, gap: 12, stroke: LINE, children, ...extra });
  await quiet(board([
    frame({ height: 142.5 }, [box("Too long by a hair", 168, 60), box("Bar", 100, 40)]),
    frame({ height: "hug" }, [box("Hugged", 100, 300)]),
    frame({ height: 60, padding: 0 }, [box("No padding", 200, 60)]),
    frame({ height: 60, padding: 0, gap: 0 }, [box("One", 200, 30), box("Two", 200, 30)]),
    // Centered content keeps its balance.
    { type: "frame", name: "Icon button", layout: "horizontal", width: 40, height: 40, padding: 12, align: "center", crossAlign: "center", radius: 8, stroke: EDGE, children: [icon(24)] },
    { type: "frame", name: "Button", layout: "horizontal", height: 40, padding: [12, 16], crossAlign: "center", radius: 8, fill: INK, children: [text("Save", 15, 600, { color: "#FFFFFF", lineHeight: 24 })] },
    frame({ align: "space-between" }, [box("Top", 100, 40), box("Bottom", 100, 40)]),
    // Up to the edge on purpose.
    frame({ height: "hug", crossAlign: "center" }, [text("Title"), box("Full-bleed photo", 200, 80)]),
    frame({ height: "hug" }, [text("Row"), box("Separator", 184, 1), text("Row")]),
    frame({ height: 145, crossAlign: "center" }, [text("Title", 14, 400, { lineHeight: 17 }), box("Photo to the bottom", 200, 100)]),
    // Past the edge, other rules tell about it.
  ]));
  await quiet(board([{ type: "frame", name: "Turned", width: 200, height: 130, padding: 16, gap: 12, stroke: LINE, children: [box("Photo", 100, 60), box("Bar", 100, 40)] }]), ({ Turned }) => {
    // Top is bottom now.
    Object.defineProperty(Turned, "absoluteTransform", { value: [[-1, 0, 200], [0, -1, 130]] });
  });
  const past = await build(board([frame({ height: 120 }, [box("Photo", 100, 60), box("Bar", 100, 60)])]));
  assert.deepEqual((await check(past.nodes[0].id)).issues.map((i) => [i.rule, i.name]), [["overflow", "Bar"]]);

  const card = frame({ height: 130 }, [box("Photo", 100, 60), box("Bar", 100, 40)]);
  assert.equal((await craft(board([card]))).length, 1, "the same card, before the changes below");
  await quiet(board([card]), ({ Bar }) => (Bar.visible = false));
  await quiet(board([card]), ({ Bar }) => (Bar.layoutPositioning = "ABSOLUTE"));
  await quiet(board([card]), ({ Frame }) => (Frame.overflowDirection = "VERTICAL"));
  await quiet(board([card]), ({ Frame }) => (Frame.itemSpacing = -4));
  assert.equal((await craft(board([card]), ({ Frame }) => (Frame.overflowDirection = "HORIZONTAL"))).length, 1, "scrolls the other way");
  // A border that takes room makes "200 minus twice 16" two pixels too wide; that is not worth a warning.
  await quiet(board([frame({ height: "hug" }, [box("Photo", 168, 60)])]), ({ Frame }) => (Frame.strokesIncludedInLayout = true));

  const sized = await build(board([frame({ width: 260, height: 100 }, [box("Photo", 100, 80)])]));
  assert.deepEqual((await check(sized.nodes[0].id)).issues.map((i) => i.rule), ["default-size"], "one finding for a height nobody chose");
});

test("grouping: groups no further apart than what is in them", async () => {
  const field = (label, gap = 8) => stack(`Field / ${label}`, [text(label, 14, 500), box(`Input ${label}`, 200, 48)], { gap });
  const issue = await only("grouping", board([stack("Form", [field("Email"), field("Password"), field("Code")], { gap: 8 })]));
  assert.equal(issue.severity, "info");
  assert.equal(issue.name, "Form", "the gap to change is on the parent");
  assert.equal(issue.message, '"Field / Email", "Field / Password" are 8 px apart and the items inside them 8 px, so nothing shows where one group ends (the same between 1 more).');
  const pair = (label) => row(`Fact / ${label}`, [icon(16), text(label)], { gap: 6, width: "hug" });
  assert.equal((await only("grouping", board([row("Facts", [pair("5 min"), pair("Easy")], { gap: 6 })]))).name, "Facts");

  await quiet(board([
    stack("Roomy form", [field("Email"), field("Password")], { gap: 20 }),
    // The room between the groups can come from their padding, or from a line.
    stack("Menu", ["Copy", "Paste"].map((x) => stack(`Item / ${x}`, [text(x, 15, 600), text("What it does")], { gap: 4, padding: [8, 0] })), { gap: 0 }),
    stack("Divided", [field("Email"), { type: "line", name: "Divider", fill: LINE }, field("Password")], { gap: 8 }),
    stack("Cards", ["A", "B"].map((x) => stack(`Card ${x}`, [text(x, 15, 600), text("Text")], { gap: 12, padding: 12, radius: 8, stroke: LINE })), { gap: 12 }),
    stack("Pictures", ["C", "D"].map((x) => stack(`Picture ${x}`, [box(`Photo ${x}`, 360, 60), text(x)], { gap: 8, stroke: LINE })), { gap: 8 }),
    // Frames that only keep fields together: an even rhythm is right.
    stack("Even form", ["Name", "Contact"].map((x) => stack(`${x} fields`, [field(`${x} 1`), field(`${x} 2`)], { gap: 20 })), { gap: 20 }),
  ]));
});

test("sibling-mismatch: cards of one kind with slightly different numbers", async () => {
  const card = (name, extra = {}, children = [text("Title", 16, 600), text("Some text")]) => stack(name, children, { height: 100, padding: 16, gap: 8, radius: 12, stroke: LINE, ...extra });
  const issue = await only("sibling-mismatch", board([card("Card A"), card("Card B", { padding: 20, radius: 10 }), card("Card C")]));
  assert.equal(issue.name, "Card B");
  assert.equal(issue.message, 'Has padding 20 instead of 16, radius 10 instead of 12, as in "Card A" next to it.');
  assert.match((await only("sibling-mismatch", board([card("Card A"), card("Card B", { padding: [16, 16, 12, 16] })]))).message, /^Has bottom padding 12 instead of 16/);

  await quiet(board([card("Card A"), card("Highlighted", { padding: 28, radius: 24 }), card("Card C")]));
  await quiet(board([card("Card A"), card("Tinted", { padding: 20, fill: "#DBEAFE" })]));
  await quiet(board([card("Small", { padding: 12, gap: 4 }), card("Medium", { padding: 16 }), card("Large", { padding: 20, gap: 12 })]));
  await quiet(board([card("Text"), card("Photo", { gap: 12, height: 160 }, [text("Title", 16, 600), box("Photo", 100, 60)])]));
  await quiet(board([card("Alert", { height: 44, padding: [12, 16], radius: 8 }), card("Card")]));
  await quiet(board([card("Rest"), card("Selected", { padding: 15, strokeWeight: 2 })]));
  await quiet(board([card("Card A"), card("Card B", { padding: 20 })]), (layers) => {
    const spacing = figma._test.makeCollection("Spacing");
    for (const [name, value] of [["Card A", 16], ["Card B", 20]]) {
      const variable = figma._test.makeVariable(`space/${value}`, spacing, "FLOAT");
      variable.setValueForMode(spacing.modes[0].modeId, value);
      for (const side of ["Top", "Right", "Bottom", "Left"]) layers[name].setBoundVariable(`padding${side}`, variable);
    }
  });
  await removeTokens();
});

// ------------------------------------------------- corners, lines, icons

test("nested-radius: a corner rounder than the one around it allows", async () => {
  const pair = (outer, inset, inner, extra = {}) => board([{ type: "frame", name: "Outer", padding: inset, radius: outer, fill: "#E5E5E5", children: [box("Inner", 200, 100, { radius: inner, ...extra })] }]);
  const issue = await only("nested-radius", pair(12, 4, 12));
  assert.equal(issue.name, "Inner");
  assert.equal(issue.message, 'Radius 12 sits 4 px inside "Outer", which has radius 12, so the two corners do not run parallel.');
  assert.equal(issue.suggestion, 'Use radius 8 here (outer radius minus the distance), or 16 on "Outer".');
  assert.deepEqual([issue.field, issue.expected], ["cornerRadius", 8]);
  await only("nested-radius", pair(16, 8, 12));

  await quiet(pair(12, 4, 8));
  await quiet(pair(12, 4, 10));
  await quiet(pair(16, 12, 8));
  await quiet(pair(12, 16, 12));
  await quiet(pair(12, 4, 50));
  await quiet(pair(24, 0, 24));
  await quiet(pair(12, 4, 12), ({ Inner }) => (Inner.fills = []));
  await quiet(pair(12, 4, 12), ({ Outer }) => (Outer.fills = []));
  await quiet(pair(12, 4, 12), ({ Inner }) => (Inner.topLeftRadius = 0));
  // The corner radius of a drawing is about its points.
  await quiet(board([{ type: "frame", name: "Tile", layout: "horizontal", padding: 4, radius: 10, fill: "#171717", children: [icon(24, "#FFFFFF")] }]), (layers) => (layers["Icon / star"].children[0].cornerRadius = 10));

  const many = await build(board([stack("List", Array.from({ length: 12 }, (_, i) => ({ type: "frame", name: `Card ${i}`, padding: 4, radius: 12, fill: "#E5E5E5", children: [box("Photo", 200, 60, { radius: 12 })] })), { gap: 12 })]));
  const report = await check(many.nodes[0].id);
  assert.equal(report.issues.filter((i) => i.rule === "nested-radius").length, 8, "a few of each craft rule, so that they bury nothing");
  assert.equal(report.summary.infos, 8);
  assert.match(report.note, /nested-radius \(8 of 12\)/);
  const faint = await build(board(Array.from({ length: 31 }, (_, i) => box(`Bar ${i}`, 20, 8, { fill: "#BFBFBF", stroke: "#0000FF" }))));
  const collection = figma._test.makeCollection("Color");
  try {
    figma._test.makeVariable("blue", collection, "COLOR").setValueForMode(collection.modes[0].modeId, { r: 1, g: 0, b: 0, a: 1 });
    assert.match((await check(faint.nodes[0].id)).note, /off-palette/);
    assert.equal((await check(faint.nodes[0].id, { minSeverity: "warning" })).note, undefined, "says nothing about rules that were not asked for");
  } finally {
    await removeTokens();
  }
});

test("near-alignment: rows that start their text just off the line of the others", async () => {
  const item = (name, { size = 16, gap = 8, left = 0, ...extra } = {}) => row(name, [icon(size), text(name, 14, 400, { width: "fill" })], { gap, padding: [6, 0, 6, left], ...extra });
  const issue = await only("near-alignment", board([stack("Nav", [item("Home"), item("Inbox"), item("Files", { left: 3 }), item("People"), item("Trash", { left: 3 })])]));
  assert.equal(issue.severity, "warning");
  assert.equal(issue.name, "Files");
  assert.equal(issue.message, 'The text of 2 rows ("Files", "Trash") starts 3 px right of the line that 3 similar rows share, such as "Home". There it starts 3 px in, in the others 0 px.');
  assert.equal(issue.alsoNodeIds.length, 1);
  const left = await only("near-alignment", board([stack("Nav", [item("Home"), item("Inbox"), item("Files", { gap: 6 })])]));
  assert.match(left.message, /^The text of "Files" starts 2 px left of the line that 2 similar rows share, such as "Home"\. There the gap is 6 px, in the others 8 px\.$/);
  assert.match(left.suggestion, /or make the gap here 8 px/);
  assert.equal(issue.suggestion, "Start all these texts on one line: give the row the same left padding as the others (3 px less).");
  // Between icon and value a label has no gap of its own to change.
  const between = (name, width) => row(name, [icon(), text(name, 14, 400, { width }), text("12")], { align: "space-between" });
  const apart = await only("near-alignment", board([stack("Nav", [between("Home", 100), between("Inbox", 100), between("Files", 104)], { gap: 12 })]));
  assert.match(apart.suggestion, /: let the text fill the room between, with one gap in every row\.$/);
  // A heading at the same x neither hides the row nor counts as one of them.
  const head = row("Panel head", [icon(), text("Members", 14, 600, { width: "fill" })], { gap: 11, padding: [6, 0] });
  for (const rows of [[head, item("Four", { gap: 11 })], [item("Four", { gap: 11 }), head]]) {
    const found = await only("near-alignment", board([stack("Nav", [item("One"), item("Two"), item("Three"), ...rows])]));
    assert.match(found.message, /^The text of "Four" starts 3 px right of the line that 3 similar rows share/);
  }
  // Two lists in one column count together, and a name with a line under it counts by its first line.
  assert.equal((await only("near-alignment", board([stack("Main", [item("Home"), item("Inbox")]), stack("More", [item("Files", { gap: 6 })])]))).name, "Files");
  const person = (name, size) => row(name, [{ type: "ellipse", name: "Avatar", width: size, height: size, fill: "#A3A3A3" }, stack("Text", [text(name, 15, 600), text("Editor")], { gap: 2 })], { gap: 12 });
  assert.equal((await only("near-alignment", board([stack("Team", [person("Ines", 40), person("Marlo", 40), person("Jun", 36)], { gap: 12 })]))).name, "Jun");

  await quiet(board([
    stack("Tree", [item("src"), item("button.tsx", { left: 16 }), item("card.tsx", { left: 16 }), item("index.ts", { left: 5 })]),
    // A heading with an icon is not one of the rows under it.
    stack("Panel", [row("Panel head", [icon(20), text("Members", 14, 600)], { gap: 8 }), item("Ines"), item("Marlo"), item("Jun")]),
    // Centered, a text starts where its length puts it.
    stack("Points", ["No card needed", "Cancel any time", "Keep your data", "Free forever"].map((x) => row(x, [icon(16), text(x, 15)], { gap: 8, width: "hug" })), { gap: 8, crossAlign: "center" }),
    stack("Buttons", ["Continue with mail", "Continue with work", "Continue as a guest"].map((x) => row(x, [icon(16), text(x, 14, 600)], { gap: 8, height: 48, align: "center" })), { gap: 8 }),
    // What comes after something of its own width starts anywhere.
    stack("People", [40, 40, 43].map((width, i) => row(`Person ${i}`, [box("Name", width, 16), row("State", [{ type: "ellipse", name: "Dot", width: 8, height: 8, fill: "#15803D" }, text("Active", 13)], { gap: 6 })], { gap: 12 })), { gap: 8 }),
    // A checkbox is not an icon, a tag is as wide as its word, and two lists can have avatars of two sizes.
    stack("Password", [item("8 characters"), item("One number"), item("One symbol"), row("Remember me", [box("Checkbox", 20, 20, { radius: 4, fill: "#FFFFFF", stroke: EDGE }), text("Remember me", 14, 400, { width: "fill" })], { gap: 8, padding: [6, 0] })]),
    stack("Changes", [["New", 26], ["New", 26], ["Bug", 24], ["New", 26]].map(([tag, width], i) => row(`Change ${i}`, [{ type: "frame", name: "Tag", layout: "horizontal", padding: [2, 6], radius: 4, fill: "#E5E5E5", children: [text(tag, 12, 600, { width })] }, text(`Entry ${i}`, 14, 400, { width: "fill" })], { gap: 8 })), { gap: 8 }),
    stack("People", [stack("Team", [person("Ines", 40), person("Marlo", 40)], { gap: 12 }), stack("Guests", [person("Jun", 36)])], { gap: 24 }),
    // Other columns have lines of their own.
    row("Columns", [stack("Left", [item("A"), item("B")]), stack("Right", [item("C", { left: 2 }), item("D", { left: 2 })])]),
  ]));
  await quiet(board([stack("Even split", [item("One"), item("Two"), item("Three", { left: 3 }), item("Four", { left: 3 })])]));
  await quiet(board([stack("Nav", [item("Home"), item("Inbox"), item("Files", { left: 3 })])]), ({ Files }) => (Files.visible = false));
});

test("icon-size: icons of one list in different sizes", async () => {
  // The gap makes up for the size, so the texts are on one line.
  const item = (name, size, extra = {}) => row(name, [icon(size), text(name)], { gap: 28 - size, ...extra });
  const issue = await only("icon-size", board([stack("Nav", [item("Home", 16), item("Inbox", 20), item("Files", 16)], { gap: 8 })]));
  assert.equal(issue.message, 'The icon of "Inbox" is 20 px; 2 other rows in this list have 16 px icons.');
  assert.equal(issue.expected, 16);

  await quiet(board([
    stack("One pixel", [item("Home", 16), item("Inbox", 17), item("Files", 16)], { gap: 8 }),
    stack("Sizes", [item("Small", 16), item("Medium", 20), item("Large", 24)], { gap: 8 }),
    stack("Levels", [item("Folder", 20), item("Folder 2", 20), item("File", 16, { padding: [0, 0, 0, 24] })], { gap: 8 }),
    stack("Mixed", [item("Home", 16), row("You", [box("Photo", 24, 24, { radius: 12 }), text("You")], { gap: 4 }), item("Files", 16)], { gap: 8 }),
  ]));
  const both = await craft(board([stack("Nav", [item("Home", 16), { ...item("Inbox", 20), gap: 12 }, item("Files", 16)], { gap: 8 })]));
  assert.deepEqual(summary(both), ["near-alignment: Inbox"], "the size is named as the reason there, once");
  assert.match(both[0].message, /There the icon is 20 px wide, in the others 16 px/);
});

test("invisible-surface: a fill nobody can see", async () => {
  const nav = (fill, extra = {}) => board([row("Active", [text("Overview")], { padding: 10, radius: 8, fill, ...extra }), row("Again", [text("Profile")], { padding: 10, fill, ...extra })], { fill: "#F5F5F5" });
  const issue = await only("invisible-surface", nav("#F7F7F7"));
  assert.equal(issue.message, "Its fill #F7F7F7 is all but the same as #F5F5F5 behind it (1.02:1), and it has no border or shadow, so it cannot be seen. The same for 1 more.");
  assert.equal(issue.alsoNodeIds.length, 1);

  // The frame that is checked may sit deep in a page, with no fill of its own.
  const deep = await build(board([stack("Side", [stack("Nav", nav("#F7F7F7").children, { width: 200 })], { layout: "none", height: 200 })], { fill: "#F5F5F5" }));
  assert.equal((await check((await node(deep, "Nav")).id)).issues.filter((i) => i.rule === "invisible-surface").length, 1);

  await quiet(nav("#E5E5E5"));
  await quiet(nav("#F5F5F5"));
  await quiet(nav("#F7F7F7", { stroke: LINE }));
  await quiet(nav("#F7F7F7", { shadow: { y: 1, blur: 3 } }));
  // Over a picture the parent's fill says nothing, and a frame that fills its parent is its background.
  await quiet({ type: "frame", name: "Map screen", layout: "none", width: 400, height: 600, fill: "#FFFFFF", children: [box("Map", 400, 600), { type: "frame", name: "Search", x: 20, y: 20, width: 360, height: 48, fill: "#FEFEFE", children: [] }] });
  await quiet(board([stack("Card", [stack("Content", [text("Hello")], { padding: 20, fill: "#FFFFFF" })], { fill: "#FEFEFE", stroke: LINE }), box("Photo", 300, 300)]));
});

// ------------------------------------------------------------------- type

test("small-text: one finding for the screen, not for text the design system styled", async () => {
  const issue = await only("small-text", board([text("Terms apply", 10), text("Updated today", 11), text("Sent by mail", 11), text("Readable", 12)]));
  assert.equal(issue.message, '3 texts are smaller than 12 px (10, 11 px): "Terms apply", "Updated today", "Sent by mail".');
  assert.equal(issue.alsoNodeIds.length, 2);

  const tab = stack("Tab / Home", [icon(24), text("Home", 10, 500)], { gap: 4, crossAlign: "center", width: "hug" });
  await quiet(board([text("Readable", 12), text("12", 10, 600), text("+4.1%", 11), tab, stack("Miniature", [text("Calendar", 7), text("Monday", 6)])]));
  const style = figma._test.makeStyle("TEXT", "Caption", { fontName: { family: "Inter", style: "Regular" }, fontSize: 11, lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 6 } });
  try {
    await quiet(board([{ type: "text", text: "Terms apply", textStyle: "Caption", color: INK }, ...["ONE LABEL", "TWO LABELS", "THREE LABELS"].map((x) => ({ type: "text", text: x, textStyle: "Caption", color: INK }))]));
  } finally {
    style.remove();
  }
});

test("uppercase-labels: three or more, spaced out", async () => {
  const label = (characters, extra = {}) => text(characters, 12, 500, { letterSpacing: "8%", ...extra });
  const sections = (names, extra) => board(names.map((name) => stack(`${name} group`, [label(name, extra), text("Something", 16, 600)], { gap: 8 })));
  const issue = await only("uppercase-labels", sections(["ACCOUNT", "BILLING", "TEAM"]));
  assert.match(issue.message, /^3 small labels are in spaced-out capitals: "ACCOUNT", "BILLING", "TEAM"\..* it can also be on purpose\.$/);
  assert.match(issue.suggestion, /\("Account"\)/);
  const upper = await only("uppercase-labels", sections(["Account", "Billing", "Team"]), (layers) => {
    for (const name of ["Account", "Billing", "Team"]) layers[name].textCase = "UPPER";
  });
  assert.match(upper.message, /"ACCOUNT", "BILLING", "TEAM"/);
  assert.match((await only("uppercase-labels", sections(["ACCOUNT", "BILLING", "TEAM"], { letterSpacing: 1 }))).message, /^3 small/);

  await quiet(sections(["ACCOUNT", "BILLING"]));
  await quiet(sections(["ACCOUNT", "BILLING", "TEAM"], { letterSpacing: 0 }));
  await quiet(sections(["ACCOUNT", "BILLING", "TEAM"], { size: 20 }));
  await quiet(sections(["USD", "PDF", "NEW"]));
  await quiet(sections(["2026", "10–12", "35%"]));
  const head = row("Table head", ["NAME", "STATUS", "AMOUNT", "DATE"].map((x) => stack("Cell", [label(x)])));
  await quiet(board([head, label("INVOICES")]));
});

test("focal-point: the two largest texts of a screen compete", async () => {
  const screen = (a, b, extra = {}, more = []) => ({ type: "frame", name: "Screen", width: 390, height: 844, padding: 24, gap: 24, fill: "#FFFFFF", children: [stack("Header", [a, text("April")], { gap: 8 }), stack("Balance", [text("Total"), b], { gap: 8 }), ...more], ...extra });
  const big = (characters, size, weight = 700, extra) => text(characters, size, weight, extra);
  const issue = await only("focal-point", screen(big("Overview", 26), big("$24,580", 28)));
  assert.equal(issue.message, 'The two largest texts are nearly the same size: "$24,580" 28 px and "Overview" 26 px (1.08×), both about as bold. Neither leads.');

  await quiet(screen(big("Overview", 20), big("$24,580", 41)));
  await quiet(screen(big("Overview", 28), big("$24,580", 28)));
  await quiet(screen(big("Overview", 26, 400), big("$24,580", 28)));
  await quiet(screen(big("Overview", 26, 700, { color: "#8A8A8A" }), big("$24,580", 28)));
  await quiet(screen(big("Overview", 26), big("$24,580", 28), { width: 300, height: 400 }));
  // Several texts of one size are a role: figures, section titles.
  await quiet(screen(big("Overview", 28), big("Income", 26), {}, [stack("More", [text("Total"), big("Expenses", 26)], { gap: 8 })]));
  await quiet({ ...screen(big("a", 20), big("b", 20)), children: [stack("Hero", [big("Notes that", 48), big("find you", 44)])] });
  await quiet({ ...screen(big("a", 20), big("b", 20)), children: [48, 44, 40].map((size) => row(`Style ${size}`, [text(`${size} px`), big(`Sample ${size}`, size, 600)], { gap: 16 })) });
});

test("focal-point looks further apart than one screen, and into instances, before it speaks", async () => {
  const page = (distance) => ({ type: "frame", name: "Page", width: 1200, padding: 40, gap: 0, fill: "#FFFFFF", children: [stack("Hero", [text("Notes that find you", 60, 700), text("Try it")], { gap: 8 }), box("Middle", 200, distance), stack("Closing", [text("Start"), text("Your turn", 54, 700)], { gap: 8 })] });
  await only("focal-point", page(400));
  await quiet(page(1200));
  const component = await build({ type: "component", name: "Page title", children: [text("Welcome", 80, 700)] });
  const withTitle = { ...page(400), children: [{ type: "instance", component: component.nodes[0].id }, ...page(400).children] };
  await quiet(withTitle);
  await only("focal-point", withTitle, (layers) => (layers["Page title"].children[0].visible = false));
});

// ---------------------------------------------------------------- content

test("duplicate-heading: two sections with one name", async () => {
  const entry = (name) => row(`Row / ${name}`, [icon(16), text(name, 16, 500, { width: "fill" })], { gap: 8 });
  const section = (name, heading, entries, extra = {}) => stack(name, [text(heading, 14, 500, { name: "Section label" }), stack("Items", entries.map(entry), { gap: 8 })], { gap: 12, ...extra });
  const issue = await only("duplicate-heading", board([section("Accounts group", "Accounts", ["Savings", "Cards"]), section("Goals group", "Accounts", ["Holiday"])]));
  assert.equal(issue.message, '"Accounts" is the heading of 2 sections: "Accounts group", "Goals group".');
  // Larger than what follows is a heading too, whatever the layer is called.
  const bySize = (name) => stack(name, [text("Overview", 20, 600, { name: "Overview" }), stack("Items", [entry("One"), entry("Two")], { gap: 8 })], { gap: 12 });
  await only("duplicate-heading", board([bySize("First"), bySize("Second")]));

  // The steps of one flow side by side, and one screen in two sizes.
  const screen = (name, width, height = 700) => ({ ...section(name, "Checkout", ["Address", "Payment"]), width, height, padding: 20, fill: "#FFFFFF" });
  await quiet({ type: "frame", name: "Flow", layout: "none", width: 1800, height: 800, children: [{ ...screen("Mobile", 390), x: 0, y: 0 }, { ...screen("Desktop", 1200), x: 500, y: 0 }] });

  const card = (n, tags) => stack(`Order ${n}`, [text("Halden", 18, 600), ...(tags ? [row("Tags", [text("Priority")])] : []), stack("Lines", [text("2 chairs"), text("1 table")], { gap: 4 })], { padding: 16, gap: 12, radius: 12, stroke: LINE });
  await quiet(board([card(1), card(2, true)]));
  await quiet(board(["Whole Foods", "Metro", "Whole Foods"].map((name, i) => stack(`Payment ${i}`, [text(name, 16, 600), row("Meta", [text("3 Mar"), text("€12")], { gap: 8 })], { gap: 4 }))));
  const plan = (name) => stack(`Plan / ${name}`, [text(name, 24, 700), stack("Features", [text("What's included", 14, 600), entry("Search"), entry("Sharing")], { gap: 8 })], { gap: 24 });
  await quiet(board([row("Plans", [plan("Team"), plan("Business")], { gap: 32, crossAlign: "start" })], { width: 800 }));
  const column = (name) => stack(name, [text("Costs", 16, 600, { name: "Heading" }), stack("Lines", [text("Rent"), text("Power")], { gap: 4 })], { gap: 8 });
  await quiet(board([row("Compare", [column("Before"), column("After")], { gap: 24, crossAlign: "start" })]));
  const field = (label) => stack(`Field / ${label}`, [text(label, 14, 500, { name: "Label" }), box(`Input ${label}`, 200, 48)], { gap: 6 });
  await quiet(board(["Billing", "Shipping"].map((name) => stack(name, [text(name, 18, 600), field("Street"), field("City")], { gap: 16 }))));
  await quiet(board([section("Accounts group", "Accounts", ["Savings"]), section("Goals group", "Goals", ["Accounts", "Holiday"])]));
});

test("mixed-formats: years written in two ways", async () => {
  const issue = await only("mixed-formats", board([text("April 2026 report", 14), text("Due Apr 2, '26"), text("Due Apr 9, ’26")]));
  assert.equal(issue.message, `Years are written in two ways: "Due Apr 2, '26" (2×) and "April 2026 report" (1×).`);
  assert.equal(issue.name, "April 2026 report", "the one that is alone");
  await only("mixed-formats", board([text("2026-04-02"), text("Apr '26")]));

  await quiet(board([text("Due Apr 2, 2026"), text("Paid 3 Apr 2026")]));
  await quiet(board([text("Due Apr 2, '26"), text("© Holt & Co 2026"), text("Copyright 2026 Holt & Co"), text("$2026"), text("Order #2026"), text("2010 steps"), text("Room '26'"), text("5'10"), text("The '90s")]));
  await quiet(board([text("Year to 31 March 2026"), row("Axis", ["Jan '26", "Feb '26", "Mar '26", "Apr '26"].map((x) => text(x, 12)), { gap: 16 })]));
});

// ----------------------------------------------------------------- report

test("warnings show up right after a build and an update; information only in the full report", async () => {
  const card = { type: "frame", name: "Card", width: 200, height: 130, padding: 16, gap: 12, stroke: LINE, children: [box("Photo", 100, 60), box("Bar", 100, 40)] };
  const built = await build(board([card, text("Terms apply", 10), text("Faint", 16, 400, { color: "#CCCCCC" })]));
  assert.deepEqual(built.check.problems.map((p) => p.rule), ["contrast", "padding-eaten"], "after the other findings");
  const card_ = await node(built, "Card");
  const updated = jsonOf(await server.call("update_nodes", { updates: [{ nodeId: card_.id, props: { padding: 14 } }] }));
  assert.match(updated.check.problems.find((p) => p.rule === "padding-eaten").message, /bottom padding is 4 px instead of 14/);

  const full = await check(built.nodes[0].id);
  assert.deepEqual(full.summary, { errors: 0, warnings: 2, infos: 1 });
  assert.match(full.hint, /get_skill "polish-screen"/);
  const warnings = await check(built.nodes[0].id, { minSeverity: "warning" });
  assert.deepEqual(warnings.summary, { errors: 0, warnings: 2 }, "no count of what was not looked for");
  assert.equal(warnings.measured, undefined);
  const faintText = await node(built, "Faint");
  let asked = 0;
  Object.defineProperty(faintText, "letterSpacing", { configurable: true, get() { asked++; return { unit: "PERCENT", value: 0 }; } });
  await check(built.nodes[0].id, { minSeverity: "warning" });
  assert.equal(asked, 0, "the information rules are not worked out for a report without them");
  await check(built.nodes[0].id);
  assert.equal(asked, 1);
  const few = await check(built.nodes[0].id, { maxIssues: 1 });
  assert.deepEqual([few.issuesOmitted, few.omittedPerRule], [2, { "padding-eaten": 1, "small-text": 1 }]);

  const faint = await build(board(Array.from({ length: 12 }, (_, i) => text(`Faint ${i}`, 16, 400, { color: "#CCCCCC" })).concat(card)));
  assert.equal(faint.check.problems.length, 10);
  assert.deepEqual(faint.check.omittedPerRule, { contrast: 2, "padding-eaten": 1 });
});

test("the full report lists the numbers in use", async () => {
  const item = (name) => row(name, [icon(18), text(name)], { gap: 10, padding: [8, 12], radius: 6, fill: "#E5E5E5" });
  const built = await build(board([stack("Nav", [item("Home"), item("Inbox")], { gap: 4 }), row("Ends", [text("Left"), text("Right", 20)], { align: "space-between" }), box("Pill", 60, 20, { radius: 10 })], { padding: [20, 24, 0, 24] }));
  const report = await check(built.nodes[0].id);
  assert.deepEqual(report.measured, { gaps: "10×2, 40×1, 4×1", paddings: "8 12×2, 20 24 0 24×1", radii: "6×2, pill×1", textSizes: "14×3, 20×1", iconSizes: "18×2" });
  assert.equal(report.hint, undefined, "no hint without a craft finding");
  const sizes = await build(board(Array.from({ length: 11 }, (_, i) => text("Size", 12 + i))));
  assert.match((await check(sizes.nodes[0].id)).measured.textSizes, /^12×1, .*19×1, and 3 more$/);
});

test("the report asks Figma for the fill of a layer a fixed number of times, however much is on it", async () => {
  const reads = async (count) => {
    const built = await build(board(Array.from({ length: count }, (_, i) => row(`Row ${i}`, [icon(16), text(`Entry ${i}`)], { gap: 8 }))));
    const root = await figma.getNodeByIdAsync(built.nodes[0].id);
    const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Object.getPrototypeOf(root)), "fills");
    let times = 0;
    Object.defineProperty(root, "fills", { configurable: true, get() { times++; return get.call(this); } });
    await check(root.id);
    delete root.fills;
    return times;
  };
  assert.equal(await reads(40), await reads(4));
});

test("a layer without a box, or one that cannot be read, does not stop the check", async () => {
  const item = (name, gap) => row(name, [icon(16), text(name, 14, 400, { name: "Label" })], { gap });
  const section = (name) => stack(name, [text(name, 20, 600, { name: `${name} title` }), stack("Items", [text("One"), text("Two")], { gap: 4 })], { gap: 8 });
  const spec = board([stack("Nav", [item("Home", 8), item("Inbox", 8), item("Files", 11)]), section("First"), section("Second")]);
  assert.deepEqual(summary(await craft(spec)), ["near-alignment: Files"]);
  await quiet(spec, (layers) => {
    Object.defineProperty(layers.Files, "absoluteBoundingBox", { configurable: true, value: null });
    Object.defineProperty(layers["Second title"], "characters", { configurable: true, get() { throw new Error("in get_characters"); } });
  });
});

// ---------------------------------------------------------- whole screens

test("a generic-looking dashboard and the same one after a designer polished it", async () => {
  const before_ = (await craft(fintrack.before)).map((i) => [i.rule, i.name]);
  assert.deepEqual(before_, [
    ["padding-eaten", "Balance card"],
    ["invisible-surface", "Nav / Overview"],
    ["focal-point", "$24,580"],
    ["uppercase-labels", "TRANSACTIONS"],
    ["mixed-formats", "April 2026 — income, expenses, savings a…"],
  ]);
  const built = await build(fintrack.after);
  const report = await check(built.nodes[0].id);
  // The tab without a background is 18 px tall in the video too.
  assert.deepEqual(report.issues.map((i) => [i.rule, i.name]), [["target-size", "Tab / Summary"], ["near-alignment", "Nav / Cards & Bank"], ["duplicate-heading", "Accounts"]]);
  assert.match(report.issues[1].message, /^The text of 4 rows .* starts 4 px right of the line that 5 similar rows share, such as "Nav \/ Dashboard"/);
});

test("well-made screens with grids, instances, tokens and text styles get no craft finding", async () => {
  const clean = async (name) => {
    const built = await build(good.screens[name]);
    assert.equal(built.check, undefined, `${name}: ${JSON.stringify(built.check)}`);
    const report = await check(built.nodes[0].id);
    const findings = report.issues.filter((issue) => CRAFT.includes(issue.rule) || issue.severity !== "info");
    assert.deepEqual(findings.map((i) => `${i.rule} ${i.path}: ${i.message}`), [], name);
    assert.ok(report.measured.gaps && report.measured.textSizes, name);
  };
  for (const component of good.components) await build(component);
  // Tokens only while the screen that uses them is checked: the others would be told to link their colors.
  const defined = await server.call("define_tokens", good.tokens);
  assert.ok(!defined.isError, textOf(defined));
  try {
    await clean("settings");
  } finally {
    await removeTokens();
  }
  for (const name of ["invoices", "checkout", "pricing", "dashboard"]) await clean(name);
});
