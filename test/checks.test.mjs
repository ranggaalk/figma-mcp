// check_design, the automatic check in build_design / update_nodes, and find_nodes.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, loadFonts, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3906);
let server;
let plugin;
let figma;

const check = async (nodeId, extra = {}) => jsonOf(await server.call("check_design", { nodeId, ...extra }));
const rules = (report) => report.issues.map((i) => i.rule);

before(async () => {
  server = await startServer({ port: PORT });
  figma = createMockFigma();
  await loadFonts(figma, ["Regular", "Bold"]);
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

/** A white screen frame without auto layout, for placing test content. */
function screen(build) {
  return figma._test.setup(() => {
    const frame = figma.createFrame();
    frame.name = "Screen";
    frame.resize(400, 400);
    frame.clipsContent = false;
    const ids = build(frame) || {};
    return { screen: frame.id, ...ids };
  });
}

function text(parent, characters, { name = "Label", size = 16, color = "#111111" } = {}) {
  const t = figma.createText();
  t.name = name;
  t.characters = characters;
  t.fontSize = size;
  t.fills = [figma.util.solidPaint(color)];
  parent.appendChild(t);
  return t;
}

test("finds the auto-layout frame left at the default 100 px", async () => {
  const ids = screen((s) => {
    const row = figma.createFrame();
    row.name = "Divider";
    row.fills = [];
    row.layoutMode = "HORIZONTAL"; // the counter axis stays fixed at 100
    s.appendChild(row);
    text(row, "or");
    return { row: row.id };
  });
  const report = await check(ids.screen);
  const issue = report.issues.find((i) => i.rule === "default-size");
  assert.ok(issue, JSON.stringify(report));
  assert.equal(issue.nodeId, ids.row);
  assert.equal(issue.path, "Screen / Divider");
  assert.match(issue.message, /Height is still Figma's default 100 px/);
  assert.match(issue.suggestion, /"hug"/);
});

test("finds text that does not fit its fixed box, and missing fonts", async () => {
  const ids = screen((s) => {
    const t = text(s, "A rather long sentence that cannot fit into ten pixels of height.");
    t.resize(100, 10);
    const missing = text(s, "Legacy", { name: "Legacy" });
    figma._test.forceFont(missing, { family: "Comic Neue", style: "Bold" });
    return { overflow: t.id, missing: missing.id };
  });
  const report = await check(ids.screen);
  const overflow = report.issues.find((i) => i.rule === "text-overflow");
  assert.equal(overflow.severity, "error");
  assert.equal(overflow.nodeId, ids.overflow);
  const missing = report.issues.find((i) => i.rule === "missing-font");
  assert.equal(missing.nodeId, ids.missing);
  assert.equal(report.issues[0].severity, "error", "errors come first");
});

test("letters that reach out of their box are not text that does not fit", async () => {
  // Found in Figma: "Halaman menu sudah jadi" at 30 px was reported, for the tail of its "j".
  const line = (text, size, more = {}) => ({ type: "text", text, size, ...more });
  const spec = {
    type: "frame",
    name: "Screen",
    width: 400,
    padding: 24,
    fill: "#FFFFFF",
    children: [
      { type: "frame", name: "Tight", children: [line("jadi", 30), line("jumlah", 64)] },
      { type: "frame", name: "Set solid", children: [line("Halaman", 60, { lineHeight: 60 }), line("menu", 60, { lineHeight: 30 })] },
      line("Harga", 40, { width: 300, height: 40, lineHeight: 40, name: "Fixed box, one line" }),
    ],
  };
  const built = jsonOf(await server.call("build_design", { spec }));
  assert.equal(built.check, undefined, JSON.stringify(built.check));
  const j = figma.currentPage.findOne((n) => n.characters === "jumlah");
  assert.ok(j.absoluteBoundingBox.x - j.absoluteRenderBounds.x > 1, "the letter does reach out");

  // A second line that has no room is still an error, also in a text with several sizes.
  const boxed = (more) => server.call("build_design", { spec: { type: "frame", height: 200, children: [{ type: "text", size: 16, lineHeight: 24, width: 150, height: 24, ...more }] } });
  for (const more of [{ text: "Dua harga berubah lagi" }, { spans: [{ text: "Dua ", size: 20 }, { text: "harga berubah lagi" }] }]) {
    const { nodes, check } = jsonOf(await boxed(more));
    const text = await figma.getNodeByIdAsync(nodes[1].id);
    assert.equal(text.absoluteRenderBounds.height, 48, "two lines");
    assert.equal(check?.problems[0].rule, "text-overflow", JSON.stringify(more));
  }
});

/** One text of 40 px (22 px a letter in the mock) on a screen; what the check says about it. */
const narrow = (characters, width, props = {}) => {
  const ids = screen((s) => {
    const t = text(s, characters, { size: 40, name: "Price" });
    const { height, ...rest } = props;
    if (width) t.resize(width, t.height);
    if (height) t.resize(width, height);
    Object.assign(t, rest);
    return { text: t.id };
  });
  return check(ids.screen, { minSeverity: "error" }).then((report) => report.issues.filter((i) => i.nodeId === ids.text));
};
const SHADOW = [{ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.3 }, offset: { x: 0, y: 8 }, radius: 60, spread: 0, visible: true, blendMode: "NORMAL" }];

test("finds words that come apart in a box that is too narrow for them", async () => {
  // Found in Figma: "Rp120.000" in 10 px runs downwards, one letter on a line, and nothing sticks out.
  const [issue, ...more] = await narrow("Rp120.000", 10);
  assert.deepEqual([issue.rule, issue.severity, more.length], ["text-overflow", "error", 0]);
  assert.equal(issue.message, "Its words come apart, with a few letters on each line: the box is only 10 px wide.");
  assert.match(issue.suggestion, /wider box, width "hug"/);

  const broken = {
    "one letter fits": ["Rp120.000", 30],
    "two letters fit": ["Rp120.000", 45],
    "a word of two letters": ["Ya", 10],
    "a number": ["12", 25],
    "several words": ["Halaman menu", 10],
    "a word with a hyphen": ["nasi-ayam", 10],
    "a line height in pixels": ["Menu", 10, { lineHeight: { unit: "PIXELS", value: 60 } }],
    "a line height in percent": ["Menu", 10, { lineHeight: { unit: "PERCENT", value: 100 } }],
    "space between paragraphs": ["Menu\nHarga", 10, { paragraphSpacing: 30 }],
    "a box with room for one line": ["Rp120.000", 10, { height: 48 }],
    "a box that is higher than its text": ["Rp120.000", 10, { height: 900 }],
    "a shadow": ["Rp120.000", 10, { effects: SHADOW }],
    "one word among others that fit": ["a b keranjang", 30],
    "syllables": ["Halaman menu", 60],
  };
  for (const [name, args] of Object.entries(broken)) {
    const found = await narrow(...args);
    assert.deepEqual(found.map((i) => i.message.slice(0, 21)), ["Its words come apart,"], name);
  }
});

test("lines that end between words, or where the writer ended them, are not words that come apart", async () => {
  const whole = {
    "a text that hugs": ["Rp120.000", 0],
    "a box as wide as the word": ["Menu", 90],
    "one letter": ["R", 4],
    "words of one letter": ["a b c d", 10],
    "short words, each on its line": ["di ke ya", 46],
    "a line break after every letter": ["M\nE\nN\nU", 24],
    "with space between them": ["M\nE\nN\nU", 24, { paragraphSpacing: 60 }],
    "empty lines": ["Ya\n\n\n\nOK", 46],
    "parts of a date": ["2026-12-29", 112],
    "a script that breaks anywhere": ["メニュー表", 40],
    "emoji": ["🙂🙂🙂", 40],
    "one line in a high box": ["OK", 46, { height: 400 }],
    "the same in a high box, with space between them": ["M\nE\nN\nU\nOK", 50, { paragraphSpacing: 60, height: 900 }],
    "words of one and two letters in a high box": ["a b c d e fg", 30, { height: 900 }],
    "very open lines in a high box": ["di ke", 46, { lineHeight: { unit: "PIXELS", value: 200 }, height: 900 }],
    "very open lines": ["OK", 46, { lineHeight: { unit: "PIXELS", value: 200 } }],
    "a long address in a column": ["https://example.com/menu/nasi-ayam-goreng-sambal", 220],
    "nothing at all": ["", 10],
    "only spaces": ["   ", 10],
  };
  for (const [name, args] of Object.entries(whole)) assert.deepEqual((await narrow(...args)).map((i) => i.message), [], name);
});

test("very tall letters and lines are not taken for more lines", async () => {
  // Heights in font sizes, measured in Figma: of the box, and of the letters from top to bottom.
  const measured = {
    "Playwrite CL, fj, line height 100%": ["fj", 55, 1, 1.8, { lineHeight: { unit: "PERCENT", value: 100 } }],
    "Playwrite CL, ill": ["ill", 80, 2.225, 1.17],
    "Amiri Quran, three words": ["di ke ya", 55, 7.35, 5.6],
  };
  for (const [name, [characters, width, box, letters, props = {}]] of Object.entries(measured)) {
    const ids = screen((s) => {
      const t = text(s, characters, { size: 40 });
      t.resize(width, t.height);
      Object.assign(t, props);
      Object.defineProperties(t, {
        height: { configurable: true, value: box * 40 },
        fillGeometry: { configurable: true, value: [{ windingRule: "NONZERO", data: `M0 0 L20 0 L20 ${letters * 40} L0 ${letters * 40} Z` }] },
      });
    });
    assert.deepEqual((await check(ids.screen, { minSeverity: "error" })).issues, [], name);
  }
});

test("a text squeezed by its row is reported as soon as it is built, and is not repaired by making it higher", async () => {
  const row = (extra) => ({
    type: "frame", name: "Row", layout: "horizontal", width: 200, height: 40, clip: true, fill: "#FFFFFF",
    children: [{ type: "rect", name: "Photo", width: 190, height: 24, fill: "#DDDDDD" }, { type: "text", name: "Price", text: "Rp120.000", size: 16, width: "fill", ...extra }],
  });
  for (const extra of [{}, { height: 24 }]) {
    const { nodes, check: found } = jsonOf(await server.call("build_design", { spec: row(extra) }));
    const price = nodes.find((n) => n.name === "Price").id;
    const problem = found.problems.find((p) => p.rule === "text-overflow");
    assert.deepEqual([problem?.nodeId, problem?.severity], [price, "error"]);
    assert.match(problem.message, /come apart.*only 10 px wide/);

    const { height, textAutoResize } = await figma.getNodeByIdAsync(price);
    const fixed = jsonOf(await server.call("fix_design", { nodeId: nodes[0].id, rules: ["text-overflow"] }));
    assert.equal(fixed.fixed, 0);
    assert.match(JSON.stringify(fixed.needsDecision), /too narrow for its words; make it wider/);
    const after = await figma.getNodeByIdAsync(price);
    assert.deepEqual([after.height, after.textAutoResize], [height, textAutoResize], "left as it was");
  }
});

test("the outlines of a text are read only where its box is narrow", async () => {
  // In Figma those of a text with 5000 letters are 4 MB and take 0.1 s.
  const reads = async (width, characters = "Halaman menu sudah jadi. ".repeat(20)) => {
    let times = 0;
    const ids = screen((s) => {
      const t = text(s, characters);
      if (width) t.resize(width, t.height);
      const outlines = t.fillGeometry;
      Object.defineProperty(t, "fillGeometry", { configurable: true, get: () => (times++, outlines) });
    });
    await check(ids.screen);
    return times;
  };
  assert.equal(await reads(300), 0);
  assert.equal(await reads(10), 1);
  assert.equal(await reads(0, "OK"), 0, "a text that hugs is never broken");
  assert.equal(await reads(4, "R"), 0, "one letter cannot be");
});

test("finds clipped content and children sticking out of auto layout", async () => {
  const ids = screen((s) => {
    const clip = figma.createFrame();
    clip.name = "Clip";
    clip.resize(100, 50);
    clip.clipsContent = true;
    s.appendChild(clip);
    const wide = figma.createRectangle();
    wide.name = "Wide";
    wide.resize(200, 20);
    clip.appendChild(wide);

    const stack = figma.createFrame();
    stack.name = "Stack";
    stack.clipsContent = false;
    stack.layoutMode = "VERTICAL";
    stack.layoutSizingHorizontal = "FIXED";
    stack.resize(100, 100);
    stack.layoutSizingVertical = "HUG";
    s.appendChild(stack);
    const big = figma.createRectangle();
    big.name = "Big";
    big.resize(300, 20);
    stack.appendChild(big);
    return { wide: wide.id, big: big.id };
  });
  const report = await check(ids.screen);
  assert.equal(report.issues.find((i) => i.rule === "clipped").nodeId, ids.wide);
  assert.equal(report.issues.find((i) => i.rule === "overflow").nodeId, ids.big);
});

test("finds children cut off by a component set left at a fixed height", async () => {
  // Found in Figma: turning on auto layout with padding for a component set
  // kept its old height, cutting the variants off. Render bounds of clipped
  // content are already clipped, so only the layout box shows the problem.
  const ids = screen((s) => {
    const a = figma.createComponent();
    a.name = "Variant=A";
    a.resize(90, 46);
    const b = figma.createComponent();
    b.name = "Variant=B";
    b.resize(90, 46);
    const set = figma.combineAsVariants([a, b], s);
    set.name = "Button";
    set.resize(212, 48);
    set.layoutMode = "HORIZONTAL";
    set.layoutSizingVertical = "FIXED";
    set.paddingTop = set.paddingBottom = set.paddingLeft = set.paddingRight = 16;
    set.itemSpacing = 16;
    return { a: a.id };
  });
  const report = await check(ids.screen);
  const clipped = report.issues.filter((i) => i.rule === "clipped");
  assert.ok(clipped.some((i) => i.nodeId === ids.a), JSON.stringify(report.issues));
});

test("shadows that extend past a parent are not overflow", async () => {
  // Found in Figma: cards with a drop shadow were reported as sticking out,
  // because render bounds include the shadow.
  const out = jsonOf(
    await server.call("build_design", {
      spec: {
        type: "frame",
        width: 390,
        padding: 24,
        children: [
          {
            type: "frame",
            name: "Section",
            width: "fill",
            children: [{ type: "frame", name: "Card", width: "fill", padding: 16, shadow: { y: 2, blur: 8 }, children: [{ type: "text", text: "Row" }] }],
          },
        ],
      },
    }),
  );
  assert.equal(out.check, undefined, JSON.stringify(out.check));
  const card = await figma.getNodeByIdAsync(out.nodes[2].id);
  assert.ok(card.absoluteRenderBounds.width > card.width, "the mock draws the shadow outside the box, as Figma does");
});

test("flags low text contrast against the background it sits on", async () => {
  const ids = screen((s) => {
    const pale = text(s, "Pale", { name: "Pale", color: "#CCCCCC" });
    const dark = text(s, "Dark", { name: "Dark", color: "#111111" });
    const banner = figma.createFrame();
    banner.name = "Banner";
    banner.fills = [figma.util.solidPaint("#1E293B")];
    s.appendChild(banner);
    const onDark = text(banner, "Light on dark", { name: "OnDark", color: "#FFFFFF" });
    const big = text(s, "Large and grey", { name: "Large", color: "#949494", size: 28 });
    return { pale: pale.id, dark: dark.id, onDark: onDark.id, big: big.id };
  });
  const report = await check(ids.screen);
  const contrast = report.issues.filter((i) => i.rule === "contrast");
  assert.deepEqual(contrast.map((i) => i.nodeId), [ids.pale]);
  assert.match(contrast[0].message, /Contrast 1\.6\d?:1 against #FFFFFF is below WCAG AA \(4\.5:1/);
});

test("design-token rules only apply when the file has tokens", async () => {
  const plain = screen((s) => {
    const box = figma.createRectangle();
    box.fills = [figma.util.solidPaint("#4F46E5")];
    s.appendChild(box);
  });
  assert.ok(!rules(await check(plain.screen)).some((r) => r === "off-palette" || r === "unlinked-token"));

  const style = figma._test.makeStyle("PAINT", "Brand/Primary", { paints: [figma.util.solidPaint("#4F46E5")] });
  figma._test.makeStyle("TEXT", "Body", { fontName: { family: "Inter", style: "Regular" }, fontSize: 16, lineHeight: { unit: "AUTO" }, letterSpacing: { unit: "PERCENT", value: 0 } });
  try {
    const ids = screen((s) => {
      const same = figma.createRectangle();
      same.name = "Same";
      same.fills = [figma.util.solidPaint("#4F46E5")];
      s.appendChild(same);
      const other = figma.createRectangle();
      other.name = "Other";
      other.fills = [figma.util.solidPaint("#123456")];
      s.appendChild(other);
      const linked = figma.createRectangle();
      linked.name = "Linked";
      s.appendChild(linked);
      return { same: same.id, other: other.id, linked: linked.id };
    });
    const linked = await figma.getNodeByIdAsync(ids.linked);
    await figma._test.setup(() => linked.setFillStyleIdAsync(style.id));
    const report = await check(ids.screen);
    const unlinked = report.issues.find((i) => i.rule === "unlinked-token");
    assert.equal(unlinked.nodeId, ids.same);
    assert.match(unlinked.message, /equals style "Brand\/Primary"/);
    assert.ok(report.issues.some((i) => i.rule === "off-palette" && i.nodeId === ids.other));
    assert.ok(!report.issues.some((i) => i.nodeId === ids.linked), "linked colors are fine");

    const withText = screen((s) => text(s, "Hello"));
    assert.ok(rules(await check(withText.screen)).includes("unstyled-text"));
    const errorsOnly = await check(ids.screen, { minSeverity: "warning" });
    assert.ok(!errorsOnly.issues.some((i) => i.severity === "info"));
  } finally {
    for (const s of [...(await figma.getLocalPaintStylesAsync()), ...(await figma.getLocalTextStylesAsync())]) s.remove();
  }
});

test("finds copies that kept the colors of another variable mode; h.refreshVariables and h.clone fix it", async () => {
  // Found in Figma: clone() a node out of a Dark frame into a Light one and it stays dark,
  // in `fills` and on screen, although its variable binding is intact.
  let theme;
  const made = [];
  const ids = figma._test.setup(() => {
    theme = figma._test.makeCollection("Theme");
    const light = theme.modes[0].modeId;
    theme.renameMode(light, "Light");
    const dark = theme.addMode("Dark");
    const variable = (name, lightHex, darkHex) => {
      const v = figma._test.makeVariable(name, theme, "COLOR");
      v.setValueForMode(light, { ...figma.util.rgb(lightHex), a: 1 });
      v.setValueForMode(dark, { ...figma.util.rgb(darkHex), a: 1 });
      made.push(v);
      return v;
    };
    const bg = variable("bg/canvas", "#FFFFFF", "#0D1117");
    const fg = variable("text/primary", "#1F2328", "#E6EDF3");
    const bind = (v) => [figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#000000"), "color", v)];

    const darkFrame = figma.createFrame();
    darkFrame.name = "Landing (dark)";
    darkFrame.resize(400, 300);
    darkFrame.fills = bind(bg);
    darkFrame.setExplicitVariableModeForCollection(theme, dark);
    const card = figma.createFrame();
    card.name = "Card";
    card.resize(300, 120);
    card.fills = bind(bg);
    darkFrame.appendChild(card);
    for (const [i, words] of ["Capacity from people", "not only providers"].entries()) {
      const t = text(card, words, { name: `Line ${i + 1}` });
      t.fills = bind(fg);
      t.y = i * 30;
    }
    const lightFrame = figma.createFrame();
    lightFrame.name = "Landing V2 (light)";
    lightFrame.resize(400, 300);
    lightFrame.x = 500;
    lightFrame.fills = bind(bg);
    return { dark: darkFrame.id, card: card.id, light: lightFrame.id };
  });
  const hexOf = async (id) => {
    const node = await figma.getNodeByIdAsync(id);
    const { r, g, b } = node.fills[0].color;
    return "#" + [r, g, b].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
  };
  try {
    assert.equal(await hexOf(ids.card), "#0D1117", "bound colors follow the frame's mode");
    assert.ok(!rules(await check(ids.dark)).includes("stale-variable"));

    const cloned = await server.call("execute_code", {
      code: `const card = await figma.getNodeByIdAsync("${ids.card}"); const copy = card.clone(); (await figma.getNodeByIdAsync("${ids.light}")).appendChild(copy); return copy;`,
    });
    const copyId = jsonOf(cloned).result.id;
    assert.equal(await hexOf(copyId), "#0D1117", "the copy still has the dark color");
    const stale = (await check(ids.light)).issues.filter((i) => i.rule === "stale-variable");
    assert.equal(stale.length, 1, "one report for the subtree, not one per layer");
    assert.equal(stale[0].nodeId, copyId);
    assert.equal(stale[0].severity, "warning");
    assert.match(stale[0].message, /Fill is bound to variable "bg\/canvas" but still shows #0D1117; in this frame's mode the variable is #FFFFFF/);
    assert.match(stale[0].suggestion, /h\.refreshVariables/);

    const refreshed = await server.call("execute_code", { code: `return await h.refreshVariables("${copyId}");` });
    assert.equal(jsonOf(refreshed).result, 1, "one collection with more than one mode");
    assert.equal(await hexOf(copyId), "#FFFFFF");
    assert.deepEqual((await figma.getNodeByIdAsync(copyId)).explicitVariableModes, {}, "no explicit mode is left behind");
    assert.ok(!rules(await check(ids.light)).includes("stale-variable"));

    // h.clone does both steps, into another parent or next to the original.
    const safe = await server.call("execute_code", {
      code: [
        `const moved = await h.clone("${ids.card}", { parent: "${ids.light}", index: 0 });`,
        `const beside = await h.clone("${ids.card}");`,
        "return { moved: moved.id, movedIndex: moved.parent.children.indexOf(moved), beside: beside.id, besideIndex: beside.parent.children.indexOf(beside) };",
      ].join("\n"),
    });
    assert.equal(safe.isError, undefined, textOf(safe));
    const out = jsonOf(safe).result;
    assert.equal(out.movedIndex, 0);
    assert.equal(out.besideIndex, 1, "right after the original");
    assert.equal(await hexOf(out.moved), "#FFFFFF");
    assert.equal(await hexOf(out.beside), "#0D1117", "a copy in the same frame keeps that frame's mode");
    assert.ok(!rules(await check(ids.light)).includes("stale-variable"));

    // A frame with its own explicit mode gets that mode back after the refresh.
    const pinned = await server.call("execute_code", {
      code: `const n = await figma.getNodeByIdAsync("${ids.dark}"); await h.refreshVariables(n); return n.explicitVariableModes;`,
    });
    assert.deepEqual(Object.values(jsonOf(pinned).result), [theme.modes[1].modeId]);
    assert.equal(await hexOf(ids.card), "#0D1117");
  } finally {
    figma._test.setup(() => {
      for (const v of made) v.remove();
      theme.remove();
    });
  }
});

test("finds layers that ended up completely outside their frame", async () => {
  const ids = screen((s) => {
    const win = figma.createFrame();
    win.name = "Window";
    win.layoutMode = "VERTICAL";
    win.resize(200, 100);
    win.clipsContent = false;
    s.appendChild(win);
    const place = (name, x, y, w = 200, h = 20) => {
      const r = figma.createRectangle();
      r.name = name;
      win.appendChild(r);
      r.layoutPositioning = "ABSOLUTE";
      r.resize(w, h);
      r.x = x;
      r.y = y;
      return r.id;
    };
    const lost = place("Highlight", 200, 10); // starts exactly where the frame ends
    place("Badge", 180, -8, 40, 16); // overlaps the corner on purpose
    place("Inside", 10, 10, 50, 20);

    const clip = figma.createFrame();
    clip.name = "Viewport";
    clip.resize(100, 100);
    clip.x = 250;
    clip.clipsContent = true;
    s.appendChild(clip);
    const hidden = figma.createRectangle();
    hidden.name = "Offscreen";
    clip.appendChild(hidden);
    hidden.x = 140;
    return { lost, hidden: hidden.id };
  });
  const report = await check(ids.screen);
  const outside = report.issues.filter((i) => i.rule === "outside-parent");
  assert.deepEqual(outside.map((i) => i.nodeId), [ids.lost]);
  assert.match(outside[0].message, /Lies completely outside its parent "Window"/);
  const clipped = report.issues.filter((i) => i.rule === "clipped");
  assert.deepEqual(clipped.map((i) => i.nodeId), [ids.hidden]);
  assert.match(clipped[0].message, /Hidden: it lies completely outside "Viewport"/);
});

test("default layer names are reported, instance contents are not", async () => {
  const ids = screen((s) => {
    const unnamed = figma.createFrame();
    unnamed.name = "Frame 12";
    unnamed.resize(10, 10);
    s.appendChild(unnamed);
    const component = figma.createComponent();
    component.name = "Chip";
    component.resize(20, 20);
    const inner = figma.createRectangle();
    inner.name = "Rectangle 3";
    inner.resize(10, 10);
    component.appendChild(inner);
    const instance = component.createInstance();
    s.appendChild(instance);
    return { unnamed: unnamed.id };
  });
  const report = await check(ids.screen);
  const names = report.issues.filter((i) => i.rule === "default-name");
  assert.deepEqual(names.map((i) => i.nodeId), [ids.unnamed]);
});

test("build_design and update_nodes report problems right away", async () => {
  const bad = jsonOf(
    await server.call("build_design", {
      // The frame is taller than the text box, so the overflow is drawn (a clipping
      // edge exactly at the text's edge would hide it from render bounds too).
      spec: { type: "frame", height: 200, children: [{ type: "text", text: "Far too much text for this tiny box", width: 60, height: 10 }] },
    }),
  );
  assert.equal(bad.check.problems[0].rule, "text-overflow");
  assert.equal(bad.check.problems[0].nodeId, bad.nodes[1].id);

  const good = jsonOf(await server.call("build_design", { spec: { type: "frame", padding: 16, children: [{ type: "text", text: "Fine" }] } }));
  assert.equal(good.check, undefined, "no check field when nothing is wrong");

  const updated = jsonOf(await server.call("update_nodes", { updates: [{ nodeId: good.nodes[1].id, props: { color: "#EEEEEE" } }] }));
  assert.equal(updated.check.problems[0].rule, "contrast");
});

test("check_design checks the selection by default and refuses whole pages", async () => {
  const ids = screen(() => {});
  figma.currentPage.selection = [await figma.getNodeByIdAsync(ids.screen)];
  assert.equal((await check(undefined)).root.id, ids.screen);
  const page = await server.call("check_design", { nodeId: "0:1" });
  assert.match(textOf(page), /not a whole page/);
});

test("find_nodes searches by name, text and type, in a node or across pages", async () => {
  const ids = screen((s) => {
    const card = figma.createFrame();
    card.name = "Pricing card";
    s.appendChild(card);
    text(card, "Upgrade to Pro", { name: "Title" });
    text(card, "Cancel anytime", { name: "Note" });
    const other = figma.createPage();
    other.name = "Archive";
    const old = figma.createFrame();
    old.name = "Old pricing card";
    other.appendChild(old);
    return { card: card.id };
  });

  const byName = jsonOf(await server.call("find_nodes", { query: "pricing" }));
  assert.deepEqual(byName.nodes.map((n) => n.name), ["Pricing card"]);
  assert.equal(byName.nodes[0].path, "Screen");

  const byText = jsonOf(await server.call("find_nodes", { text: "upgrade" }));
  assert.equal(byText.nodes[0].name, "Title");
  assert.equal(byText.nodes[0].characters, "Upgrade to Pro");

  const texts = jsonOf(await server.call("find_nodes", { types: ["text"], withinNodeId: ids.card }));
  assert.deepEqual(texts.nodes.map((n) => n.name), ["Title", "Note"]);

  const everywhere = jsonOf(await server.call("find_nodes", { query: "pricing", allPages: true }));
  assert.deepEqual(everywhere.nodes.map((n) => [n.name, n.page]), [["Pricing card", "Page 1"], ["Old pricing card", "Archive"]]);

  const limited = jsonOf(await server.call("find_nodes", { types: ["TEXT"], limit: 1 }));
  assert.equal(limited.total, 2);
  assert.equal(limited.omitted, 1);

  const wrong = await server.call("find_nodes", { text: "x", types: ["FRAME"] });
  assert.match(textOf(wrong), /"text" only matches TEXT nodes/);
});
