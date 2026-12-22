// The design system tools: define_tokens, export_tokens, audit_design_system,
// find_usages, replace_usages, fix_design, list_fonts, find_icons.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, loadFonts, ROOT, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3908);
let server;
let plugin;
let figma;
let dir;

const SPEC = {
  collections: [
    { name: "Primitives", variables: { "blue/500": "#0969DA", white: "#FFFFFF", "gray/900": "#0F172A", "space/4": 16 } },
    {
      name: "Semantic",
      modes: ["Light", "Dark"],
      variables: {
        "bg/surface": { Light: "{white}", Dark: "{gray/900}" },
        "text/default": { value: { Light: "{gray/900}", Dark: "{white}" }, scopes: ["TEXT_FILL"], codeSyntax: { web: "var(--ink)" }, description: "Body text" },
        "accent/default": "{blue/500}",
        "font/body": { value: "Inter", type: "string" },
      },
    },
  ],
  textStyles: { "Heading/L": { weight: 600, size: 28, lineHeight: 36 } },
  effectStyles: { "Shadow/M": { y: 4, blur: 16, color: "#0F172A14" } },
};

async function call(name, args) {
  const result = await server.call(name, args);
  assert.equal(result.isError, undefined, textOf(result));
  return result;
}
const run = async (name, args) => jsonOf(await call(name, args));
async function fails(name, args, pattern) {
  const result = await server.call(name, args);
  assert.equal(result.isError, true, "should have failed: " + textOf(result));
  assert.match(textOf(result), pattern);
}
const variable = async (name) => (await figma.variables.getLocalVariablesAsync()).find((v) => v.name === name);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bridge-tokens-"));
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

test("define_tokens creates collections, modes, aliases and styles in one undo step", async () => {
  const depth = figma._test.undoDepth();
  const result = await run("define_tokens", SPEC);
  assert.equal(figma._test.undoDepth(), depth + 1);
  assert.deepEqual(result.collections.map((c) => [c.name, c.status, c.modes, c.created.length]), [
    ["Primitives", "created", ["Mode 1"], 4],
    ["Semantic", "created", ["Light", "Dark"], 4],
  ]);
  const surface = await variable("bg/surface");
  const semantic = await figma.variables.getVariableCollectionByIdAsync(surface.variableCollectionId);
  const [light, dark] = semantic.modes.map((m) => m.modeId);
  assert.equal(surface.valuesByMode[light].id, (await variable("white")).id);
  assert.equal(surface.valuesByMode[dark].id, (await variable("gray/900")).id);
  const text = await variable("text/default");
  assert.deepEqual([text.scopes, text.codeSyntax.WEB, text.description], [["TEXT_FILL"], "var(--ink)", "Body text"]);
  const accent = await variable("accent/default");
  assert.equal(accent.valuesByMode[light].id, accent.valuesByMode[dark].id, "a single value counts for every mode");
  const [heading] = await figma.getLocalTextStylesAsync();
  assert.deepEqual([heading.name, heading.fontName.style, heading.fontSize, heading.lineHeight], ["Heading/L", "Semi Bold", 28, { unit: "PIXELS", value: 36 }]);
  assert.equal((await figma.getLocalEffectStylesAsync())[0].effects[0].radius, 16);
});

test("define_tokens run again changes nothing, and updates only what differs", async () => {
  await run("define_tokens", SPEC);
  const depth = figma._test.undoDepth();
  const again = await run("define_tokens", SPEC);
  assert.ok(again.collections.every((c) => c.status === "existing" && !c.created.length && !c.updated.length));
  assert.equal(again.textStyles.unchanged, 1);
  assert.equal(again.effectStyles.unchanged, 1);
  assert.equal(figma._test.undoDepth(), depth, "no empty undo step");

  const change = { collections: [{ name: "Primitives", variables: { "blue/500": "#1A73E8" } }], textStyles: { "Heading/L": { size: 30 } } };
  const dry = await run("define_tokens", { ...change, dryRun: true });
  assert.deepEqual(dry.collections[0].updated, [{ name: "blue/500", changed: ["value"] }]);
  assert.equal(figma._test.undoDepth(), depth, "a dry run changes nothing");
  const done = await run("define_tokens", change);
  assert.deepEqual(done.collections[0].updated, [{ name: "blue/500", changed: ["value"] }]);
  assert.deepEqual(done.textStyles.updated, [{ name: "Heading/L", changed: ["size"] }]);
  assert.equal((await figma.variables.getLocalVariablesAsync()).length, 8);
});

test("define_tokens explains mistakes with their path and leaves the file alone", async () => {
  await fails("define_tokens", { collections: [{ name: "A", variables: { x: "{nope}" } }] }, /collections\[0\]\.variables\["x"\].*no variable "nope"/);
  await fails("define_tokens", { collections: [{ name: "A", variables: { x: "blu" } }] }, /not a token value/);
  await fails("define_tokens", { collections: [{ name: "A", modes: ["Light", "Dark"], variables: { x: { Light: "#fff", Dark: 3 } } }] }, /mixes types/);
  await fails("define_tokens", { collections: [{ name: "A", variables: { a: "{b}", b: "{a}" } }] }, /circle: a → b → a/);
  await fails("define_tokens", { collections: [{ name: "A", variables: { a: { value: 4, scopes: ["TEXT_FILL"] } } }] }, /does not apply to number tokens/);
  await fails("define_tokens", { collections: [{ name: "A", variables: { a: 1 } }], textStyles: { T: { font: "Nope", size: 12 } } }, /textStyles\["T"\].*Nope/);
  await fails("define_tokens", {}, /Nothing to define/);
  assert.equal((await figma.variables.getLocalVariableCollectionsAsync()).length, 0, "the failed text style rolled the collection back too");
});

test("define_tokens keeps going on plans that allow a single mode", async () => {
  await plugin.close();
  figma = createMockFigma({ maxModes: 1 });
  plugin = await connectPlugin({ port: PORT, figma });
  const result = await run("define_tokens", SPEC);
  assert.deepEqual(result.skippedModes, [{ collection: "Semantic", mode: "Dark", reason: "Limited to 1 modes only" }]);
  assert.match(result.note, /does not allow more modes/);
  const surface = await variable("bg/surface");
  assert.deepEqual(Object.values(surface.valuesByMode).map((v) => v.id), [(await variable("white")).id]);
});

test("export_tokens writes CSS with modes, references and custom names", async () => {
  await run("define_tokens", SPEC);
  const css = textOf(await call("export_tokens", {}));
  assert.match(css, /:root \{/);
  assert.match(css, /--blue-500: #0969DA;/);
  assert.match(css, /--space-4: 16px;/);
  assert.match(css, /--bg-surface: var\(--white\);/);
  assert.match(css, /--ink: var\(--gray-900\);/, "the name set for web code is used");
  assert.match(css, /--font-body: Inter;/);
  const dark = css.slice(css.indexOf('[data-theme="dark"]'));
  assert.match(dark, /--bg-surface: var\(--gray-900\);/);
  assert.doesNotMatch(dark.slice(0, dark.indexOf("}")), /accent/, "values equal to the default are not repeated");
  assert.match(css, /\.heading-l \{[^}]*font-weight: 600;[^}]*line-height: 36px;/);
  assert.match(css, /--shadow-m: 0 4px 16px 0 #0F172A14;/);
});

test("export_tokens writes files, and only replaces its own", async () => {
  await run("define_tokens", SPEC);
  const path = join(dir, "styles", "tokens.css");
  assert.deepEqual(await run("export_tokens", { path }), { path, status: "created", tokens: 10, format: "css" });
  assert.equal((await run("export_tokens", { path })).status, "unchanged");
  await run("define_tokens", { collections: [{ name: "Primitives", variables: { "blue/500": "#1A73E8" } }] });
  assert.equal((await run("export_tokens", { path })).status, "replaced", "a generated file may be updated");
  assert.match(readFileSync(path, "utf8"), /#1A73E8/);

  const own = join(dir, "own.css");
  writeFileSync(own, "body { color: red }");
  await fails("export_tokens", { path: own }, /already exists and is different.*overwrite/);
  assert.equal(readFileSync(own, "utf8"), "body { color: red }");
  assert.equal((await run("export_tokens", { path: own, overwrite: true })).status, "replaced");
});

test("export_tokens writes a Tailwind theme and Design Tokens JSON", async () => {
  await run("define_tokens", SPEC);
  const theme = textOf(await call("export_tokens", { format: "tailwind", modeSelector: ".{mode}" }));
  assert.match(theme, /@theme \{/);
  assert.match(theme, /--color-blue-500: #0969DA;/);
  assert.match(theme, /--spacing-4: 16px;/);
  assert.match(theme, /--text-heading-l: 28px;/);
  assert.match(theme, /--text-heading-l--line-height: 36px;/);
  assert.match(theme, /\.dark \{\n\s+--color-bg-surface: var\(--color-gray-900\);/);

  const json = JSON.parse(textOf(await call("export_tokens", { format: "json", collections: ["semantic"], includeStyles: false })));
  assert.equal(json.Primitives, undefined);
  assert.equal(json.Semantic.bg.surface.$value, "{Primitives.white}");
  assert.deepEqual(json.Semantic.bg.surface.$extensions.mode, { Light: "{Primitives.white}", Dark: "{Primitives.gray.900}" });
  await fails("export_tokens", { collections: ["Nope"] }, /No collection named "Nope".*Primitives, Semantic/);
});

test("find_usages lists layers, aliases and styles", async () => {
  await run("define_tokens", { ...SPEC, paintStyles: { Accent: "{accent/default}" } });
  const spec = {
    type: "frame",
    name: "Card",
    fill: { variable: "bg/surface" },
    padding: { variable: "space/4" },
    children: [{ type: "text", name: "Title", text: "Hi", textStyle: "Heading/L", color: { variable: "text/default" } }],
  };
  const { root } = await run("build_design", { spec });
  const surface = await run("find_usages", { kind: "variable", name: "bg/surface" });
  assert.equal(surface.total, 1);
  assert.deepEqual([surface.nodes[0].id, surface.nodes[0].fields, surface.nodes[0].page], [root.id, ["fills"], "Page 1"]);
  assert.deepEqual((await run("find_usages", { kind: "variable", name: "space/4" })).nodes[0].fields.sort(), ["paddingBottom", "paddingLeft", "paddingRight", "paddingTop"]);
  const blue = await run("find_usages", { kind: "variable", name: "blue/500" });
  assert.deepEqual([blue.total, blue.aliasedBy], [0, ["accent/default"]]);
  assert.deepEqual((await run("find_usages", { kind: "variable", name: "accent/default" })).usedByStyles, ["Accent"]);
  const style = await run("find_usages", { kind: "style", name: "Heading/L" });
  assert.deepEqual(style.nodes.map((n) => [n.path, n.fields]), [["Card / Title", ["textStyleId"]]]);
  await fails("find_usages", { kind: "style", name: "Nope" }, /Nope/);
});

test("replace_usages swaps variables in layers and tokens, after a dry run", async () => {
  await run("define_tokens", SPEC);
  await run("define_tokens", { collections: [{ name: "Primitives", variables: { "blue/600": "#0550AE" } }] });
  const { root } = await run("build_design", { spec: { type: "frame", width: 100, height: 100, fill: { variable: "blue/500" } } });
  const args = { kind: "variable", from: "blue/500", to: "blue/600" };
  const dry = await run("replace_usages", { ...args, dryRun: true });
  assert.deepEqual([dry.replaced, dry.tokens], [1, ["accent/default"]]);
  const frame = await figma.getNodeByIdAsync(root.id);
  const old = await variable("blue/500");
  assert.equal(frame.fills[0].boundVariables.color.id, old.id);

  const depth = figma._test.undoDepth();
  const done = await run("replace_usages", args);
  assert.equal(done.replaced, 1);
  assert.equal(figma._test.undoDepth(), depth + 1);
  const next = await variable("blue/600");
  assert.equal(frame.fills[0].boundVariables.color.id, next.id);
  const accent = await variable("accent/default");
  assert.ok(Object.values(accent.valuesByMode).every((v) => v.id === next.id));
  assert.equal((await run("find_usages", { kind: "variable", name: "blue/500" })).total, 0);
  await fails("replace_usages", { kind: "variable", from: "blue/500", to: "space/4" }, /COLOR variable and "space\/4" a FLOAT/);
});

test("replace_usages never lets a token point at itself", async () => {
  await run("define_tokens", { collections: [{ name: "A", variables: { base: "#112233", soft: "{base}" } }] });
  const result = await run("replace_usages", { kind: "variable", from: "base", to: "soft" });
  assert.deepEqual(result.tokensSkipped.map((t) => t.name), ["soft"]);
});

test("replace_usages swaps components and keeps matching properties", async () => {
  const button = (name, fill) => ({ type: "component", name, padding: 8, fill, children: [{ type: "text", name: "Label", text: "Button" }] });
  const a = (await run("build_design", { spec: button("Old button", "#111111") })).root.id;
  const b = (await run("build_design", { spec: button("New button", "#0969DA") })).root.id;
  for (const id of [a, b]) await run("create_component_set", { componentId: id, properties: [{ name: "Label", type: "text", layer: "Label" }] });
  const { root } = await run("build_design", { spec: { type: "frame", name: "Page", children: [{ type: "instance", component: "Old button", props: { Label: "Simpan" } }] } });
  assert.equal((await run("find_usages", { kind: "component", name: "Old button" })).total, 1);
  const done = await run("replace_usages", { kind: "component", from: "Old button", to: "New button" });
  assert.equal(done.replaced, 1);
  const [instance] = (await figma.getNodeByIdAsync(root.id)).children;
  assert.equal((await instance.getMainComponentAsync()).id, b);
  assert.equal(instance.findOne((n) => n.type === "TEXT").characters, "Simpan");
});

test("audit_design_system finds unused, duplicate and incomplete parts", async () => {
  await run("define_tokens", { ...SPEC, paintStyles: { Accent: "{accent/default}", Extra: "#ABCDEF" } });
  await run("define_tokens", { collections: [{ name: "Primitives", variables: { "sky/500": "#0969DA", "size/4": 16 } }] });
  await run("build_design", { spec: { type: "frame", width: 50, height: 50, fill: { variable: "bg/surface" } } });
  const variants = [];
  for (const state of ["Default", "Hover"]) variants.push({ nodeId: (await run("build_design", { spec: { type: "frame", name: state, width: 90, height: 40 } })).root.id, props: { State: state } });
  await run("create_component_set", { name: "Button", variants });

  const audit = await run("audit_design_system");
  const unused = audit.unusedVariables.items.map((v) => v.name);
  assert.ok(unused.includes("Primitives/space/4") && unused.includes("Primitives/sky/500"), unused.join());
  assert.ok(!unused.includes("Primitives/white") && !unused.includes("Primitives/blue/500"), "behind an alias counts as used");
  assert.deepEqual(audit.unusedStyles.items.map((s) => s.name).sort(), ["Accent", "Extra", "Heading/L", "Shadow/M"]);
  assert.deepEqual(audit.duplicateVariables.items.map((d) => d.names), [["Primitives/blue/500", "Primitives/sky/500"]], "space/4 and size/4 are different things");
  assert.deepEqual(audit.componentsMissingStates.items.map((c) => [c.name, c.missing]), [["Button", ["Focus", "Disabled"]]]);
  assert.deepEqual(audit.componentsWithoutDescription.items.map((c) => c.name), ["Button"]);
  assert.deepEqual(audit.unusedComponents.items.map((c) => c.name), ["Button"]);
});

test("fix_design links certain matches and lists the rest", async () => {
  await run("define_tokens", {
    collections: [{ name: "T", variables: { "bg/card": "#F1F5F9", "text/strong": "#0F172A", "border/strong": "#0F172A", "brand/a": "#0969DA", "brand/b": "#0969DA" } }],
    textStyles: { Body: { size: 14, lineHeight: 20 } },
  });
  const spec = {
    type: "frame",
    name: "Card",
    width: 300,
    padding: 16,
    gap: 8,
    fill: "#F1F5F9",
    children: [
      { type: "text", name: "Title", text: "Judul", size: 14, lineHeight: 20, color: "#0F172A" },
      { type: "frame", name: "Badge", width: 60, height: 60, fill: "#0969DA", stroke: "#123456" },
    ],
  };
  const { root } = await run("build_design", { spec });
  const card = await figma.getNodeByIdAsync(root.id);
  const dry = await run("fix_design", { nodeId: root.id, dryRun: true });
  assert.equal(card.fills[0].boundVariables, undefined);
  const result = await run("fix_design", { nodeId: root.id });
  assert.deepEqual(result.fixes, dry.fixes);
  assert.equal(card.fills[0].boundVariables.color.id, (await variable("bg/card")).id);
  const title = card.children[0];
  assert.equal(title.fills[0].boundVariables.color.id, (await variable("text/strong")).id, "border/strong has the same color but is for borders");
  assert.equal(title.textStyleId, (await figma.getLocalTextStylesAsync())[0].id);
  const open = result.needsDecision.find((d) => d.path === "Card / Badge" || d.path.endsWith("Badge"));
  assert.deepEqual(open.options, ['variable "brand/a"', 'variable "brand/b"']);
  assert.equal(result.needsDecision.length, 1, "its border is no token's color, so there is nothing to decide");
  assert.equal((await run("fix_design", { nodeId: root.id })).fixed, 0, "nothing left to fix");
});

test("list_fonts searches families", async () => {
  const all = await run("list_fonts");
  assert.deepEqual(all.families.map((f) => f.family), ["Inter", "Roboto"]);
  const inter = (await run("list_fonts", { query: "int" })).families[0];
  assert.deepEqual([inter.weights, inter.italic], [[400, 500, 600, 700], true]);
  const none = await run("list_fonts", { query: "Robotto" });
  assert.deepEqual([none.total, none.similar], [0, ["Roboto"]]);
});

test("find_icons searches in English and Indonesian, and build_design places icons by name", async () => {
  assert.equal((await run("find_icons", { query: "search" })).icons[0], "search");
  assert.equal((await run("find_icons", { query: "keranjang" })).icons[0], "shopping-cart");
  assert.equal((await run("find_icons", { query: "home" })).icons[0], "house", "Lucide's old names still work");
  const [icon] = (await run("find_icons", { query: "arrow left", limit: 1, withSvg: true })).icons;
  assert.equal(icon.name, "arrow-left");
  assert.match(icon.svg, /^<svg [^>]*viewBox="0 0 24 24"[\s\S]*stroke="currentColor"/);
  assert.deepEqual((await run("find_icons", { query: "zzzz" })).icons, []);

  const { root } = await run("build_design", { spec: { type: "frame", children: [{ type: "svg", icon: "bell", width: 20 }] } });
  const [svg] = (await figma.getNodeByIdAsync(root.id)).children;
  assert.deepEqual([svg.name, svg.width], ["Icon / bell", 20]);
  await fails("build_design", { spec: { type: "frame", children: [{ type: "svg", icon: "serch" }] } }, /spec\.children\[0\]\.icon: there is no Lucide icon "serch"/);
  await fails("execute_code", { code: 'await h.build({ type: "svg", icon: "bell" })' }, /find_icons returns it/);
});

test("every synonym points at an icon that exists", async () => {
  const { SYNONYMS, iconSvg } = await import(ROOT + "dist/icons.js");
  const missing = Object.values(SYNONYMS).flat().filter((name) => !iconSvg(name));
  assert.deepEqual(missing, []);
});
