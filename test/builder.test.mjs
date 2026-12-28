// build_design, update_nodes and the `h` helpers.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, imageOf, jsonOf, loadFonts, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3904);
let server;
let plugin;
let figma;

const node = (id) => figma.getNodeByIdAsync(id);
const byPath = (result, path) => jsonOf(result).nodes.find((n) => n.path === path);
const pageCount = () => figma.currentPage.children.length;
const hex = (paint) =>
  "#" + ["r", "g", "b"].map((c) => Math.round(paint.color[c] * 255).toString(16).padStart(2, "0")).join("").toUpperCase();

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
  for (const child of figma.currentPage.children) figma._test.setup(() => child.remove());
  figma._test.resetUndo();
});

const CARD = {
  type: "frame",
  name: "Card",
  width: 360,
  padding: 24,
  gap: 12,
  fill: "#FFFFFF",
  radius: 16,
  stroke: "#E2E8F0",
  shadow: { y: 4, blur: 16, color: "#0F172A14" },
  children: [
    { type: "text", text: "Upgrade to Pro", size: 20, weight: 600, color: "#0F172A" },
    { type: "text", text: "Unlimited projects and priority support.", width: "fill", color: "#475569", lineHeight: 1.5 },
    { type: "line", fill: "#E2E8F0" },
    {
      type: "frame",
      name: "Actions",
      layout: "horizontal",
      width: "fill",
      align: "end",
      gap: 8,
      children: [
        {
          type: "frame",
          name: "Button",
          padding: [10, 16],
          radius: 8,
          fill: "#4F46E5",
          children: [{ type: "text", text: "Upgrade", weight: 600, color: "#FFFFFF" }],
        },
      ],
    },
  ],
};

test("build_design creates the whole tree with Figma's sizing rules applied", async () => {
  const result = await server.call("build_design", { spec: CARD });
  assert.equal(result.isError, undefined, textOf(result));
  const out = jsonOf(result);
  assert.equal(out.nodeCount, 7);
  assert.equal(out.root.name, "Card");

  const card = await node(out.root.id);
  assert.equal(card.layoutMode, "VERTICAL");
  assert.equal(card.layoutSizingHorizontal, "FIXED");
  assert.equal(card.width, 360);
  assert.equal(card.layoutSizingVertical, "HUG");
  assert.deepEqual([card.paddingTop, card.paddingRight, card.paddingBottom, card.paddingLeft], [24, 24, 24, 24]);
  assert.equal(card.itemSpacing, 12);
  assert.equal(card.cornerRadius, 16);
  assert.equal(card.strokeAlign, "INSIDE");
  assert.equal(card.effects[0].type, "DROP_SHADOW");
  assert.equal(card.clipsContent, true, "top-level frames clip");
  assert.deepEqual(figma.currentPage.selection.map((n) => n.id), [card.id]);

  const title = await node(byPath(result, "spec.children[0]").id);
  assert.deepEqual(title.fontName, { family: "Inter", style: "Semi Bold" });
  assert.equal(title.fontSize, 20);
  assert.equal(title.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.equal(hex(title.fills[0]), "#0F172A");
  assert.equal(title.name, "Upgrade to Pro");

  const body = await node(byPath(result, "spec.children[1]").id);
  assert.equal(body.layoutSizingHorizontal, "FILL");
  assert.equal(body.textAutoResize, "HEIGHT");
  assert.deepEqual(body.lineHeight, { unit: "PERCENT", value: 150 });
  assert.equal(body.fontSize, 16, "default size");
  assert.deepEqual(body.fontName, { family: "Inter", style: "Regular" });

  const line = await node(byPath(result, "spec.children[2]").id);
  assert.equal(line.type, "RECTANGLE");
  assert.equal(line.layoutSizingHorizontal, "FILL");
  assert.equal(line.height, 1);

  const actions = await node(byPath(result, "spec.children[3]").id);
  assert.equal(actions.primaryAxisAlignItems, "MAX");
  assert.equal(actions.clipsContent, false, "nested frames do not clip");
  assert.deepEqual(actions.fills, [], "nested frames have no fill");
  const button = await node(byPath(result, "spec.children[3].children[0]").id);
  assert.deepEqual([button.paddingTop, button.paddingRight], [10, 16]);
  assert.equal(button.layoutSizingHorizontal, "HUG");
  assert.equal(figma._test.undoDepth(), 1, "one undo step");
});

test("new top-level designs go to free space right of existing content", async () => {
  figma._test.setup(() => {
    const existing = figma.createFrame();
    existing.resize(320, 200);
    existing.x = 0;
  });
  const out = jsonOf(await server.call("build_design", { spec: { type: "frame", name: "Next" } }));
  assert.equal(out.root.x, 420);
  assert.equal(out.root.y, 0);
  const placed = jsonOf(await server.call("build_design", { spec: { type: "frame", x: -500, y: 40 } }));
  assert.deepEqual([placed.root.x, placed.root.y], [-500, 40]);
});

test("spec mistakes are reported with their path, before anything is created", async () => {
  const cases = [
    [{ type: "frame", backgroundColor: "#fff" }, /spec\.backgroundColor: unknown property for a frame \(did you mean "fill"\?\)/],
    [{ type: "frame", children: [{ type: "text", text: "a", colour: "#000" }] }, /spec\.children\[0\]\.colour: .*did you mean "color"/],
    [
      { type: "frame", layout: "none", width: 100, height: 100, children: [{ type: "text", text: "a", width: "fill" }] },
      /spec\.children\[0\]\.width: "fill" needs a parent with auto layout/,
    ],
    [{ type: "frame", children: [{ type: "rect", width: 10, height: 10 }, { type: "rect", width: 1, height: 1, fill: "blue-500" }] }, /spec\.children\[1\]\.fill: "blue-500" is not a color/],
    [{ type: "text", text: "a", weight: 450 }, /spec\.weight: weight 450 must be one of/],
    [{ type: "text", text: "a", font: "Interr" }, /font family "Interr" is not installed\. Similar installed families: Inter/],
    [{ type: "text", text: "a", font: "Roboto", italic: true }, /font "Roboto" has no italic style .* Installed styles: Regular, Medium, SemiBold, Bold/],
    [{ type: "frame", layout: "none" }, /spec: a frame with layout "none" needs a width and a height/],
    [{ type: "frame", children: [{ type: "text" }] }, /spec\.children\[0\]: a text node needs "text"/],
    [{ type: "frame", children: [{ type: "rect", width: 5, height: 5, x: 10 }] }, /spec\.children\[0\]\.x: the parent has auto layout/],
    [{ type: "frame", padding: [1, 2, 3] }, /spec\.padding: must be a number, \[vertical, horizontal\]/],
    [{ type: "button" }, /one of "frame"[\s\S]*spec\.type|spec\.type: must be one of "frame"/],
    [{ type: "frame", children: [{ type: "button" }] }, /spec\.children\[0\]\.type: must be one of "frame"/],
    [{ type: "frame", gap: 8, layout: "none", width: 10, height: 10 }, /spec\.gap: only applies with auto layout/],
  ];
  for (const [spec, expected] of cases) {
    const result = await server.call("build_design", { spec });
    assert.equal(result.isError, true, JSON.stringify(spec));
    assert.match(textOf(result), expected);
  }
  assert.equal(pageCount(), 0, "nothing was created");
  assert.equal(figma._test.undoDepth(), 0, "no undo steps were added");
});

test("a failure in the middle of building rolls everything back", async () => {
  const original = figma.createEllipse;
  figma.createEllipse = () => {
    throw new Error("simulated Figma failure");
  };
  try {
    const result = await server.call("build_design", {
      spec: { type: "frame", children: [{ type: "rect", width: 4, height: 4 }, { type: "ellipse", width: 4, height: 4 }] },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /simulated Figma failure[\s\S]*undo marker disappeared/);
    assert.equal(pageCount(), 0);
  } finally {
    figma.createEllipse = original;
  }
});

test("spans, letter spacing and alignment on text", async () => {
  const out = jsonOf(
    await server.call("build_design", {
      spec: {
        type: "text",
        align: "center",
        letterSpacing: "-2%",
        spans: [{ text: "No account? " }, { text: "Sign up", weight: 700, color: "#4F46E5" }],
      },
    }),
  );
  const text = await node(out.root.id);
  assert.equal(text.characters, "No account? Sign up");
  assert.equal(text.fontName, figma.mixed);
  assert.deepEqual(text.getRangeAllFontNames(12, 19), [{ family: "Inter", style: "Bold" }]);
  assert.equal(hex(text.getRangeFills(12, 19)[0]), "#4F46E5");
  assert.equal(text.textAlignHorizontal, "CENTER");
  assert.deepEqual(text.letterSpacing, { unit: "PERCENT", value: -2 });
});

test("svg icons are scaled and recolored", async () => {
  const svg = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 12h16" stroke="#000"/></svg>';
  const out = jsonOf(await server.call("build_design", { spec: { type: "frame", children: [{ type: "svg", svg, width: 16, color: "#4F46E5" }] } }));
  const icon = await node(out.nodes[1].id);
  assert.equal(icon.name, "Icon");
  assert.equal(Math.round(icon.width), 16);
  const vector = icon.children[0];
  assert.equal(hex(vector.fills[0]), "#4F46E5");
  assert.equal(hex(vector.strokes[0]), "#4F46E5");
});

test("component type and parentId/index insertion", async () => {
  const comp = jsonOf(await server.call("build_design", { spec: { type: "component", name: "Badge", padding: 4, children: [{ type: "text", text: "New" }] } }));
  assert.equal(comp.root.type, "COMPONENT");

  const list = jsonOf(await server.call("build_design", { spec: { type: "frame", children: [{ type: "text", text: "A" }, { type: "text", text: "C" }] } }));
  const inserted = await server.call("build_design", { spec: { type: "text", text: "B", width: "fill" }, parentId: list.root.id, index: 1 });
  assert.equal(inserted.isError, undefined, textOf(inserted));
  const frame = await node(list.root.id);
  assert.deepEqual(frame.children.map((c) => c.characters), ["A", "B", "C"]);
  assert.equal(frame.children[1].layoutSizingHorizontal, "FILL");
  assert.equal(frame.clipsContent, true);

  const badIndex = await server.call("build_design", { spec: { type: "text", text: "x" }, parentId: list.root.id, index: 9 });
  assert.match(textOf(badIndex), /index: must be a whole number from 0 to 3/);
  const missing = await server.call("build_design", { spec: { type: "text", text: "x" }, parentId: "99:99" });
  assert.match(textOf(missing), /parentId: no node with id "99:99"/);
});

test("update_nodes changes props, loading the fonts text already uses", async () => {
  const out = jsonOf(await server.call("build_design", { spec: CARD }));
  const titleId = out.nodes[1].id;
  const cardId = out.root.id;
  // Forget loaded fonts, as after a plugin restart.
  figma._test.loadedFonts.clear();

  const result = await server.call("update_nodes", {
    updates: [
      { nodeId: cardId, props: { fill: "#F8FAFC", padding: [16, 20], gap: 4, radius: [8, 8, 0, 0] } },
      { nodeId: titleId, props: { text: "Go Pro", weight: 700, italic: true } },
    ],
  });
  assert.equal(result.isError, undefined, textOf(result));
  const card = await node(cardId);
  assert.equal(hex(card.fills[0]), "#F8FAFC");
  assert.deepEqual([card.paddingTop, card.paddingRight, card.paddingBottom, card.paddingLeft], [16, 20, 16, 20]);
  assert.equal(card.cornerRadius, figma.mixed);
  const title = await node(titleId);
  assert.equal(title.characters, "Go Pro");
  assert.deepEqual(title.fontName, { family: "Inter", style: "Bold Italic" });
  assert.equal(figma._test.undoDepth(), 2, "build + update");

  // A style the family does not have is reported with the installed styles.
  const missing = await server.call("update_nodes", { updates: [{ nodeId: titleId, props: { weight: 600 } }] });
  assert.match(textOf(missing), /no italic style for weight 600\. Installed styles: Regular, Italic/);
});

test("update_nodes keeps the current weight when only italic changes", async () => {
  await loadFonts(figma, ["Bold"]);
  const id = figma._test.setup(() => {
    const t = figma.createText();
    t.fontName = { family: "Inter", style: "Bold" };
    t.characters = "Hello";
    return t.id;
  });
  const result = await server.call("update_nodes", { updates: [{ nodeId: id, props: { italic: true } }] });
  assert.equal(result.isError, undefined, textOf(result));
  assert.deepEqual((await node(id)).fontName, { family: "Inter", style: "Bold Italic" });
});

test("update_nodes validates every update before applying any", async () => {
  const out = jsonOf(await server.call("build_design", { spec: CARD }));
  const result = await server.call("update_nodes", {
    updates: [
      { nodeId: out.root.id, props: { fill: "#000000" } },
      { nodeId: out.nodes[1].id, props: { padding: 4 } },
    ],
  });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /updates\[1\]\.props\.padding: unknown property for a TEXT node/);
  assert.equal(hex((await node(out.root.id)).fills[0]), "#FFFFFF", "the first update was not applied");

  const fillOnTop = await server.call("update_nodes", { updates: [{ nodeId: out.root.id, props: { width: "fill" } }] });
  assert.match(textOf(fillOnTop), /width: "fill" needs a parent with auto layout/);
  const missing = await server.call("update_nodes", { updates: [{ nodeId: "77:1", props: { name: "x" } }] });
  assert.match(textOf(missing), /updates\[0\]\.nodeId: no node with id "77:1"/);
});

test("update_nodes resizes text and switches fill to fixed", async () => {
  const out = jsonOf(await server.call("build_design", { spec: CARD }));
  const bodyId = out.nodes[2].id;
  await server.call("update_nodes", { updates: [{ nodeId: bodyId, props: { width: 200 } }] });
  const body = await node(bodyId);
  assert.equal(body.layoutSizingHorizontal, "FIXED");
  assert.equal(body.width, 200);
  assert.equal(body.textAutoResize, "HEIGHT");
});

test("h helpers in execute_code use the same builder", async () => {
  const result = await server.call("execute_code", {
    code: [
      "const list = await h.build({ type: 'frame', name: 'List', gap: 8 });",
      "for (const label of ['One', 'Two', 'Three']) {",
      "  await h.build({ type: 'text', text: label, width: 'fill' }, { parent: list });",
      "}",
      "await h.setText(list.children[0], 'First');",
      "await h.apply(list, { fill: '#F1F5F9', padding: 12 });",
      "const font = await h.font('Inter', 700);",
      "const dot = figma.createEllipse(); dot.fills = h.paint('#22C55E'); list.appendChild(dot);",
      "return { list, font, color: h.color('#FF0000') };",
    ].join("\n"),
  });
  assert.equal(result.isError, undefined, textOf(result));
  const out = jsonOf(result).result;
  assert.deepEqual(out.font, { family: "Inter", style: "Bold" });
  assert.deepEqual(out.color, { r: 1, g: 0, b: 0 });
  const list = await node(out.list.id);
  assert.deepEqual(list.children.slice(0, 3).map((c) => c.characters), ["First", "Two", "Three"]);
  assert.equal(list.paddingTop, 12);
  assert.equal(hex(list.children[3].fills[0]), "#22C55E");
  assert.equal(figma._test.undoDepth(), 1, "the whole script is one undo step");

  const bad = await server.call("execute_code", { code: "await h.build({ type: 'frame', colour: '#fff' });" });
  assert.match(textOf(bad), /spec\.colour: unknown property/);
});

test("absolute children take constraints, by the names Figma's panel uses", async () => {
  const built = await server.call("build_design", {
    spec: {
      type: "frame",
      name: "Tab",
      layout: "horizontal",
      padding: [8, 16],
      children: [
        { type: "text", text: "Usage plans" },
        { type: "rect", name: "Active bar", absolute: true, x: 0, y: 34, width: 60, height: 2, fill: "#0969DA", constraints: { horizontal: "stretch", vertical: "bottom" } },
      ],
    },
  });
  assert.equal(built.isError, undefined, textOf(built));
  const bar = figma.currentPage.findOne((n) => n.name === "Active bar");
  assert.equal(bar.layoutPositioning, "ABSOLUTE");
  assert.deepEqual([bar.x, bar.y, bar.width], [0, 34, 60]);
  assert.deepEqual(bar.constraints, { horizontal: "STRETCH", vertical: "MAX" });

  // update_nodes changes one axis and keeps the other.
  const updated = await server.call("update_nodes", { updates: [{ nodeId: bar.id, props: { constraints: { horizontal: "left" } } }] });
  assert.equal(updated.isError, undefined, textOf(updated));
  assert.deepEqual(bar.constraints, { horizontal: "MIN", vertical: "MAX" });

  // Frames without auto layout position by x/y, so constraints apply there too.
  const free = await server.call("build_design", {
    spec: { type: "frame", name: "Canvas", layout: "none", width: 200, height: 100, children: [{ type: "rect", name: "Pinned", x: 150, y: 10, width: 40, height: 40, constraints: { horizontal: "right" } }] },
  });
  assert.equal(free.isError, undefined, textOf(free));
  assert.deepEqual(figma.currentPage.findOne((n) => n.name === "Pinned").constraints, { horizontal: "MAX", vertical: "MIN" });

  const before = pageCount();
  const inFlow = await server.call("build_design", { spec: { type: "frame", children: [{ type: "rect", width: 10, height: 10, constraints: { horizontal: "stretch" } }] } });
  assert.match(textOf(inFlow), /spec\.children\[0\]\.constraints: the parent has auto layout.*absolute: true/);
  const wrongAxis = await server.call("build_design", {
    spec: { type: "frame", layout: "none", width: 100, height: 100, children: [{ type: "rect", width: 10, height: 10, constraints: { horizontal: "top" } }] },
  });
  assert.match(textOf(wrongAxis), /constraints\.horizontal: must be one of "left", "right", "center", "stretch", "scale", got "top"/);
  const synonym = await server.call("build_design", { spec: { type: "frame", layout: "none", width: 100, height: 100, children: [{ type: "rect", width: 10, height: 10, pin: { horizontal: "right" } }] } });
  assert.match(textOf(synonym), /spec\.children\[0\]\.pin: unknown property.*did you mean "constraints"/);
  assert.equal(pageCount(), before, "nothing is created when the spec is wrong");
});

test("h.annotate adds notes and keeps the ones already there", async () => {
  const frame = figma._test.setup(() => {
    const f = figma.createFrame();
    f.name = "Pricing";
    return f;
  });
  const result = await server.call("execute_code", {
    code: [
      `await h.annotate("${frame.id}", "Tokens = **floor(amount / rate)**", "development");`,
      `const node = await h.annotate("${frame.id}", "Render as a table", "Accessibility");`,
      `await h.annotate(node, "No category");`,
      "return node.annotations.map((a) => [a.labelMarkdown, a.categoryId || null]);",
    ].join("\n"),
  });
  assert.equal(result.isError, undefined, textOf(result));
  assert.deepEqual(jsonOf(result).result, [
    ["Tokens = **floor(amount / rate)**", "1:0"],
    ["Render as a table", "1:2"],
    ["No category", null],
  ]);

  // Why the helper exists: Figma returns `label` next to `labelMarkdown` but refuses both when writing.
  const naive = await server.call("execute_code", {
    code: `const n = await figma.getNodeByIdAsync("${frame.id}"); n.annotations = [...n.annotations, { labelMarkdown: "x" }];`,
  });
  assert.match(textOf(naive), /Only one of label or labelMarkdown should be given/);

  const unknown = await server.call("execute_code", { code: `await h.annotate("${frame.id}", "x", "Legal");` });
  assert.match(textOf(unknown), /no annotation category "Legal"\. This file has: Development, Interaction, Accessibility, Content/);
  assert.equal(frame.annotations.length, 3, "failed calls leave the notes as they were");
});

test("screenshot: true returns an image, or a note while Figma is hidden", async () => {
  const result = await server.call("build_design", { spec: CARD, screenshot: true });
  assert.ok(imageOf(result), "image block");
  const out = jsonOf(result);
  assert.equal(out.screenshot.nodeId, out.root.id);
  assert.equal(out.screenshot.base64, undefined, "image data is not repeated in the text");

  const update = await server.call("update_nodes", { updates: [{ nodeId: out.nodes[1].id, props: { text: "Hi" } }], screenshot: true });
  assert.equal(jsonOf(update).screenshot.nodeId, out.root.id, "screenshots show the top-level frame");

  const exec = await server.call("execute_code", { code: `return await figma.getNodeByIdAsync("${out.nodes[1].id}");`, screenshot: true });
  assert.equal(jsonOf(exec).screenshot.nodeId, out.root.id);

  plugin.setHidden(true);
  try {
    const hidden = await server.call("build_design", { spec: { type: "frame" }, screenshot: true });
    assert.equal(hidden.isError, undefined);
    assert.equal(imageOf(hidden), undefined);
    assert.match(jsonOf(hidden).screenshot.skipped, /window is hidden/);
  } finally {
    plugin.setHidden(false);
  }
});

test("build_design reads a large spec from a file with specPath", async () => {
  const dir = mkdtempSync(join(tmpdir(), "figma-bridge-spec-"));
  const file = join(dir, "screen.json");
  const rows = Array.from({ length: 40 }, (_, i) => ({ type: "text", text: `Row ${i + 1}` }));
  writeFileSync(file, JSON.stringify({ ...CARD, name: "From file", children: [...CARD.children, ...rows] }));
  try {
    const result = await server.call("build_design", { specPath: file });
    assert.equal(result.isError, undefined, textOf(result));
    const out = jsonOf(result);
    assert.equal(out.root.name, "From file");
    assert.equal(out.nodeCount, 47);
    assert.equal((await node(out.root.id)).children.at(-1).characters, "Row 40");
    assert.equal(figma._test.undoDepth(), 1, "a spec from a file is still one undo step");

    const both = await server.call("build_design", { spec: { type: "frame" }, specPath: file });
    assert.equal(both.isError, true);
    assert.match(textOf(both), /spec or specPath, not both/);
    const neither = await server.call("build_design", {});
    assert.equal(neither.isError, true);
    assert.match(textOf(neither), /either spec or specPath/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("specPath refuses other files and bad specs without quoting their content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "figma-bridge-spec-"));
  const count = pageCount();
  try {
    const secret = join(dir, "secrets.env");
    writeFileSync(secret, "API_KEY=do-not-leak");
    const wrongType = await server.call("build_design", { specPath: secret });
    assert.equal(wrongType.isError, true);
    assert.match(textOf(wrongType), /must point to a \.json file/);
    assert.doesNotMatch(textOf(wrongType), /do-not-leak/);

    const broken = join(dir, "broken.json");
    writeFileSync(broken, '{"type":"frame","name":"do-not-leak",}');
    const invalid = await server.call("build_design", { specPath: broken });
    assert.equal(invalid.isError, true);
    assert.match(textOf(invalid), /not valid JSON/);
    assert.doesNotMatch(textOf(invalid), /do-not-leak/);

    const shape = join(dir, "shape.json");
    writeFileSync(shape, JSON.stringify({ name: "No type" }));
    const noType = await server.call("build_design", { specPath: shape });
    assert.equal(noType.isError, true);
    assert.match(textOf(noType), /not a valid spec/);
    assert.match(textOf(noType), /spec\.type/);

    const missing = await server.call("build_design", { specPath: join(dir, "nope.json") });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /no file at/);
    assert.equal(pageCount(), count, "nothing was created");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("text inside a frame without auto layout is sized by its auto-resize mode", async () => {
  const result = await server.call("build_design", {
    spec: {
      type: "frame",
      name: "Free layout",
      layout: "none",
      width: 300,
      height: 200,
      children: [
        { type: "text", text: "Hug both", x: 10, y: 10 },
        { type: "text", text: "Fixed width, wraps onto more lines", x: 10, y: 40, width: 120 },
        { type: "text", text: "Fixed box", x: 10, y: 120, width: 120, height: 40 },
      ],
    },
  });
  assert.equal(result.isError, undefined, textOf(result));
  const frame = await node(jsonOf(result).root.id);
  const [hug, fixedWidth, fixedBox] = frame.children;
  assert.equal(hug.textAutoResize, "WIDTH_AND_HEIGHT");
  assert.deepEqual([hug.x, hug.y], [10, 10]);
  assert.equal(fixedWidth.textAutoResize, "HEIGHT");
  assert.equal(fixedWidth.width, 120);
  assert.equal(fixedBox.textAutoResize, "NONE");
  assert.deepEqual([fixedBox.width, fixedBox.height], [120, 40]);

  const top = await server.call("build_design", { spec: { type: "text", text: "On the page" } });
  assert.equal(top.isError, undefined, textOf(top));
  assert.equal((await node(jsonOf(top).root.id)).textAutoResize, "WIDTH_AND_HEIGHT");
});

// ------------------------------------------------ one side at a time

const run = async (tool, args) => {
  const result = await server.call(tool, args);
  assert.equal(result.isError, undefined, textOf(result));
  return jsonOf(result);
};
const refused = async (tool, args, expected) => {
  const result = await server.call(tool, args);
  assert.equal(result.isError, true, JSON.stringify(args));
  assert.match(textOf(result), expected);
};
const place = async (spec) => node((await run("build_design", { spec })).root.id);
const update = (target, props) => run("update_nodes", { updates: [{ nodeId: target.id, props }] });

test("changing one side leaves the other side following its content", async () => {
  const modes = (n) => [n.layoutSizingHorizontal, n.layoutSizingVertical];
  const line = (text) => ({ type: "text", text, width: "fill", size: 16, lineHeight: 24 });
  const words = "Nasi ayam goreng sambal terasi dengan lalapan dan sayur asem";

  // Found while building a receipt: a new width alone locked the height, and longer text was cut off.
  for (const type of ["frame", "component"]) {
    const box = await place({ type, name: "Row", width: 320, padding: 8, gap: 4, children: [line("Es teh"), line("1 porsi")] });
    const { updated } = await update(box, { width: 160 });
    assert.deepEqual([modes(box), updated[0].width, updated[0].height], [["FIXED", "HUG"], 160, 68], type);
    await update(box.children[0], { text: words });
    assert.ok(box.height > 68, `${type}: grows with its text`);
    await update(box, { height: 200 });
    assert.deepEqual([modes(box), box.height], [["FIXED", "FIXED"], 200], `${type}: a height that is asked for is fixed`);
  }

  const chip = await place({ type: "frame", name: "Chip", layout: "horizontal", padding: 8, children: [{ type: "text", text: "Lunas" }] });
  const before = chip.width;
  await update(chip, { height: 48 });
  assert.deepEqual([modes(chip), chip.width, chip.height], [["HUG", "FIXED"], before, 48], "the same the other way round");

  // A grid, and a frame that gets its layout in the same call.
  const grid = await place({ type: "frame", name: "Grid", layout: "grid", columns: 2, width: 320, children: [line("Satu"), line("Dua")] });
  await update(grid, { width: 200 });
  assert.deepEqual(modes(grid), ["FIXED", "HUG"]);

  // Next to a side that fills its parent.
  const list = await place({ type: "frame", name: "List", width: 320, children: [{ type: "frame", name: "Item", width: "fill", padding: 8, children: [line("Tempe")] }] });
  const [item] = list.children;
  await update(item, { height: 90 });
  assert.deepEqual([modes(item), item.width, item.height], [["FILL", "FIXED"], 320, 90]);
  await update(item, { width: 200, height: "hug" });
  assert.deepEqual([modes(item), item.width, item.height], [["FIXED", "HUG"], 200, 40]);
});

test("resize in the mock does what it does in Figma", async () => {
  // Measured in Figma on 2026-12-28. An older mock fixed both sides, which looked like a bug in update_nodes.
  const text = (words, more = {}) => ({ type: "text", text: words, size: 13, lineHeight: 17.3, ...more });
  const long = "Teks isi parent yang panjang sekali, lebih dari satu baris";
  const cases = [
    ["hugging height, new width", { type: "frame", width: 121.7, padding: 3.35, children: [text(long, { width: "fill" })] }, (n) => [150, n.height], ["FIXED", "HUG"]],
    ["hugging width, new height", { type: "frame", layout: "horizontal", padding: 7.1, children: [text("Lunas")] }, (n) => [n.width, 60], ["HUG", "FIXED"]],
    ["nothing new", { type: "frame", padding: 3.35, children: [text("Lunas")] }, (n) => [n.width, n.height], ["HUG", "HUG"]],
    ["filling width, new height", { type: "frame", width: "fill", padding: 5, children: [text("Isi")] }, (n) => [n.width, 60], ["FILL", "FIXED"]],
    ["filling width, new width", { type: "frame", width: "fill", padding: 5, children: [text("Isi")] }, (n) => [200, n.height], ["FIXED", "HUG"]],
    ["text, nothing new", text("Teks"), (n) => [n.width, n.height], ["HUG", "HUG", "WIDTH_AND_HEIGHT"]],
    ["text, new width", text("Teks"), (n) => [200, n.height], ["FIXED", "HUG", "HEIGHT"]],
    ["text, new height", text("Teks"), (n) => [n.width, 50], ["FIXED", "FIXED", "NONE"]],
    ["filling text, new height", text(long, { width: "fill" }), (n) => [n.width, 50], ["FILL", "FIXED", "NONE"]],
    ["filling text, new width", text(long, { width: "fill" }), (n) => [90, n.height], ["FIXED", "HUG", "HEIGHT"]],
  ];
  const list = await place({ type: "frame", name: "List", width: 400, children: cases.map(([, spec]) => spec) });
  cases.forEach(([name, , size, expected], i) => {
    const n = list.children[i];
    make(() => n.resize(...size(n)));
    assert.deepEqual([n.layoutSizingHorizontal, n.layoutSizingVertical, ...(n.type === "TEXT" ? [n.textAutoResize] : [])], expected, name);
  });
});

test("a text gets the height it is given, also when one line is just as high", async () => {
  // Without auto layout around it, the text went on following its lines until after the resize.
  const words = { type: "text", text: "Halaman menu sudah jadi", size: 30, lineHeight: 34 };
  const board = await place({ type: "frame", name: "Board", layout: "none", width: 400, height: 300, children: [{ ...words, width: 200, height: 34 }, words] });
  const [built, later] = board.children;
  assert.deepEqual([built.width, built.height, built.textAutoResize], [200, 34, "NONE"]);
  await update(later, { width: 200, height: 34 });
  assert.deepEqual([later.width, later.height, later.textAutoResize], [200, 34, "NONE"]);
});

test("an instance placed with only a width grows with its text", async () => {
  const main = await place({
    type: "component",
    name: "Order line",
    width: 320,
    padding: 8,
    children: [{ type: "text", name: "Dish", text: "Es teh", width: "fill", size: 16, lineHeight: 24 }],
  });
  const card = await place({ type: "frame", name: "Order", width: 360, children: [{ type: "instance", component: main.id, width: 120 }] });
  const [placed] = card.children;
  assert.deepEqual([placed.width, placed.layoutSizingHorizontal, placed.layoutSizingVertical], [120, "FIXED", "HUG"]);
  await update(placed.children[0], { text: "Nasi ayam goreng sambal terasi" });
  assert.ok(placed.height > 40, `still ${placed.height} px high`);
  await update(placed, { width: 100 });
  assert.equal(placed.layoutSizingVertical, "HUG");
});

// ------------------------------------------------ line weight of icons

const shapesOf = (icon) => icon.findAll((n) => n.type !== "GROUP" && n.type !== "FRAME");
/** Line weight of every shape in an icon, rounded like Figma shows it. */
const weights = (icon) => shapesOf(icon).map((n) => Math.round(n.strokeWeight * 100) / 100);
const sizeOf = (n) => [n.width, n.height].map((v) => Math.round(v * 100) / 100);
/** Test layers made straight in the mock, outside the undo history. */
const make = (work) => figma._test.setup(work);
const shape = (create, parent, props) => {
  const n = create();
  const { width = 24, height = 24, ...rest } = props;
  n.resize(width, height);
  Object.assign(n, rest);
  parent.appendChild(n);
  return n;
};
const INK = { type: "SOLID", visible: true, opacity: 1, blendMode: "NORMAL", color: { r: 0, g: 0, b: 0 } };
const FILLED = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg>';
const GROUPED =
  '<svg width="24" height="24" fill="none" stroke="#000" stroke-width="2"><path d="M4 12h16"/><g stroke-width="3"><path d="M4 6h16"/><g><circle cx="12" cy="12" r="2"/></g></g></svg>';

test("strokeWeight on an svg is the line weight after scaling", async () => {
  const row = await place({
    type: "frame",
    layout: "horizontal",
    children: [
      { type: "svg", icon: "search", width: 16, strokeWeight: 1.5 },
      { type: "svg", icon: "settings", width: 32, strokeWeight: 1.5 },
      { type: "svg", svg: GROUPED, width: 48, strokeWeight: 1.5 },
      { type: "svg", icon: "bell", strokeWeight: 1.5 },
      { type: "svg", icon: "search", width: 16 },
      { type: "svg", svg: FILLED, width: 12, strokeWeight: 1.5 },
    ],
  });
  const [small, large, grouped, unscaled, plain, filled] = row.children;
  assert.deepEqual([small, large, grouped, unscaled].map((icon) => icon.width), [16, 32, 48, 24]);
  assert.ok(shapesOf(small).length > 1, "an icon with several shapes");
  for (const icon of [small, large, grouped, unscaled]) assert.ok(weights(icon).every((w) => w === 1.5), `${icon.name}: ${weights(icon)}`);
  assert.equal(weights(grouped).length, 3, "shapes in groups count too");
  assert.equal(small.strokes.length, 0, "the frame around the icon gets no border");
  assert.ok(weights(plain).every((w) => w === 1.33), "without strokeWeight the lines scale with the icon");
  assert.equal(filled.width, 12);
  assert.deepEqual(shapesOf(filled).map((n) => [n.strokes.length, n.strokeWeight]), [[0, 0.5]], "a filled icon ignores it");
  assert.equal(figma._test.undoDepth(), 1, "one undo step");
});

test("strokeWeight on an svg takes a plain number above 0", async () => {
  for (const [strokeWeight, expected] of [
    [0, /spec\.children\[0\]\.strokeWeight: must be a number of pixels above 0, such as 1\.5, got 0/],
    [-1, /strokeWeight: must be a number of pixels above 0.*got -1/],
    ["1.5", /strokeWeight: must be a number of pixels above 0.*got "1\.5"/],
    [null, /strokeWeight: must be a number of pixels above 0.*got null/],
    [{ variable: "border/1" }, /strokeWeight: must be a number.*the lines of an icon cannot use a variable/],
  ]) {
    await refused("build_design", { spec: { type: "frame", children: [{ type: "svg", icon: "search", strokeWeight }] } }, expected);
  }
  await refused("build_design", { spec: { type: "svg", icon: "search", strokeWidth: 1.5 } }, /spec\.strokeWidth: unknown property for a svg \(did you mean "strokeWeight"\?\)/);
  assert.equal(pageCount(), 0);

  const icon = await place({ type: "svg", icon: "search" });
  for (const strokeWeight of [0, { variable: "border/1" }]) {
    await refused("update_nodes", { updates: [{ nodeId: icon.id, props: { strokeWeight } }] }, /updates\[0\]\.props\.strokeWeight: must be a number of pixels above 0/);
  }
  assert.ok(weights(icon).every((w) => w === 2));
  assert.equal(figma._test.undoDepth(), 1, "only the build");
});

test("update_nodes sets the line weight of an icon that is already there", async () => {
  const icon = await place({ type: "svg", icon: "search", width: 16 });
  await update(icon, { strokeWeight: 1.5 });
  assert.ok(weights(icon).every((w) => w === 1.5), String(weights(icon)));
  assert.equal(icon.strokeWeight, 1 * (16 / 24), "the frame's own border weight is left alone");
  assert.deepEqual(sizeOf(icon), [16, 16]);
  assert.equal(figma._test.undoDepth(), 2, "build + one step for the update");
  figma.triggerUndo();
  assert.ok(weights(icon).every((w) => w === 1.33), "undo brings the old lines back");

  // With a new size in the same call, the weight is the one at the final size.
  await update(icon, { width: 20, strokeWeight: 1.75 });
  assert.deepEqual(sizeOf(icon), [20, 20]);
  assert.ok(weights(icon).every((w) => w === 1.75));
  // Also when the call lists the icon twice, in the unlucky order.
  await run("update_nodes", { updates: [{ nodeId: icon.id, props: { strokeWeight: 1.25 } }, { nodeId: icon.id, props: { width: 40 } }] });
  assert.deepEqual(sizeOf(icon), [40, 40]);
  assert.ok(weights(icon).every((w) => w === 1.25));

  const filled = await place({ type: "svg", svg: FILLED });
  await update(filled, { strokeWeight: 1.5, width: 16 });
  assert.deepEqual([filled.width, filled.strokeWeight, shapesOf(filled)[0].strokes.length], [16, 16 / 24, 0], "a filled icon is only scaled");
  const grouped = await place({ type: "svg", svg: GROUPED });
  await update(grouped, { strokeWeight: 1 });
  assert.deepEqual(weights(grouped), [1, 1, 1]);
});

test("update_nodes recolors an icon, also in an instance, and says what else color is for", async () => {
  await run("define_tokens", { collections: [{ name: "Warna", variables: { "ikon/redup": "#64748B" } }] });
  const paintOf = (shape, field = "strokes") => shape[field].map((p) => [p.color, p.boundVariables?.color?.id]);
  const icon = await place({ type: "svg", icon: "search", color: "#000000" });
  await update(icon, { color: "#FF0000", width: 16, strokeWeight: 1.5 });
  for (const shape of shapesOf(icon)) assert.deepEqual([paintOf(shape), shape.fills.length, shape.strokeWeight], [[[{ r: 1, g: 0, b: 0 }, undefined]], 0, 1.5]);
  assert.deepEqual(icon.fills, [], "the frame around it stays clear");
  figma.triggerUndo();
  assert.deepEqual(paintOf(shapesOf(icon)[0])[0][0], { r: 0, g: 0, b: 0 }, "one undo step");
  await update(icon, { color: { variable: "ikon/redup" } });
  assert.match(paintOf(shapesOf(icon)[0])[0][1], /^VariableID/);

  const component = await place({ type: "component", name: "Tombol", layout: "horizontal", children: [{ type: "svg", icon: "plus", color: "#000000" }] });
  const instance = make(() => component.createInstance());
  await update(instance.children[0], { color: "#FFFFFF" });
  assert.deepEqual(paintOf(shapesOf(instance.children[0])[0])[0][0], { r: 1, g: 1, b: 1 });
  assert.deepEqual(paintOf(shapesOf(component.children[0])[0])[0][0], { r: 0, g: 0, b: 0 }, "the main component keeps its own");

  await refused("update_nodes", { updates: [{ nodeId: component.id, props: { color: "#FFFFFF" } }] }, /props\.color: only texts and icons have a color; use fill/);
});

test("update_nodes scales an icon as a whole and keeps its proportions", async () => {
  const icon = await place({ type: "svg", icon: "search" });
  await update(icon, { width: 16 });
  assert.deepEqual(sizeOf(icon), [16, 16], "one side is enough");
  assert.deepEqual(sizeOf(shapesOf(icon)[0]), [16, 16], "the drawing is scaled, not cropped");
  assert.ok(weights(icon).every((w) => w === 1.33), "as in build_design");
  await update(icon, { width: 48, height: 32 });
  assert.deepEqual(sizeOf(icon), [32, 32], "both sides: the icon fits in the box");

  // Stretched to its parent before: the new size wins over the old mode.
  const list = await place({ type: "frame", width: 24, children: [{ type: "svg", icon: "search" }] });
  const [stretched] = list.children;
  make(() => (stretched.layoutSizingHorizontal = "FILL"));
  await update(stretched, { width: 20 });
  assert.deepEqual([stretched.layoutSizingHorizontal, stretched.width], ["FIXED", 20]);
  await refused("update_nodes", { updates: [{ nodeId: stretched.id, props: { width: "fill" } }] }, /props\.width: icons keep their aspect ratio; give a number of pixels/);
});

test("a small drawing that is not square takes the size it is given", async () => {
  const drawn = async (width, height) => place({ type: "svg", svg: `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none"><path d="M0 0H${width}" stroke="#000000" stroke-width="2"/></svg>` });
  for (const [size, props, expected] of [
    [[64, 24], { width: 64, height: 40 }, [64, 40]],
    [[64, 24], { height: 40 }, [64, 40]],
    [[64, 1], { width: 320 }, [320, 1]],
    [[24, 64], { height: 200 }, [24, 200]],
  ]) {
    const node = await drawn(...size);
    await update(node, props);
    assert.deepEqual(sizeOf(node), expected, JSON.stringify(props));
  }
});

test("a drawing that becomes a frame in the same call is sized as one", async () => {
  const icon = await place({ type: "svg", icon: "search" });
  await run("update_nodes", { updates: [{ nodeId: icon.id, props: { layout: "horizontal", padding: 8 } }, { nodeId: icon.id, props: { width: 40, height: 48 } }] });
  assert.deepEqual(sizeOf(icon), [40, 48]);
  const tile = await place({ type: "svg", icon: "search" });
  await update(tile, { fill: "#EEEEEE", width: 40, height: 48 });
  assert.deepEqual(sizeOf(tile), [40, 48]);
});

test("icons are recognised in the forms Figma files have them", async () => {
  const icons = make(() => {
    const frame = (type, build, props = {}) => {
      const n = type === "component" ? figma.createComponent() : figma.createFrame();
      n.resize(24, 24);
      Object.assign(n, { fills: [], ...props });
      build(n);
      return n;
    };
    const line = { fills: [], strokes: [INK], strokeWeight: 2 };
    return {
      component: frame("component", (n) => shape(figma.createEllipse, n, line)),
      // Lucide's layout-grid, drawn with rectangles, one of them with sides that differ.
      outlines: frame("frame", (n) => {
        shape(figma.createRectangle, n, { ...line, width: 10, height: 10 });
        shape(figma.createRectangle, n, { ...line, width: 10, height: 10 }).strokeTopWeight = 4;
      }),
      wrapped: frame("frame", (n) => {
        const inner = shape(figma.createFrame, n, { fills: [] });
        shape(figma.createEllipse, inner, line);
      }),
      hidden: frame("frame", (n) => shape(figma.createEllipse, n, line), { strokes: [{ ...INK, visible: false }] }),
    };
  });
  assert.equal(shapesOf(icons.outlines)[1].strokeWeight, figma.mixed);
  for (const [name, icon] of Object.entries(icons)) {
    await update(icon, { width: 12, strokeWeight: 1.5 });
    assert.deepEqual(sizeOf(icon), [12, 12], name);
    assert.ok(weights(icon).every((w) => w === 1.5), `${name}: ${weights(icon)}`);
  }
});

test("frames that only look like icons keep their size and border as before", async () => {
  const icon = { type: "svg", icon: "search", width: 24 };
  const outline = { fills: [], strokes: [INK], strokeWeight: 2 };
  const free = (props) => ({ type: "frame", layout: "none", width: 40, height: 40, fill: null, ...props });
  const target = await place(free({ children: [icon] }));
  const row = await place(free({ width: 64, height: 24, children: [icon, { ...icon, x: 32 }] }));
  const button = await place({ type: "frame", padding: 8, children: [icon] });
  const wrapper = await place({ type: "frame", children: [icon] });
  const bar = await place(free({ height: 4, children: [{ type: "rect", width: 40, height: 4, fill: "#E2E8F0" }, { type: "rect", width: 12, height: 4, fill: "#0F172A" }] }));
  const badge = await place(free({ children: [{ type: "text", text: "3" }] }));
  const [picture, chart, tile] = make(() => {
    const surface = (width, height, props) => {
      const n = figma.createFrame();
      n.resize(width, height);
      n.fills = [];
      shape(figma.createEllipse, n, { ...outline, width: 10, height: 10, ...props });
      return n;
    };
    const filled = surface(40, 40);
    filled.fills = [INK];
    const photo = surface(40, 40, { fills: [{ type: "IMAGE", imageHash: "x", scaleMode: "FILL", visible: true }] });
    photo.appendChild(figma.createNodeFromSvg(FILLED).children[0]);
    return [photo, surface(320, 120), filled];
  });
  for (const [name, frame] of Object.entries({ target, row, button, wrapper, bar, badge, picture, chart })) {
    const before = weights(frame);
    const height = frame.height;
    await update(frame, { width: 56, strokeWeight: 3 });
    assert.deepEqual([frame.width, frame.height, frame.strokeWeight], [56, height, 3], `${name}: the frame`);
    assert.deepEqual(weights(frame).filter((w) => !Number.isNaN(w)), before.filter((w) => !Number.isNaN(w)), `${name}: what is in it`);
  }
  // A background makes it a surface that may take any shape, but its lines are still the icon's.
  await update(tile, { width: 56, strokeWeight: 3 });
  assert.deepEqual([tile.width, tile.height, tile.strokeWeight, weights(tile)[0]], [56, 40, 1, 3]);

  // A border, there already or in this call, is what strokeWeight is about.
  const bordered = await place({ type: "svg", icon: "search" });
  await update(bordered, { stroke: "#E2E8F0", strokeWeight: 1 });
  assert.equal(bordered.strokeWeight, 1);
  await update(bordered, { strokeWeight: 3 });
  assert.equal(bordered.strokeWeight, 3);
  assert.ok(weights(bordered).every((w) => w === 2));
  const padded = await place({ type: "svg", icon: "search" });
  await update(padded, { layout: "horizontal", padding: 8, width: 40, height: 48 });
  assert.deepEqual([padded.layoutMode, padded.width, padded.height], ["HORIZONTAL", 40, 48], "auto layout makes it a frame");
});

test("icons in instances point to the main component", async () => {
  const button = await place({ type: "component", name: "Icon button", children: [{ type: "svg", icon: "search" }] });
  const glyph = await place({ type: "component", name: "Glyph", layout: "none", width: 24, height: 24, fill: null, children: [{ type: "svg", icon: "bell" }] });
  const [inside, whole] = make(() => [button.createInstance().children[0], glyph.createInstance()]);
  figma._test.resetUndo();
  const source = button.children[0].id;
  for (const [props, key] of [[{ strokeWeight: 1.5 }, "strokeWeight"], [{ width: 16 }, "width"], [{ height: 16 }, "height"]]) {
    await refused(
      "update_nodes",
      { updates: [{ nodeId: inside.id, props }] },
      new RegExp(`updates\\[0\\]\\.props\\.${key}: this icon is inside an instance of "Icon button"; change it in the main component instead \\(nodeId "${source}"\\)`),
    );
  }
  await refused("update_nodes", { updates: [{ nodeId: whole.id, props: { strokeWeight: 1.5 } }] }, new RegExp(`this icon is an instance of "Glyph"; change it in the main component instead \\(nodeId "${glyph.id}"\\)`));
  assert.ok([inside, whole].every((icon) => weights(icon).every((w) => w === 2)));
  assert.equal(figma._test.undoDepth(), 0, "refused before anything changed");

  // The id it names works.
  await update({ id: source }, { width: 16, strokeWeight: 1.5 });
  assert.ok(weights(button.children[0]).every((w) => w === 1.5));
  await update(glyph, { strokeWeight: 1.5 });
  assert.ok(weights(glyph).every((w) => w === 1.5));

  make(() => (button._p.remote = true));
  await refused("update_nodes", { updates: [{ nodeId: inside.id, props: { strokeWeight: 1 } }] }, /inside an instance of "Icon button", whose main component is not in this file; change it there, or detach the instance/);
});

// ------------------------------------------------------------ text case

test("textCase sets the case of a text and of its spans", async () => {
  const frame = await place({
    type: "frame",
    children: [
      { type: "text", text: "Overview" },
      ...["none", "upper", "lower", "title"].map((textCase) => ({ type: "text", text: "Overview", textCase })),
      { type: "text", textCase: "upper", spans: [{ text: "New " }, { text: "iPhone", weight: 700, textCase: "none" }] },
    ],
  });
  assert.deepEqual(frame.children.slice(0, 5).map((t) => t.textCase), ["ORIGINAL", "ORIGINAL", "UPPER", "LOWER", "TITLE"]);
  const spans = frame.children[5];
  assert.equal(spans.textCase, figma.mixed);
  assert.deepEqual([spans.getRangeTextCase(0, 4), spans.getRangeTextCase(4, 10)], ["UPPER", "ORIGINAL"]);
  assert.equal(spans.characters, "New iPhone", "the characters stay as typed");
  assert.equal(figma._test.undoDepth(), 1, "one undo step");

  for (const [spec, expected] of [
    [{ type: "text", text: "a", textCase: "uppercase" }, /spec\.children\[0\]\.textCase: must be one of "none", "upper", "lower", "title", got "uppercase"/],
    [{ type: "text", spans: [{ text: "a", textCase: "UPPER" }] }, /spec\.children\[0\]\.spans\[0\]\.textCase: must be one of/],
    [{ type: "text", text: "a", textTransform: "upper" }, /textTransform: unknown property for a text \(did you mean "textCase"\?\)/],
    [{ type: "rect", width: 4, height: 4, textCase: "upper" }, /textCase: unknown property for a rect/],
  ]) {
    await refused("build_design", { spec: { type: "frame", children: [spec] } }, expected);
  }
});

test("update_nodes changes textCase, with every font of the text loaded first", async () => {
  const text = await place({ type: "text", spans: [{ text: "Total " }, { text: "balance", weight: 700 }] });
  figma._test.loadedFonts.clear();
  await update(text, { textCase: "upper" });
  assert.equal(text.textCase, "UPPER");
  assert.equal(text.fontName, figma.mixed, "nothing else changed");
  assert.equal(figma._test.undoDepth(), 2, "build + one step for the update");
  figma.triggerUndo();
  assert.equal(text.textCase, "ORIGINAL");

  await update(text, { spans: [{ text: "Total", textCase: "title" }, { text: " due" }] });
  assert.equal(text.textCase, figma.mixed);
  await update(text, { textCase: "none" });
  assert.equal(text.textCase, "ORIGINAL", "whole-node case replaces the case of its parts");
  await refused("update_nodes", { updates: [{ nodeId: text.id, props: { textCase: "caps" } }] }, /textCase/);
});

test("textStyle brings its own text case", async (t) => {
  await loadFonts(figma, ["Regular", "Bold"]);
  const [caps, plain] = make(() => {
    const style = (name, textCase) =>
      figma._test.makeStyle("TEXT", name, { fontName: { family: "Inter", style: "Bold" }, fontSize: 12, lineHeight: { unit: "PIXELS", value: 16 }, letterSpacing: { unit: "PERCENT", value: 4 }, textCase });
    return [style("Label/Caps", "UPPER"), style("Label/Plain", "ORIGINAL")];
  });
  t.after(() => make(() => [caps, plain].forEach((style) => style.remove())));

  await refused(
    "build_design",
    { spec: { type: "text", text: "a", textStyle: "Label/Caps", textCase: "none" } },
    /spec\.textCase: textStyle already sets the font, size, line height, letter spacing and text case; remove this or the textStyle/,
  );
  const label = await place({ type: "text", text: "Overview", textStyle: "Label/Caps" });
  assert.equal(label.textCase, "UPPER");
  await refused("update_nodes", { updates: [{ nodeId: label.id, props: { textStyle: "Label/Plain", textCase: "upper" } }] }, /props\.textCase: textStyle already sets/);
  await update(label, { textStyle: "Label/Plain" });
  assert.equal(label.textCase, "ORIGINAL");

  // Everything that lists or exports text styles says so when one changes the case.
  const styles = (await run("get_styles", {})).textStyles;
  assert.deepEqual(styles.map((s) => [s.name, s.textCase]), [["Label/Caps", "UPPER"], ["Label/Plain", undefined]]);
  const css = textOf(await server.call("export_tokens", { format: "css" }));
  assert.match(css, /\.label-caps \{[^}]*text-transform: uppercase;\n\}/);
  assert.equal(css.match(/text-transform/g).length, 1, "only where the case is not the default");
  assert.match(textOf(await server.call("export_tokens", { format: "tailwind" })), /\/\* text-label-caps also needs the class "uppercase" \*\//);
  const json = JSON.parse(textOf(await server.call("export_tokens", { format: "json" })))["Text styles"].Label;
  assert.deepEqual([json.Caps.$value.textTransform, json.Plain.$value.textTransform], ["uppercase", undefined]);
  assert.deepEqual((await run("audit_design_system", {})).duplicateStyles?.items ?? [], [], "two styles that differ in case are no duplicates");

  // fix_design may only apply a style that changes nothing people see.
  const typed = await place({ type: "frame", children: [{ type: "text", text: "Overview", weight: 700, size: 12, lineHeight: 16, letterSpacing: "4%" }] });
  const fixed = await run("fix_design", { nodeId: typed.id, rules: ["unstyled-text"] });
  assert.deepEqual(fixed.fixes.map((f) => f.change), ['Text style "Label/Plain"']);
  assert.equal(typed.children[0].textCase, "ORIGINAL");
});

test("reading a design shows the text case", async () => {
  const frame = await place({
    type: "frame",
    children: [
      { type: "text", text: "Overview", textCase: "upper" },
      { type: "text", text: "Overview" },
      { type: "text", spans: [{ text: "New ", textCase: "upper" }, { text: "today" }] },
      { type: "text", text: "all plans", textCase: "title" },
      { type: "text", text: "Overview", textCase: "lower" },
    ],
  });
  const read = await run("get_node", { nodeId: frame.id, depth: 1 });
  assert.deepEqual(read.children.map((c) => c.textCase), ["UPPER", undefined, "mixed", "TITLE", "LOWER"]);

  const { tree } = await run("get_code_context", { nodeId: frame.id });
  const [upper, plain, mixed, title, lower] = tree.children;
  assert.match(upper.css, /text-transform: uppercase/);
  assert.equal(upper.text, "Overview");
  assert.doesNotMatch(plain.css, /text-transform/);
  assert.match(title.css, /text-transform: capitalize/);
  assert.match(lower.css, /text-transform: lowercase/);
  assert.doesNotMatch(mixed.css, /text-transform/);
  assert.deepEqual(mixed.spans.map((s) => [s.text, s.textTransform]), [["New ", "uppercase"], ["today", undefined]]);
});

test("sync_copy says when a text loses the case of its parts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "figma-bridge-copy-"));
  try {
    const frame = await place({ type: "frame", children: [{ type: "text", spans: [{ text: "New ", textCase: "upper" }, { text: "today" }] }] });
    const path = join(dir, "copy.json");
    writeFileSync(path, JSON.stringify([{ id: frame.children[0].id, text: "Baru hari ini" }]));
    const applied = await run("sync_copy", { action: "apply", path });
    assert.match(applied.changes[0].note, /several styles in one text/);
    assert.equal(frame.children[0].textCase, "UPPER");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("several texts that fill the same column all wrap at its width", async () => {
  const text = "Kontrol rutin bersama dokter penyakit dalam di lantai dua gedung utama";
  const row = await place({
    type: "frame",
    width: 390,
    layout: "vertical",
    children: [{ type: "frame", layout: "horizontal", width: "fill", height: "hug", gap: 12, children: [{ type: "rect", width: 48, height: 48 }, { type: "frame", width: "fill", height: "hug", children: [{ type: "text", text, width: "fill" }, { type: "text", text, width: "fill" }] }] }],
  });
  const column = row.children[0].children[1];
  assert.equal(column.height, column.children[0].height + column.children[1].height);
  assert.equal(row.height, column.height);
});
