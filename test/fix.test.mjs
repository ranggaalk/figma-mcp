// unlinked-number in check_design, and what fix_design does with numbers and nested corners.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, sleep, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3915);
const CORNERS = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"];
const PADDINGS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
let server;
let plugin;
let figma;

async function run(name, args) {
  const result = await server.call(name, args);
  assert.equal(result.isError, undefined, textOf(result));
  return jsonOf(result);
}
const variable = async (name) => (await figma.variables.getLocalVariablesAsync()).find((v) => v.name === name);
const tokens = (variables, name = "Tokens") => run("define_tokens", { collections: [{ name, variables }] });

/** Builds a design and returns its layers by name. */
async function build(spec) {
  const { root } = await run("build_design", { spec: { type: "frame", name: "Root", ...spec } });
  const top = await figma.getNodeByIdAsync(root.id);
  return Object.fromEntries([top, ...top.findAll()].map((node) => [node.name, node]));
}
const box = (name, extra = {}) => ({ type: "frame", name, width: 40, height: 40, ...extra });
const TWO = [box("One"), box("Two")];

const unlinked = async (node, extra) => (await run("check_design", { nodeId: node.id, ...extra })).issues.filter((issue) => issue.rule === "unlinked-number");
const messages = async (node) => (await unlinked(node)).map((issue) => issue.message);
const fix = (node, extra) => run("fix_design", { nodeId: node.id, rules: ["nested-radius", "unlinked-number"], ...extra });
/** Names of the variables behind some fields of a layer; undefined where nothing is linked. */
const links = (node, fields) => Promise.all(fields.map(async (field) => node.boundVariables[field] && (await figma.variables.getVariableByIdAsync(node.boundVariables[field].id)).name));
const times = (count, value) => Array(count).fill(value);

before(async () => {
  server = await startServer({ port: PORT });
});
after(async () => {
  await plugin?.close();
  await server.close();
});
beforeEach(async () => {
  await plugin?.close();
  figma = createMockFigma();
  plugin = await connectPlugin({ port: PORT, figma });
});

// ---------------------------------------------------------- unlinked-number

test("numbers that equal a token are reported once per layer", async () => {
  await tokens({ "space/8": 8, "space/12": 12, "space/16": 16, "radius/md": 8 });
  const { Root, Card, Row } = await build({
    padding: 16,
    gap: 12,
    children: [box("Card", { layout: "vertical", height: "hug", padding: [8, 16], gap: 8, radius: 8, children: TWO }), box("Row", { gap: 13, padding: 5, radius: 3 }), ...TWO],
  });
  const found = await unlinked(Root);
  assert.deepEqual(found.map((issue) => [issue.severity, issue.nodeId, issue.path]), [["info", Root.id, "Root"], ["info", Card.id, "Root / Card"]], "nothing for " + Row.name);
  assert.equal(found[0].message, "Padding 16 and gap 12 equal space/16 and space/12 but are not linked.");
  assert.equal(found[1].message, "Vertical padding 8, horizontal padding 16, gap 8 and radius 8 equal space/8, space/16 and radius/md but are not linked.");
  assert.match(found[0].suggestion, /fix_design.*\{ "variable": "space\/16" \}/);
});

test("a single number, one side and single corners are named for what they are", async () => {
  await tokens({ "space/16": 16, "radius/md": 8 });
  const { Root, Tab } = await build({ children: [box("Tab", { padding: [16, 0, 0, 0], radius: [8, 8, 0, 0] })] });
  assert.deepEqual(await messages(Root), ["Top padding 16 and top left and top right radius 8 equal space/16 and radius/md but are not linked."]);
  Tab.paddingTop = 0;
  assert.deepEqual(await messages(Root), ["Top left and top right radius 8 equals radius/md but is not linked to it."]);
  await fix(Root);
  assert.deepEqual(await links(Tab, CORNERS), ["radius/md", "radius/md", undefined, undefined]);
  assert.deepEqual(await messages(Root), []);
});

test("a gap with nothing on the other side does not show and is not reported", async () => {
  await tokens({ "space/16": 16 });
  const { Root, Two } = await build({ gap: 16, children: TWO });
  assert.deepEqual(await messages(Root), ["Gap 16 equals space/16 but is not linked to it."]);
  Two.visible = false;
  assert.deepEqual(await messages(Root), []);
  Two.visible = true;
  Two.layoutPositioning = "ABSOLUTE";
  assert.deepEqual(await messages(Root), []);
});

test("only full reports look at numbers", async () => {
  await tokens({ "space/16": 16 });
  const result = await run("build_design", { spec: { type: "frame", padding: 16 } });
  assert.equal(result.check, undefined);
  const asked = [];
  const original = figma.variables.getLocalVariablesAsync;
  figma.variables.getLocalVariablesAsync = (type) => (asked.push(type), original(type));
  const node = { id: result.root.id };
  assert.equal((await unlinked(node, { minSeverity: "warning" })).length, 0);
  assert.ok(!asked.includes("FLOAT"), "number variables are not even read");
  assert.equal((await unlinked(node)).length, 1);
});

test("a file without tokens for gaps, paddings or radii is not searched", async () => {
  const { Root } = await build({ padding: 16, gap: 16, children: TWO });
  // Which modes apply is the first thing asked about a layer with a gap.
  let reads = 0;
  Object.defineProperty(Root, "resolvedVariableModes", { get: () => (reads++, {}) });
  await messages(Root);
  await tokens({ "size/16": 16, "font/size/16": 16 });
  assert.deepEqual([await messages(Root), reads], [[], 0]);
  await tokens({ "space/16": 16 });
  assert.deepEqual([(await messages(Root)).length, reads], [1, 1]);
});

test("gaps count only where they show", async () => {
  await tokens({ "space/16": 16, "space/24": 24 });
  const child = (name, extra) => ({ type: "frame", name, width: 300, height: "hug", gap: 16, children: TWO, ...extra });
  const { Root, ...all } = await build({
    children: [
      child("Spread", { layout: "horizontal", align: "space-between" }),
      child("Alone", { children: [TWO[0]] }),
      child("Wrapping", { layout: "horizontal", wrap: true, rowGap: 24 }),
      child("Grid", { layout: "grid", columns: 2, rowGap: 24 }),
      child("Even grid", { layout: "grid", columns: 2 }),
      child("Same", { layout: "horizontal", wrap: true, rowGap: 16 }),
    ],
  });
  const found = {};
  for (const { nodeId, alsoNodeIds = [], message } of await unlinked(Root)) for (const id of [nodeId, ...alsoNodeIds]) found[(await figma.getNodeByIdAsync(id)).name] = message.split(" equal")[0];
  assert.deepEqual(found, { Wrapping: "Gap 16 and row gap 24", Grid: "Column gap 16 and row gap 24", "Even grid": "Gap 16", Same: "Gap 16" });
  // Left over from before it stopped wrapping.
  all.Spread.counterAxisSpacing = 24;
  // As in Figma, where it follows the other gap.
  all.Same.counterAxisSpacing = null;
  await fix(Root);
  assert.deepEqual(await links(all.Grid, ["gridColumnGap", "gridRowGap"]), ["space/16", "space/24"]);
  assert.deepEqual(await links(all.Wrapping, ["itemSpacing", "counterAxisSpacing"]), ["space/16", "space/24"]);
  assert.deepEqual(await links(all.Same, ["itemSpacing", "counterAxisSpacing"]), ["space/16", undefined]);
  assert.deepEqual(await links(all.Spread, ["itemSpacing", "counterAxisSpacing"]), [undefined, undefined]);
  assert.deepEqual(await messages(Root), []);
});

test("the scopes and the name of a token say what it is for", async () => {
  const { Card } = await build({ name: "Card", padding: 16, gap: 16, radius: 16, children: TWO });
  const all = ["gap", "padding", "radius"];
  const cases = [
    ["space/16", ["ALL_SCOPES"], ["gap", "padding"]],
    ["space/16", ["GAP"], ["gap", "padding"]],
    ["space/16", ["WIDTH_HEIGHT"], []],
    ["space/16", ["CORNER_RADIUS"], []],
    ["space/16", [], []],
    ["Spacing2", ["ALL_SCOPES"], ["gap", "padding"]],
    ["size/space/400", ["ALL_SCOPES"], ["gap", "padding"]],
    ["gap/md", ["ALL_SCOPES"], ["gap"]],
    ["cardPadding", ["ALL_SCOPES"], ["padding"]],
    ["radius/md", ["ALL_SCOPES"], ["radius"]],
    ["radius/md", ["GAP", "CORNER_RADIUS"], ["radius"]],
    ["border-radius/md", ["ALL_SCOPES"], ["radius"]],
    ["border/width", ["ALL_SCOPES"], []],
    ["size/icon", ["ALL_SCOPES"], []],
    ["size/16", ["ALL_SCOPES"], []],
    ["size/16", ["WIDTH_HEIGHT", "GAP"], ["gap", "padding"]],
    ["letter-spacing/wide", ["ALL_SCOPES"], []],
    ["shadow/radius", ["ALL_SCOPES"], []],
    ["max-cards", ["ALL_SCOPES"], []],
    ["md", ["ALL_SCOPES"], all],
    ["md", ["CORNER_RADIUS"], ["radius"]],
    ["radius/card", ["ALL_SCOPES"], ["radius"]],
    ["radius/button", ["ALL_SCOPES"], []],
  ];
  for (const [name, scopes, uses] of cases) {
    const collection = figma._test.makeCollection("Numbers");
    const token = figma._test.makeVariable(name, collection, "FLOAT");
    token.setValueForMode(collection.defaultModeId, 16);
    token.scopes = scopes;
    const [message = ""] = await messages(Card);
    assert.deepEqual(all.filter((use) => message.toLowerCase().includes(`${use} 16`)), uses, `${name} [${scopes}]: ${message}`);
    token.remove();
    collection.remove();
  }
});

test("a token for one direction, one component or one collection stays there", async () => {
  await run("define_tokens", {
    collections: [
      { name: "Component", variables: { "button/padding-x": 16, "button/padding-y": 8 } },
      { name: "Spacing", variables: { md: 12 } },
      { name: "Radius", variables: { md: 12 } },
    ],
  });
  const { Root, ...all } = await build({ children: [box("Card", { padding: [8, 16] }), box("Primary button", { padding: [8, 16] }), box("Flipped button", { padding: [16, 8] }), box("Panel", { padding: 12, radius: 12 })] });
  assert.deepEqual((await unlinked(Root)).map((issue) => [issue.name, issue.message]), [
    ["Primary button", "Vertical padding 8 and horizontal padding 16 equal button/padding-y and button/padding-x but are not linked."],
    ["Panel", "Padding 12 and radius 12 equal Spacing/md and Radius/md but are not linked."],
  ]);
  assert.equal((await fix(Root)).fixed, 2);
  const id = async (name) => (await figma.variables.getLocalVariableCollectionsAsync()).find((c) => c.name === name).id;
  const owner = async (field) => (await figma.variables.getVariableByIdAsync(all.Panel.boundVariables[field].id)).variableCollectionId;
  assert.deepEqual([await owner("paddingTop"), await owner("topLeftRadius")], [await id("Spacing"), await id("Radius")]);
});

test("a variant goes by the name of its set", async () => {
  await tokens({ "radius/button": 8 });
  const variants = [];
  for (const State of ["Default", "Hover"]) variants.push({ nodeId: (await run("build_design", { spec: box(State, { radius: 8 }) })).root.id, props: { State } });
  const { nodeId, id = nodeId } = await run("create_component_set", { name: "Button", variants });
  const set = id ? await figma.getNodeByIdAsync(id) : figma.currentPage.findOne((n) => n.type === "COMPONENT_SET");
  assert.deepEqual((await unlinked(set)).map((issue) => [issue.name, issue.alsoNodeIds]), [["State=Default", [set.children[1].id]]]);
});

test("the semantic token wins over the raw one behind it, and a named one over one that does not say", async () => {
  await tokens({ "space/16": 16, "gap/list": "{space/16}", "space/8": 8, "scale/8": 8 });
  const { Root, List } = await build({ padding: 8, children: [box("List", { height: "hug", width: "hug", gap: 16, padding: 16, children: TWO })] });
  const { fixes, needsDecision } = await fix(Root);
  assert.equal(needsDecision, undefined);
  assert.deepEqual(fixes.map((f) => f.change), ['Padding 8 → variable "space/8"', 'Padding 16 → variable "space/16", gap 16 → variable "gap/list"']);
  assert.deepEqual(await links(List, ["itemSpacing", "paddingTop"]), ["gap/list", "space/16"]);
});

test("a token counts with its value in the mode of the layer", async () => {
  await run("define_tokens", { collections: [{ name: "Density", modes: ["Comfortable", "Compact"], variables: { "space/md": { Comfortable: 16, Compact: 8 } } }] });
  const { Root, ...all } = await build({ children: [box("Roomy", { padding: 16 }), box("Roomy 8", { padding: 8 }), box("Tight", { padding: 8 }), box("Tight 16", { padding: 16 })] });
  const [collection] = await figma.variables.getLocalVariableCollectionsAsync();
  for (const name of ["Tight", "Tight 16"]) all[name].setExplicitVariableModeForCollection(collection, collection.modes[1].modeId);
  assert.deepEqual((await unlinked(Root)).map((issue) => issue.name), ["Roomy", "Tight"]);
  await fix(Root);
  assert.deepEqual([all.Roomy.paddingTop, all.Tight.paddingTop], [16, 8], "nothing moves");
  assert.deepEqual([...(await links(all.Tight, PADDINGS)), ...(await links(all["Tight 16"], PADDINGS))], [...times(4, "space/md"), ...times(4, undefined)]);
});

test("several matching tokens are a question, not a fix", async () => {
  await tokens({ "radius/a": 8, "radius/b": 8, "space/16": 16 });
  const { Root } = await build({ radius: 8, padding: 16 });
  const [issue] = await unlinked(Root);
  assert.equal(issue.message, "Padding 16 and radius 8 equal space/16 and radius/a or radius/b but are not linked.");
  assert.match(issue.suggestion, /Pick the token that is meant here.*radius\/a/);
  const result = await fix(Root);
  assert.deepEqual(result.fixes.map((f) => f.change), ['Padding 16 → variable "space/16"']);
  assert.deepEqual(result.needsDecision, [{ rule: "unlinked-number", nodeId: Root.id, path: "Root", reason: "Radius 8 matches several tokens.", options: ['variable "radius/a"', 'variable "radius/b"'] }]);
  assert.deepEqual(await links(Root, CORNERS), times(4, undefined));

  // Only questions left: the open undo step of the user is not touched.
  const { commits } = figma._test.stats;
  assert.equal((await fix(Root)).fixed, 0);
  assert.equal(figma._test.stats.commits, commits);
});

test("instances keep the numbers of their main component", async () => {
  await tokens({ "space/16": 16, "radius/md": 8 });
  const part = await build({ type: "component", name: "Tile", padding: 16, radius: 8, children: [box("Inner", { padding: 16 })] });
  const { Root } = await build({ children: [{ type: "instance", component: "Tile" }] });
  const [instance] = Root.children;
  assert.deepEqual(await messages(Root), []);
  assert.deepEqual(await messages(instance.children[0]), [], "also when asked for a layer inside one");
  assert.equal((await fix(Root)).fixed, 0);
  assert.deepEqual([instance.boundVariables, instance.children[0].boundVariables], [{}, {}]);
  assert.equal((await fix(part.Tile)).fixed, 2, "the component itself is fixed");
});

test("layers with the same numbers share one finding", async () => {
  await tokens({ "space/12": 12, "space/16": 16 });
  const { Root, ...named } = await build({ children: [box("Judul", { padding: 12 }), ...["A", "B", "C"].map((name) => box(name, { padding: 16 }))] });
  const found = await unlinked(Root);
  assert.deepEqual(found.map((issue) => [issue.nodeId, issue.alsoNodeIds]), [[named.Judul.id, undefined], [named.A.id, [named.B.id, named.C.id]]]);
  assert.equal((await fix(Root)).fixed, 4, "fix_design does each of them");
});

test("a radius that does not fit its corner is never offered for linking, not even past the listed findings", async () => {
  await tokens({ "radius/16": 16 });
  const { Root } = await build({ gap: 16, children: Array.from({ length: 11 }, (_, i) => box(`Kartu ${i}`, { layout: "vertical", width: 56, height: "hug", radius: 16, padding: 8, fill: "#F1F5F9", children: [box(`Isi ${i}`, { radius: 16, fill: "#0F172A" })] })) });
  const { issues, note } = await run("check_design", { nodeId: Root.id, maxIssues: 200 });
  assert.match(note, /nested-radius \(8 of 11\)/);
  assert.deepEqual(issues.filter((issue) => issue.rule === "unlinked-number" && issue.name.startsWith("Isi")), []);
});

test("a long list of numbers is cut short and never pushes out other findings", async () => {
  await tokens(Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`space/${20 + i}`, 20 + i])));
  const { Root } = await build({ children: [...Array.from({ length: 14 }, (_, i) => box(`Item ${i}`, { padding: 20 + i })), box("Frame 1")] });
  const { issues, note } = await run("check_design", { nodeId: Root.id });
  const found = issues.filter((issue) => issue.rule === "unlinked-number");
  assert.equal(found.length, 8);
  assert.match(note, /unlinked-number \(8 of 14\)/);
  assert.equal(issues.findIndex((issue) => issue.rule === "unlinked-number"), issues.length - 8, "after everything else");
  assert.ok(issues.some((issue) => issue.rule === "default-name"));
  assert.equal((await fix(Root)).fixed, 14, "fix_design does them all");
});

test("a dry run changes nothing, a real one is one undo step, a second one has nothing to do", async () => {
  await tokens({ "space/8": 8, "space/16": 16, "radius/md": 8, "radius/lg": 16 });
  const { Root, Card } = await build({ padding: 8, radius: 16, fill: "#F1F5F9", children: [box("Card", { padding: 16, radius: 16, fill: "#FFFFFF" })] });
  figma.commitUndo();
  Root.name = "Renamed by the user";
  const state = () => [Root, Card].map((node) => [node.boundVariables, node.cornerRadius, node.paddingTop]);
  const start = state();
  const { commits } = figma._test.stats;

  const dry = await fix(Root, { dryRun: true });
  assert.deepEqual(state(), start);
  assert.equal(figma._test.stats.commits, commits);

  let before;
  const bind = Card.setBoundVariable;
  Card.setBoundVariable = function (...args) {
    before ??= figma._test.stats.commits;
    return bind.apply(this, args);
  };
  const result = await fix(Root);
  assert.ok(before > commits, "the user's own edit is closed off before the first write");
  assert.deepEqual([result.fixes, result.needsDecision], [dry.fixes, dry.needsDecision]);
  assert.deepEqual(result.fixes.map((f) => [f.rule, f.path, f.change]), [
    ["nested-radius", "Renamed by the user / Card", 'Radius 16 → variable "radius/md" (8), parallel to "Renamed by the user" (radius 16, 8 px away)'],
    ["unlinked-number", "Renamed by the user", 'Padding 8 → variable "space/8", radius 16 → variable "radius/lg"'],
    ["unlinked-number", "Renamed by the user / Card", 'Padding 16 → variable "space/16"'],
  ]);
  assert.deepEqual([Card.cornerRadius, ...(await links(Card, [...CORNERS, ...PADDINGS]))], [8, ...times(4, "radius/md"), ...times(4, "space/16")]);
  assert.equal(result.remaining.infos, 0);

  const again = await fix(Root);
  assert.deepEqual([again.fixed, again.needsDecision], [0, undefined]);

  figma.triggerUndo();
  assert.deepEqual(state(), start);
  assert.equal(Root.name, "Renamed by the user", "the user's own edit stays");
});

test("a cancelled fix is undone and links nothing more", async () => {
  await tokens({ "space/16": 16 });
  const { Root, One, Two } = await build({ children: [box("One", { padding: 16 }), box("Two", { padding: 16 })] });
  figma.commitUndo();
  const lookup = figma.getNodeByIdAsync;
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  figma.getNodeByIdAsync = async (id) => {
    if (id === Two.id) {
      entered.resolve(One.boundVariables.paddingTop);
      await gate.promise;
    }
    return lookup(id);
  };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const pending = server.call("fix_design", { nodeId: Root.id });
  try {
    assert.ok(await entered.promise, "the first layer was linked by then");
    await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
    assert.match(textOf(await pending), /cancelled/i);
  } finally {
    gate.resolve();
    figma.getNodeByIdAsync = lookup;
  }
  await sleep(40);
  assert.deepEqual([One.boundVariables, Two.boundVariables], [{}, {}]);
});

test("nothing is written when the undo step of the user cannot be closed", async () => {
  await tokens({ "space/16": 16 });
  const { Root } = await build({ padding: 16 });
  const commit = figma.commitUndo;
  figma.commitUndo = () => {
    throw new Error("no undo step");
  };
  try {
    const result = await server.call("fix_design", { nodeId: Root.id });
    assert.equal(result.isError, true, "the whole run ends, not just this layer");
    assert.match(textOf(result), /no undo step/);
  } finally {
    figma.commitUndo = commit;
  }
  assert.deepEqual(Root.boundVariables, {});
});

test("a layer Figma refuses to change is reported, the rest is fixed", async () => {
  await tokens({ "space/16": 16 });
  const { Root, One, Two } = await build({ children: [box("One", { padding: 16 }), box("Two", { padding: 16 })] });
  One.setBoundVariable = () => {
    throw new Error("in setBoundVariable: no");
  };
  const result = await fix(Root);
  assert.deepEqual([result.fixed, result.needsDecision.map((d) => [d.path, d.reason])], [1, [["Root / One", 'in setBoundVariable: no (while applying: Padding 16 → variable "space/16"; part of it may be done)']]]);
  assert.deepEqual(await links(Two, PADDINGS), times(4, "space/16"));

  const lookup = figma.getNodeByIdAsync;
  figma.getNodeByIdAsync = async (id) => (id === One.id ? null : lookup(id));
  const gone = await fix(Root);
  assert.deepEqual([gone.fixed, gone.needsDecision], [0, undefined], "a layer deleted in the meantime has no problem left");
});

test("a token whose name does not say what it is for is a question, not a fix", async () => {
  for (const name of ["heading/h6", "body", "fs/16", "ikon/16", "huruf/16", "lebar/16"]) {
    figma = createMockFigma();
    await plugin.close();
    plugin = await connectPlugin({ port: PORT, figma });
    await tokens({ [name]: 16 });
    const { Heading } = await build({ name: "Heading", padding: 16, gap: 16, radius: 16, fill: "#FFFFFF", children: TWO });
    assert.equal((await fix(Heading)).fixed, 0, name);
    assert.deepEqual(Heading.boundVariables, {}, name);
  }
  await tokens({ "scale/16": 16 });
  const { Root } = await build({ padding: 16, children: TWO });
  assert.deepEqual(question(await fix(Root)), ["Padding 16 equals a token whose name does not say that it is for this.", ['variable "scale/16"']]);
});

test("Indonesian token names are understood", async () => {
  await tokens({ "jarak/8": 8, "jarak/16": 16, "sudut/12": 12, "sudut/16": 16 });
  const { Root } = await build({ padding: 12, gap: 16, radius: 16, fill: "#FFFFFF", children: TWO });
  await fix(Root);
  assert.deepEqual([await links(Root, ["itemSpacing", "topLeftRadius", "paddingTop"])], [["jarak/16", "sudut/16", undefined]], "no corner token on a padding");
});

test("a token made for one part goes only to that part, and does not hide the general one", async () => {
  await tokens({ "space/16": 16, "gap/pricing": "{space/16}", "padding/checkout": "{space/16}", "radius/tombol": 12, "radius/tombol/bayar": 12, "radius/kartu": 20 });
  const { Root, Panel, Tombol } = await build({ padding: 16, gap: 16, children: [box("Panel", { radius: 12, fill: "#E2E8F0" }), box("Tombol", { radius: 12, fill: "#E2E8F0" })] });
  await fix(Root);
  assert.deepEqual(await links(Root, ["itemSpacing", "paddingTop"]), ["space/16", "space/16"]);
  assert.deepEqual([Panel.boundVariables, await links(Tombol, ["topLeftRadius"])], [{}, ["radius/tombol"]]);
});

test("a word in front of every token names the system, not a part", async () => {
  await tokens({ "acme/space/8": 8, "acme/space/16": 16, "acme/radius/4": 4 });
  const { Root } = await build({ padding: 16, children: TWO });
  await fix(Root);
  assert.deepEqual(await links(Root, ["paddingTop"]), ["acme/space/16"]);
});

test("a collection for several things does not say what its tokens are for", async () => {
  await tokens({ 16: 16, 8: 8 }, "Radius & spacing");
  const { Root } = await build({ padding: 16, radius: 16, fill: "#FFFFFF", children: TWO });
  assert.equal((await fix(Root)).fixed, 0);
});

test("in a component, a token that differs between modes is a question", async () => {
  await run("define_tokens", { collections: [{ name: "Density", modes: ["Comfortable", "Compact"], variables: { "space/md": { Comfortable: 16, Compact: 8 }, "space/xl": 32 } }] });
  const { Kartu, Isi } = await build({ type: "component", name: "Kartu", padding: 32, children: [box("Isi", { layout: "vertical", height: "hug", width: "hug", padding: 16, children: TWO })] });
  const { fixed, needsDecision } = await fix(Kartu);
  assert.equal(fixed, 1);
  assert.deepEqual([needsDecision[0].reason, needsDecision[0].options], ['Padding 16 equals a token that has other values in other modes, so instances of "Kartu" there would change.', ['variable "space/md"']]);
  assert.deepEqual([await links(Kartu, ["paddingTop"]), Isi.boundVariables], [["space/xl"], {}]);
  const plain = await build({ padding: 16, children: TWO });
  assert.equal((await fix(plain.Root)).fixed, 1, "a frame of its own keeps its mode");
});

test("a style that would take away an underline is not applied", async () => {
  await run("define_tokens", { textStyles: { Body: { font: "Inter", size: 14, lineHeight: 20 } } });
  const { Root } = await build({ children: [{ type: "text", name: "Link", text: "Lupa sandi?", size: 14, lineHeight: 20, decoration: "underline" }, { type: "text", name: "Isi", text: "Masuk", size: 14, lineHeight: 20 }] });
  const { fixes } = await run("fix_design", { nodeId: Root.id, rules: ["unstyled-text"] });
  assert.deepEqual(fixes.map((f) => f.path), ["Root / Isi"]);
});

test("the mock refuses the bindings Figma refuses", async () => {
  await run("define_tokens", { collections: [{ name: "T", variables: { "radius/md": 8, "bg/card": "#FFFFFF" } }] });
  const [radius, color] = [await variable("radius/md"), await variable("bg/card")];
  assert.throws(() => figma.createText().setBoundVariable("topLeftRadius", radius), /does not have field/);
  assert.throws(() => figma.createRectangle().setBoundVariable("itemSpacing", radius), /does not have field/);
  assert.throws(() => figma.createFrame().setBoundVariable("topLeftRadius", color), /FLOAT/);
});

// ------------------------------------------------------------ nested-radius

/** A white card of radius 16 in a grey one, `padding` away from its edges. */
const nested = (padding, outer = {}, inner = {}) =>
  build({ name: "Outer", padding, radius: 16, fill: "#E2E8F0", ...outer, children: [box("Inner", { width: 200, height: 100, radius: 16, fill: "#FFFFFF", ...inner })] });
const question = ({ fixed, needsDecision = [] }) => {
  assert.deepEqual([fixed, needsDecision.length], [0, 1], JSON.stringify(needsDecision));
  return [needsDecision[0].reason, needsDecision[0].options];
};

test("an inner radius follows the corner around it, without tokens as a plain number", async () => {
  const { Outer, Inner } = await nested(6);
  const { fixes } = await fix(Outer);
  assert.deepEqual(fixes.map((f) => [f.nodeId, f.change]), [[Inner.id, 'Radius 16 → 10, parallel to "Outer" (radius 16, 6 px away)']]);
  assert.deepEqual([Inner.cornerRadius, Inner.boundVariables, Outer.cornerRadius], [10, {}, 16]);
  assert.equal((await fix(Outer)).fixed, 0);
});

test("a nested radius uses the token with that value, if radii are linked here", async () => {
  await tokens({ "radius/md": 8, "radius/lg": 16 });
  const only = { rules: ["nested-radius"] };
  const plain = await nested(8);
  await fix(plain.Outer, only);
  assert.deepEqual([plain.Inner.cornerRadius, plain.Inner.boundVariables], [8, {}], "nothing here is linked, and linking was not asked for");

  const linked = await nested(8, { radius: { variable: "radius/lg" } });
  await fix(linked.Outer, only);
  assert.deepEqual(await links(linked.Inner, CORNERS), times(4, "radius/md"));

  const both = await nested(8);
  await fix(both.Outer);
  assert.deepEqual([await links(both.Outer, CORNERS), await links(both.Inner, CORNERS)], [times(4, "radius/lg"), times(4, "radius/md")]);
});

test("a wrong radius is not offered for linking", async () => {
  await tokens({ "radius/lg": 16 });
  const { Outer, Inner } = await nested(8);
  assert.deepEqual((await unlinked(Outer)).map((issue) => issue.name), ["Outer"], "Inner has a radius of 16 too, but should not");
  await fix(Outer, { rules: ["unlinked-number"] });
  assert.deepEqual([await links(Outer, CORNERS), Inner.boundVariables], [times(4, "radius/lg"), {}]);
});

test("nested radii without one certain answer come back with the choices", async () => {
  await tokens({ "radius/sm": 3, "radius/md": 8, "radius/medium": 8, "radius/xl": 24, "radius/lg": 16 });
  const LINKED = { radius: { variable: "radius/lg" } };

  let { Outer, Inner } = await nested([6, 10]);
  assert.deepEqual(question(await fix(Outer, { rules: ["nested-radius"] })), [
    'Radius 16, 6 px inside "Outer" (radius 16), is not equally far from both edges, so no single radius runs parallel.',
    ["radius 10, which follows the nearer edge", "the same distance to both edges, then fix_design again"],
  ]);
  assert.equal(Inner.cornerRadius, 16);

  ({ Outer, Inner } = await nested(15));
  assert.match(question(await fix(Outer, { rules: ["nested-radius"] }))[0], /would have to be 1 to run parallel/);

  ({ Outer, Inner } = await nested(8, LINKED, LINKED));
  assert.deepEqual(question(await fix(Outer)), [
    'Radius 16, 8 px inside "Outer" (radius 16), should be 8 to run parallel, but is linked to a variable.',
    ['variable "radius/md" (8)', 'variable "radius/medium" (8)', 'variable "radius/sm" (3)', "radius 8 without a variable"],
  ]);
  assert.deepEqual(await links(Inner, CORNERS), times(4, "radius/lg"));

  ({ Outer, Inner } = await nested(6, LINKED));
  assert.deepEqual(question(await fix(Outer)), [
    'Radius 16, 6 px inside "Outer" (radius 16), should be 10 to run parallel, but radii here are linked to variables and none is 10.',
    ['variable "radius/md" (8)', 'variable "radius/medium" (8)', 'variable "radius/sm" (3)', "radius 10 without a variable"],
  ]);
  assert.equal(Inner.cornerRadius, 16);

  ({ Outer, Inner } = await nested(8, LINKED));
  const result = await fix(Outer);
  assert.deepEqual([result.fixed, result.needsDecision.map((d) => d.options)], [1, [['variable "radius/md"', 'variable "radius/medium"']]], "the size is certain, only the link is not");
  assert.deepEqual([Inner.cornerRadius, Inner.boundVariables], [8, {}]);
  assert.equal((await fix(Outer)).fixed, 0);
});

test("rows of one kind keep one radius: a question, and one finding for all of them", async () => {
  await tokens({ "radius/8": 8, "radius/12": 12 });
  const row = (name) => ({ type: "frame", name, width: "fill", height: 48, radius: 12, fill: "#FFFFFF" });
  const { Panel, A, B, C } = await build({ name: "Panel", width: 200, padding: 8, gap: 8, radius: 16, fill: "#E2E8F0", children: [row("A"), row("B"), row("C")] });
  const { issues } = await run("check_design", { nodeId: Panel.id });
  const found = issues.filter((issue) => issue.rule === "nested-radius");
  assert.deepEqual(found.map((issue) => [issue.nodeId, issue.alsoNodeIds]), [[A.id, [B.id, C.id]]]);
  assert.match(found[0].suggestion, /^Use radius 8 on all 3 layers of this kind, so that they stay alike .* or 20 on "Panel"/);
  const result = await fix(Panel);
  assert.deepEqual(question(result), ['Radius 12, 8 px inside "Panel" (radius 16), is one of 3 layers of a kind, and the others are not all at such a corner.', ["radius 8 on all 3", 'radius 20 on "Panel"']]);
  assert.deepEqual([A, B, C].map((n) => [n.cornerRadius, n.boundVariables]), times(3, [12, {}]));

  const pair = await build({ name: "Dialog", width: 200, layout: "horizontal", padding: 8, gap: 8, radius: 16, fill: "#E2E8F0", children: [{ ...row("Batal") }, { ...row("Simpan") }] });
  assert.equal((await fix(pair.Dialog, { rules: ["nested-radius"] })).fixed, 2, "both at a corner, both the same");
  assert.deepEqual([pair.Batal.cornerRadius, pair.Simpan.cornerRadius], [8, 8]);
});

test("far inside the corner a smaller step looks as good as the parallel one", async () => {
  const { Outer, Inner } = await nested(14);
  const { issues } = await run("check_design", { nodeId: Outer.id });
  assert.match(issues.find((issue) => issue.rule === "nested-radius").suggestion, /^Use a clearly smaller radius here, about 8 or less\.$/);
  assert.deepEqual(question(await fix(Outer))[1], ["a smaller radius, up to 8", 'a larger radius on "Outer"', "less space between the two"]);
  assert.equal(Inner.cornerRadius, 16);
});

test("a main component is not judged by the frame it is kept in", async () => {
  const { Sheet, Button } = await build({ name: "Sheet", padding: 8, radius: 16, fill: "#E2E8F0", children: [{ type: "component", name: "Button", width: 120, height: 48, radius: 12, fill: "#FFFFFF" }] });
  assert.ok(!(await run("check_design", { nodeId: Sheet.id })).issues.some((issue) => issue.rule === "nested-radius"));
  assert.equal((await fix(Sheet)).fixed, 0);
  assert.equal(Button.cornerRadius, 12);
});

test("a dry run says what the real run does when a corrected corner no longer reaches the next layer", async () => {
  await tokens({ "radius/24": 24, "radius/16": 16 });
  const { Outer, Inner } = await build({
    name: "Outer", width: 300, padding: 8, radius: 24, fill: "#E2E8F0",
    children: [{ type: "frame", name: "Middle", width: "fill", padding: [18, 4], radius: 24, fill: "#CBD5E1", children: [{ type: "frame", name: "Inner", width: "fill", height: 80, radius: 24, fill: "#FFFFFF" }] }],
  });
  const strip = ({ fixes, needsDecision }) => ({ fixes, needsDecision });
  const dry = strip(await fix(Outer, { dryRun: true }));
  assert.deepEqual(strip(await fix(Outer)), dry);
  assert.deepEqual(await links(Inner, ["topLeftRadius"]), ["radius/24"]);
});

test("the radius of an instance is a question for its main component", async () => {
  await build({ type: "component", name: "Tile", width: 200, height: 100, radius: 16, fill: "#FFFFFF" });
  const { Outer, Tile } = await build({ name: "Outer", padding: 8, radius: 16, fill: "#E2E8F0", children: [{ type: "instance", component: "Tile" }] });
  const [reason, options] = question(await fix(Outer));
  assert.match(reason, /comes from the main component/);
  assert.deepEqual(options, ["radius 8 in the main component", "radius 8 on this instance only"]);
  assert.equal(Tile.cornerRadius, 16);
});

test("mixed radii are left alone", async () => {
  const { Outer, Inner } = await nested(8, {}, { radius: [16, 16, 0, 0] });
  const result = await fix(Outer);
  assert.deepEqual([result.fixed, result.needsDecision], [0, undefined]);
  assert.equal(Inner.topLeftRadius, 16);
});

/** Outer 24, then `Middle` 8 px and `Inner` another 4 px further in. */
const threeLevels = (middle, inner, outerExtra = {}, middleExtra = {}) =>
  build({
    name: "Outer", padding: 8, radius: 24, fill: "#CBD5E1", ...outerExtra,
    children: [{ type: "frame", name: "Middle", padding: 4, radius: middle, fill: "#F1F5F9", ...middleExtra, children: [box("Inner", { width: 200, height: 100, radius: inner, fill: "#FFFFFF" })] }],
  });

test("three levels are fixed from the outside in, in one run", async () => {
  // 18 is fine inside 24 (20 would be parallel), but not once the middle one is 16.
  for (const inner of [24, 18]) {
    const { Outer, Middle, Inner } = await threeLevels(24, inner);
    const dry = await fix(Outer, { dryRun: true });
    assert.deepEqual([Middle.cornerRadius, Inner.cornerRadius], [24, inner]);
    const result = await fix(Outer);
    assert.deepEqual(result.fixes, dry.fixes);
    assert.deepEqual(result.fixes.map((f) => [f.path, f.change]), [
      ["Outer / Middle", 'Radius 24 → 16, parallel to "Outer" (radius 24, 8 px away)'],
      ["Outer / Middle / Inner", `Radius ${inner} → 12, parallel to "Middle" (radius 16, 4 px away)`],
    ]);
    assert.deepEqual([Outer.cornerRadius, Middle.cornerRadius, Inner.cornerRadius], [24, 16, 12]);
    const again = await fix(Outer);
    assert.deepEqual([again.fixed, again.needsDecision], [0, undefined]);
  }
});

test("what is within the tolerance of the check stays as it is", async () => {
  const { Outer, Middle, Inner } = await threeLevels(24, 14);
  assert.equal((await fix(Outer)).fixed, 1);
  assert.deepEqual([Middle.cornerRadius, Inner.cornerRadius], [16, 14], "12 would be parallel");

  // 19 px in, more than halfway out of a corner of 36, a radius of 30 reads fine. Inside the 40 it was before, it did not.
  const wide = await threeLevels(40, 30, { radius: 40, padding: 4 }, { padding: 19 });
  assert.deepEqual((await fix(wide.Outer)).fixes.map((f) => f.path), ["Outer / Middle"]);
  assert.deepEqual([wide.Middle.cornerRadius, wide.Inner.cornerRadius], [36, 30]);
});

test("three levels with tokens: the innermost gets the token of its new radius, not of its old one", async () => {
  await tokens({ "radius/12": 12, "radius/16": 16, "radius/18": 18, "radius/24": 24 });
  const { Outer, Middle, Inner } = await threeLevels(24, 18);
  const dry = await fix(Outer, { dryRun: true });
  const result = await fix(Outer);
  assert.deepEqual(result.fixes, dry.fixes);
  const linked = await Promise.all([Outer, Middle, Inner].map(async (node) => (await links(node, CORNERS))[0]));
  assert.deepEqual(linked, ["radius/24", "radius/16", "radius/12"]);
  assert.equal((await fix(Outer)).fixed, 0);
});

test("a radius inside one that waits for a decision waits too", async () => {
  await tokens({ "radius/24": 24, "radius/16": 16 });
  const { Outer, Middle, Inner } = await threeLevels({ variable: "radius/24" }, 24);
  const result = await fix(Outer, { rules: ["nested-radius"] });
  assert.deepEqual([result.fixed, result.needsDecision.map((d) => d.path)], [0, ["Outer / Middle", "Outer / Middle / Inner"]]);
  assert.match(result.needsDecision[1].reason, /depends on "Middle", whose own radius needs a decision first/);
  assert.deepEqual([Middle.cornerRadius, Inner.cornerRadius], [24, 24]);

  const refused = await threeLevels(24, 24);
  Object.defineProperty(refused.Middle, "cornerRadius", { get: () => 24, set: () => { throw new Error("in set_cornerRadius: no"); } });
  const after = await fix(refused.Outer, { rules: ["nested-radius"] });
  assert.deepEqual([after.fixed, after.needsDecision.length, refused.Inner.cornerRadius], [0, 2, 24]);
});

test("a radius that no longer meets the corner around it is right again, and gets linked", async () => {
  await tokens({ "radius/20": 20, "radius/16": 16, "radius/10": 10 });
  // 12 px inside a corner of 24 the two curves meet; inside one of 10 they do not.
  const { Outer, Middle, Inner } = await threeLevels(24, 16, { radius: 20, padding: 10 }, { padding: 12 });
  const dry = await fix(Outer, { dryRun: true });
  const result = await fix(Outer);
  assert.deepEqual([dry.fixes, dry.needsDecision], [result.fixes, undefined]);
  assert.deepEqual([Outer, Middle, Inner].map((node) => node.cornerRadius), [20, 10, 16]);
  assert.deepEqual(await links(Inner, CORNERS), times(4, "radius/16"));
  assert.equal(result.needsDecision, undefined);
  assert.equal((await fix(Outer)).fixed, 0);
});
