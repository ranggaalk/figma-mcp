// The design system tools: define_tokens, export_tokens, audit_design_system,
// find_usages, replace_usages, fix_design, list_fonts, find_icons, make_palette.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { connectPlugin, jsonOf, loadFonts, ROOT, sleep, startServer, testPort, textOf } from "./helpers.mjs";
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

test("export_tokens recognizes generated headers and refuses an embedded marker", async () => {
  await run("define_tokens", SPEC);
  for (const format of ["css", "json"]) {
    const path = join(dir, "manual." + format);
    const generated = textOf(await call("export_tokens", { format }));
    const content = format === "css" ? "body { color: red }\n" + generated : JSON.stringify({ custom: JSON.parse(generated) });
    writeFileSync(path, content);
    await fails("export_tokens", { format, path }, /already exists/);
    assert.equal(readFileSync(path, "utf8"), content);
    await run("export_tokens", { format, path, overwrite: true });
    await run("define_tokens", { collections: [{ name: "Extra", variables: { [format]: 10 } }] });
    assert.equal((await run("export_tokens", { format, path })).status, "replaced");
  }
});

test("export_tokens refuses ambiguous CSS names without touching the destination", async () => {
  await run("define_tokens", { collections: [{ name: "Core", variables: { "brand/blue": "#123456", "brand-blue": "#0000FF", cta: "{brand/blue}" } }] });
  const path = join(dir, "collisions.css");
  writeFileSync(path, "keep");
  for (const format of ["css", "tailwind"]) {
    await fails("export_tokens", { format, path, overwrite: true }, /both export as --.*brand-blue-core/);
    assert.equal(readFileSync(path, "utf8"), "keep");
  }
  const json = await run("export_tokens", { format: "json" });
  assert.equal(json.Core.cta.$value, "{Core.brand.blue}");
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

test("scoped replace_usages leaves global aliases and styles alone unless explicitly requested", async () => {
  await run("define_tokens", { ...SPEC, paintStyles: { Brand: "{blue/500}" } });
  const empty = figma.createFrame();
  const args = { kind: "variable", from: "blue/500", to: "white" };
  const usage = () => run("find_usages", { kind: "variable", name: args.from });
  for (const scope of [{ withinNodeId: empty.id }, { allPages: false }]) {
    for (const dryRun of [true, false]) {
      const out = await run("replace_usages", { ...args, ...scope, dryRun });
      assert.equal(out.replaced, 0);
      assert.equal(out.tokens, undefined);
      const { aliasedBy, usedByStyles } = await usage();
      assert.deepEqual(aliasedBy, ["accent/default"]);
      assert.deepEqual(usedByStyles, ["Brand"]);
    }
  }
  await fails("replace_usages", { ...args, withinNodeId: "  " }, /withinNodeId/);
  const global = await run("replace_usages", { ...args, withinNodeId: empty.id, inTokens: true });
  assert.deepEqual(global.tokens.sort(), ["Brand", "accent/default"]);
});

test("replace_usages previews an instance override without applying it", async () => {
  await run("define_tokens", SPEC);
  const old = await variable("blue/500");
  const next = await variable("white");
  const component = figma.createComponent();
  const instance = component.createInstance();
  const other = component.createInstance();
  for (const n of [instance, other]) n.fills = [figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", old)];
  figma.commitUndo();
  const depth = figma._test.undoDepth();
  const args = { kind: "variable", from: old.name, to: next.name, withinNodeId: instance.id };
  const dry = await run("replace_usages", { ...args, dryRun: true });
  assert.equal(dry.replaced, 1);
  assert.equal(dry.nodes[0].id, instance.id);
  assert.equal(instance.fills[0].boundVariables.color.id, old.id);
  assert.equal(figma._test.undoDepth(), depth);
  const done = await run("replace_usages", args);
  assert.deepEqual(done.nodes, dry.nodes);
  assert.equal(instance.fills[0].boundVariables.color.id, next.id);
  assert.equal(other.fills[0].boundVariables.color.id, old.id);
});

test("allPages false pins the page even while replace_usages waits in the queue", async () => {
  await run("define_tokens", SPEC);
  const old = await variable("blue/500");
  const first = figma.createRectangle();
  const other = figma.createRectangle();
  figma.createPage().appendChild(other);
  for (const node of [first, other]) node.fills = [figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", old)];
  const lookup = figma.getNodeByIdAsync;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  figma.getNodeByIdAsync = (id) => {
    if (id !== "gate") return lookup.call(figma, id);
    started.resolve();
    return gate.promise;
  };
  const slow = call("execute_code", { code: 'await figma.getNodeByIdAsync("gate");' });
  let pending;
  try {
    await started.promise;
    const received = new Promise((resolve) => plugin.ws.once("message", resolve));
    pending = run("replace_usages", { kind: "variable", from: old.name, to: "white", allPages: false });
    await received;
    await run("show_in_figma", { nodeIds: [other.id] });
  } finally {
    gate.resolve(null);
    figma.getNodeByIdAsync = lookup;
    await slow;
  }
  assert.deepEqual((await pending).nodes.map((n) => n.id), [first.id]);
  assert.equal(other.fills[0].boundVariables.color.id, old.id);
});

test("allPages false never changes a second page between replacement passes", async () => {
  await run("define_tokens", SPEC);
  const old = await variable("blue/500");
  const first = figma.createText();
  first.characters = "Page 1";
  const other = figma.createComponent().createInstance();
  figma.createPage().appendChild(other);
  for (const node of [first, other]) node.fills = [figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", old)];
  const load = figma.loadFontAsync;
  figma.loadFontAsync = async (font) => {
    await figma.setCurrentPageAsync(other.parent);
    return load.call(figma, font);
  };
  const result = await run("replace_usages", { kind: "variable", from: old.name, to: "white", allPages: false });
  assert.equal(figma.currentPage, other.parent);
  assert.deepEqual(result.nodes.map((n) => n.id), [first.id]);
  assert.equal(first.fills[0].boundVariables.color.id, (await variable("white")).id);
  assert.equal(other.fills[0].boundVariables.color.id, old.id);
});

test("a library child override is replaceable without rebinding inherited fields", async () => {
  await plugin.close();
  figma = createMockFigma({ library: { components: [{ key: "demo", name: "Demo" }] } });
  plugin = await connectPlugin({ port: PORT, figma });
  await run("define_tokens", SPEC);
  const old = await variable("blue/500");
  const bound = figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", old);
  const main = await figma.importComponentByKeyAsync("demo");
  const original = figma.createRectangle();
  original.strokes = [bound];
  main.appendChild(original);
  const instance = main.createInstance();
  const child = instance.children[0];
  child.fills = [bound];
  figma.commitUndo();
  const args = { kind: "variable", from: old.name, to: "white", withinNodeId: child.id };
  const preview = await run("replace_usages", { ...args, dryRun: true });
  assert.deepEqual(preview.nodes.map((n) => [n.id, n.fields]), [[child.id, ["fills"]]]);
  assert.equal(child.fills[0].boundVariables.color.id, old.id);
  const result = await run("replace_usages", args);
  assert.deepEqual(result.nodes, preview.nodes);
  assert.equal(child.fills[0].boundVariables.color.id, (await variable("white")).id);
  assert.equal(child.strokes[0].boundVariables.color.id, old.id);
  assert.equal(original.fills[0].boundVariables, undefined);
  const inherited = await run("replace_usages", args);
  assert.equal(inherited.replaced, 0);
  assert.match(inherited.fromLibrary, /1 use/);
});

async function libraryFixture() {
  await plugin.close();
  figma = createMockFigma({ library: { components: [{ key: "outer", name: "Outer" }, { key: "inner", name: "Inner" }] } });
  await loadFonts(figma);
  plugin = await connectPlugin({ port: PORT, figma });
  await run("define_tokens", {
    collections: [{ name: "Local", variables: { old: "#0969DA", next: "#FFFFFF", weight: 400, bold: 700 } }],
    paintStyles: { Start: "#112233", End: "#445566" },
  });
  const old = await variable("old");
  return {
    main: await figma.importComponentByKeyAsync("outer"),
    bound: figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", old),
    args: { kind: "variable", from: "old", to: "next" },
  };
}

// Simulate the plugin API's direct override records independently of the mock paint setters.
function overrides(instance, ...records) {
  Object.defineProperty(instance, "overrides", { configurable: true, value: records.map(([node, ...overriddenFields]) => ({ id: node.id, overriddenFields })) });
}

test("library root requires direct evidence, including when its main is missing", async () => {
  const { main, bound, args } = await libraryFixture();
  main.strokes = [bound];
  const instance = main.createInstance();
  instance.fills = [bound];
  const missing = main.createInstance();
  missing.fills = [bound];
  missing.getMainComponentAsync = async () => null;
  const result = await run("replace_usages", args);
  assert.deepEqual(result.nodes.map((n) => [n.id, n.fields]), [[instance.id, ["fills"]]]);
  assert.equal(instance.fills[0].boundVariables.color.id, (await variable("next")).id);
  assert.equal(instance.strokes[0].boundVariables.color.id, (await variable("old")).id);
  assert.equal(missing.fills[0].boundVariables.color.id, (await variable("old")).id);
  assert.match(result.fromLibrary, /1 use/);
});

test("nested library overrides on either ancestor bind only the identified layer", async () => {
  const { main, bound, args } = await libraryFixture();
  const inner = await figma.importComponentByKeyAsync("inner");
  inner.appendChild(figma.createRectangle());
  main.appendChild(inner.createInstance());
  for (const owner of ["outer", "inner"]) {
    const outer = main.createInstance();
    const nested = outer.children[0];
    const child = nested.children[0];
    child.fills = [bound];
    overrides(outer);
    overrides(nested);
    overrides(owner === "outer" ? outer : nested, [child, "fills"]);
    const result = await run("replace_usages", { ...args, withinNodeId: outer.id });
    assert.deepEqual(result.nodes.map((n) => n.id), [child.id]);
    assert.equal(child.fills[0].boundVariables.color.id, (await variable("next")).id);
  }
});

test("override evidence is read once per instance per pass and refreshed between calls", async () => {
  const { main, bound, args } = await libraryFixture();
  for (let i = 0; i < 25; i++) main.appendChild(figma.createRectangle());
  const instance = main.createInstance();
  for (const child of instance.children) child.fills = [bound];
  let reads = 0;
  let mains = 0;
  instance.getMainComponentAsync = async () => { mains++; return main; };
  Object.defineProperty(instance, "overrides", { get() {
    reads++;
    return instance.children.slice(0, reads === 1 ? 25 : 1).map(({ id }) => ({ id, overriddenFields: ["fills"] }));
  } });
  const params = { ...args, withinNodeId: instance.id };
  const dry = await run("replace_usages", { ...params, dryRun: true });
  assert.deepEqual([reads, mains, dry.replaced], [1, 1, 25]);
  const done = await run("replace_usages", params);
  assert.deepEqual([reads, mains, done.replaced], [2, 2, 1]);
  assert.equal(instance.children[1].fills[0].boundVariables.color.id, (await variable("old")).id);
});

test("a componentProperties override only updates the binding differing from its library default", async () => {
  const { main } = await libraryFixture();
  await run("define_tokens", { collections: [{ name: "Flags", variables: { disabled: false, enabled: true } }] });
  const alias = figma.variables.createVariableAlias(await variable("disabled"));
  const direct = main.addComponentProperty("Show", "BOOLEAN", true);
  const inherited = main.addComponentProperty("Inherited", "BOOLEAN", false, { boundVariables: { defaultValue: alias } });
  const instance = main.createInstance();
  Object.defineProperty(instance, "boundVariables", { value: { componentProperties: { [direct]: alias, [inherited]: alias } } });
  const params = { kind: "variable", from: "disabled", to: "enabled", withinNodeId: instance.id };
  overrides(instance);
  assert.equal((await run("replace_usages", params)).replaced, 0);
  overrides(instance, [instance, "componentProperties"]);
  const dry = await run("replace_usages", { ...params, dryRun: true });
  assert.deepEqual(dry.nodes.map((n) => n.fields), [["componentProperties." + direct]]);
  assert.equal(instance.componentProperties[direct].value, true);
  const done = await run("replace_usages", params);
  assert.deepEqual(done.nodes, dry.nodes);
  assert.deepEqual(instance.componentProperties[direct].value, figma.variables.createVariableAlias(await variable("enabled")));
  assert.equal(instance.componentProperties[inherited].value, false);
});

test("a local property inside a library instance cannot be inferred from a group override", async () => {
  const { main } = await libraryFixture();
  await run("define_tokens", { collections: [{ name: "Flags", variables: { off: false, on: true } }] });
  const local = figma.createComponent();
  const key = local.addComponentProperty("Show", "BOOLEAN", true);
  main.appendChild(local.createInstance());
  const owner = main.createInstance();
  const nested = owner.children[0];
  const off = figma.variables.createVariableAlias(await variable("off"));
  Object.defineProperty(nested, "boundVariables", { value: { componentProperties: { [key]: off } } });
  overrides(owner, [nested, "componentProperties"]);
  const result = await run("replace_usages", { kind: "variable", from: "off", to: "on", withinNodeId: owner.id });
  assert.equal(result.replaced, 0);
  assert.match(result.fromLibrary, /1 use/);
  assert.equal(nested.componentProperties[key].value, true);
});

test("conflicting property binding metadata cannot authorize a library change", async () => {
  const { main } = await libraryFixture();
  await run("define_tokens", { collections: [{ name: "Flags", variables: { off: false, on: true } }] });
  const key = main.addComponentProperty("Show", "BOOLEAN", true);
  const instance = main.createInstance();
  const off = figma.variables.createVariableAlias(await variable("off"));
  const on = figma.variables.createVariableAlias(await variable("on"));
  Object.defineProperty(instance, "boundVariables", { value: { componentProperties: { [key]: off } } });
  Object.defineProperty(instance, "componentProperties", { value: { [key]: { type: "BOOLEAN", value: true, boundVariables: { value: on } } } });
  overrides(instance, [instance, "componentProperties"]);
  let calls = 0;
  instance.setProperties = () => { calls++; };
  const result = await run("replace_usages", { kind: "variable", from: "off", to: "on", withinNodeId: instance.id });
  assert.equal(calls, 0);
  assert.equal(result.replaced, 0);
  assert.match(result.fromLibrary, /1 use/);
});

for (const reason of ["matches default", "nested owner", "remote icon"]) {
  test("a library icon remains untouched, reason = " + reason, async () => {
    const { main } = await libraryFixture();
    const remote = await figma.importComponentByKeyAsync("inner");
    const source = reason === "remote icon" ? remote : figma.createComponent();
    const next = figma.createComponent();
    const initial = reason === "matches default" ? source : next;
    const key = main.addComponentProperty("Icon", "INSTANCE_SWAP", initial.id);
    const child = initial.createInstance();
    main.appendChild(child);
    child.componentPropertyReferences = { mainComponent: key };
    let owner = main.createInstance();
    if (reason === "nested owner") {
      const wrapper = figma.createComponent();
      wrapper.appendChild(owner);
      owner = wrapper.createInstance().children[0];
    }
    const icon = owner.children[0];
    if (initial !== source) icon.swapComponent(source);
    owner.setProperties({ [key]: source.id });
    overrides(owner, [owner, "componentProperties"]);
    const params = { kind: "component", from: source.id, to: next.id, withinNodeId: owner.id };
    const result = await run("replace_usages", params);
    assert.equal(result.replaced, 0);
    assert.match(result.fromLibrary, /1 use/);
    assert.equal((await icon.getMainComponentAsync()).id, source.id);
  });
}

test("a nested local icon swap requires an explicit library swap property and direct evidence", async () => {
  const { main } = await libraryFixture();
  const original = await figma.importComponentByKeyAsync("inner");
  const local = figma.createComponent();
  local.name = "Local icon";
  const next = figma.createComponent();
  next.name = "Next icon";
  const ref = main.addComponentProperty("Icon", "INSTANCE_SWAP", original.id);
  const child = original.createInstance();
  main.appendChild(child);
  child.componentPropertyReferences = { mainComponent: ref };
  const owner = main.createInstance();
  const icon = owner.children[0];
  icon.swapComponent(local);
  const params = { kind: "component", from: local.name, to: next.name, withinNodeId: owner.id };
  overrides(owner, [owner, "componentProperties"]);
  assert.equal((await run("replace_usages", params)).replaced, 0, "still the library default");
  owner.setProperties({ [ref]: next.id });
  assert.equal((await run("replace_usages", params)).replaced, 0, "a non-default swap points at a different icon");
  owner.setProperties({ [ref]: local.id });
  overrides(owner);
  assert.equal((await run("replace_usages", params)).replaced, 0, "missing direct evidence");
  overrides(owner, [owner, "componentProperties"]);
  assert.equal((await run("replace_usages", { ...params, dryRun: true })).replaced, 1);
  assert.equal((await icon.getMainComponentAsync()).id, local.id);
  assert.equal((await run("replace_usages", params)).replaced, 1);
  assert.equal((await icon.getMainComponentAsync()).id, next.id);
  assert.equal((await child.getMainComponentAsync()).id, original.id);
});

test("library child style, strokeTopWeight and fontName overrides work on typed nodes", async () => {
  const { main } = await libraryFixture();
  main.appendChild(figma.createRectangle());
  const label = figma.createText();
  label.characters = "Sample";
  main.appendChild(label);
  const instance = main.createInstance();
  const [rect, text] = instance.children;
  const [start, end] = await figma.getLocalPaintStylesAsync();
  await rect.setFillStyleIdAsync(start.id);
  rect.setBoundVariable("strokeTopWeight", await variable("weight"));
  text.setRangeBoundVariable(0, 6, "fontWeight", await variable("weight"));
  overrides(instance, [rect, "fillStyleId", "stokeTopWeight"], [text, "fontName"]);
  const style = await run("replace_usages", { kind: "style", from: "Start", to: "End", withinNodeId: instance.id });
  assert.equal(style.replaced, 1);
  assert.equal(rect.fillStyleId, end.id);
  const result = await run("replace_usages", { kind: "variable", from: "weight", to: "bold", withinNodeId: instance.id });
  assert.deepEqual(result.nodes.map((n) => n.fields), [["strokeTopWeight"], ["fontWeight"]]);
  const bold = await variable("bold");
  assert.equal(rect.boundVariables.strokeTopWeight.id, bold.id);
  assert.equal(text.boundVariables.fontWeight[0].id, bold.id);
});

test("textRangeFills override counts in the audit and updates only the bound range", async () => {
  const { main, bound, args } = await libraryFixture();
  const original = figma.createText();
  original.characters = "AB";
  main.appendChild(original);
  const instance = main.createInstance();
  const child = instance.children[0];
  child.setRangeFills(0, 1, [bound]);
  overrides(instance, [child, "fills"]);
  const audit = await run("audit_design_system");
  assert.equal(audit.unusedVariables.items.some((v) => v.name === "old"), false);
  const narrow = await run("find_usages", { kind: "variable", name: "old" });
  assert.match(narrow.note, /insideInstances: true/);
  assert.equal((await run("find_usages", { kind: "variable", name: "old", insideInstances: true })).total, 1);
  const result = await run("replace_usages", { ...args, withinNodeId: instance.id });
  assert.deepEqual(result.nodes.map((n) => n.fields), [["textRangeFills"]]);
  const segments = child.getStyledTextSegments(["fills"]);
  assert.equal(segments[0].fills[0].boundVariables.color.id, (await variable("next")).id);
  assert.equal(segments[1].fills[0].boundVariables, undefined);
});

test("an unreadable layer prevents the audit from declaring variables unused", async () => {
  await run("define_tokens", SPEC);
  const inaccessible = figma.createRectangle();
  Object.defineProperty(inaccessible, "boundVariables", { get() { throw new Error("unavailable"); } });
  const audit = await run("audit_design_system");
  assert.equal(audit.unusedVariables.count, 0);
  assert.match(audit.note, /could not read bindings.*withheld/i);
});

test("dryRun distinguishes likely inheritance from direct overrides", async () => {
  await run("define_tokens", SPEC);
  const main = figma.createComponent();
  const child = figma.createRectangle();
  const bound = figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", await variable("blue/500"));
  child.fills = [bound];
  main.appendChild(child);
  for (let i = 0; i < 20; i++) main.createInstance();
  const local = main.createInstance().children[0];
  local.fills = [bound];
  const preview = await run("replace_usages", { kind: "variable", from: "blue/500", to: "white", dryRun: true });
  assert.equal(preview.possibleInherited, 20);
  assert.match(preview.note, /inherit/);
  assert.deepEqual(preview.nodes.map((n) => n.id), [child.id, local.id]);
});

test("a direct native setter can finish after script undo and must remain unconfirmed", async () => {
  await run("define_tokens", { paintStyles: { Brand: "#123456" } });
  const [brand] = await figma.getLocalPaintStylesAsync();
  const rect = figma.createRectangle();
  figma.commitUndo();
  const native = rect.setFillStyleIdAsync.bind(rect);
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  // Register outside the script, so stopping JS cannot cancel a native write.
  const late = gate.promise.then((id) => native(id));
  rect.setFillStyleIdAsync = (id) => { entered.resolve(id); return late; };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const pending = server.call("execute_code", { code: `
    const node = await figma.getNodeByIdAsync("${rect.id}");
    await node.setFillStyleIdAsync("${brand.id}");` });
  try {
    assert.equal(await entered.promise, brand.id);
    await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
    assert.match(textOf(await pending), /already in progress may still finish/);
    assert.equal(rect.fillStyleId, "");
    const { lastCancellation } = await run("get_status");
    assert.equal(lastCancellation.outcome, "unconfirmed");
    assert.equal(lastCancellation.setters, undefined, "arbitrary native writes are not tracked");
  } finally {
    gate.resolve(brand.id);
    await late;
  }
  assert.equal(rect.fillStyleId, brand.id);
  assert.equal((await run("get_status")).lastCancellation.outcome, "unconfirmed");
});

// Each call pauses in a lookup that comes before its first write.
const TOKENS = { collections: [{ name: "New", variables: { gap: 8 } }] };
for (const [what, command, args, owner, method, error] of [
  ["an unknown token", "replace_usages", { kind: "variable", from: "blue/500", to: "nope" }, () => figma.variables, "getLocalVariablesAsync", /nope/],
  ["an invalid text style", "define_tokens", { ...TOKENS, textStyles: { T: { size: -1 } } }, () => figma, "getLocalTextStylesAsync", /textStyles\["T"\]/],
  ["an invalid paint style", "define_tokens", { ...TOKENS, paintStyles: { P: "{nope}" } }, () => figma, "getLocalPaintStylesAsync", /paintStyles\["P"\]/],
  ["an invalid shadow", "define_tokens", { ...TOKENS, effectStyles: { E: { blurr: 1 } } }, () => figma, "getLocalEffectStylesAsync", /effectStyles\["E"\]/],
  ["a valid spec", "define_tokens", { ...TOKENS, textStyles: { T: { size: 12 } } }, () => figma, "getLocalTextStylesAsync"],
  ["a valid replacement", "replace_usages", { kind: "variable", from: "blue/500", to: "white" }, () => figma.variables, "getLocalVariablesAsync"],
]) {
  for (const cancel of [false, true]) {
    test(command + " keeps a user edit made before its first write: " + what + (cancel ? ", cancelled" : ""), async () => {
      await run("define_tokens", SPEC);
      const layer = figma.createRectangle();
      layer.fills = [figma.variables.setBoundVariableForPaint(figma.util.solidPaint("#0969DA"), "color", await variable("blue/500"))];
      figma.commitUndo();
      const collections = (await figma.variables.getLocalVariableCollectionsAsync()).length;
      const { undos, commits } = figma._test.stats;
      const target = owner();
      const original = target[method];
      const entered = Promise.withResolvers(), gate = Promise.withResolvers();
      target[method] = async (...rest) => { entered.resolve(); await gate.promise; return original.apply(target, rest); };
      const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
      const pending = server.call(command, args);
      let manual;
      try {
        await entered.promise;
        manual = figma.createEllipse();
        layer.name = "User rename";
        if (cancel) {
          await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
          assert.match(textOf(await pending), /cancelled[\s\S]*write phase did not start/i);
        }
      } finally {
        gate.resolve();
        target[method] = original;
      }
      const reply = await pending;
      if (cancel || error) {
        assert.equal(reply.isError, true);
        if (!cancel) assert.match(textOf(reply), error);
        await run("get_document_info");
        assert.deepEqual([figma._test.stats.undos, figma._test.stats.commits], [undos, commits]);
      } else {
        // The user's edit is a step of its own: undoing the call leaves it.
        assert.equal(reply.isError, undefined, textOf(reply));
        assert.equal(figma._test.stats.undos, undos);
        figma.triggerUndo();
      }
      assert.deepEqual([manual.removed, layer.name], [false, "User rename"]);
      assert.equal((await figma.variables.getLocalVariableCollectionsAsync()).length, collections);
      assert.equal(layer.fills[0].boundVariables.color.id, (await variable("blue/500")).id);
    });
  }
}

for (const kind of ["variable", "style"]) {
  test("replace_usages is one undo step when only a " + kind + " uses the token", async () => {
    await run("define_tokens", { collections: [{ name: "C", variables: { a: "#111111", b: "#222222", ...(kind === "variable" ? { alias: "{a}" } : {}) } }],
      ...(kind === "style" ? { paintStyles: { P: "{a}" } } : {}) });
    const [a, b] = [await variable("a"), await variable("b")];
    const used = async () => kind === "variable" ? Object.values((await variable("alias")).valuesByMode)[0].id
      : (await figma.getLocalPaintStylesAsync())[0].paints[0].boundVariables.color.id;
    assert.equal(await used(), a.id);
    const manual = figma.createRectangle();
    const result = await run("replace_usages", { kind: "variable", from: "a", to: "b" });
    assert.equal(result.replaced, 0);
    assert.equal(await used(), b.id);
    figma.triggerUndo();
    assert.equal(await used(), a.id);
    assert.equal(manual.removed, false);
  });
}

test("a cancelled Dev Mode script with a pending helper setter keeps its lock and never claims rollback", async () => {
  await run("define_tokens", { paintStyles: { Brand: "#123456" } });
  const screen = figma.createFrame();
  figma.commitUndo();
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const create = figma.createFrame.bind(figma);
  const undos = figma._test.stats.undos;
  figma.createFrame = () => {
    const frame = create();
    frame.setFillStyleIdAsync = () => { entered.resolve(); return finish.promise; };
    return frame;
  };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const pending = server.call("execute_code", { code: `
    const screen = await figma.getNodeByIdAsync("${screen.id}");
    screen.devStatus = { type: "READY_FOR_DEV" };
    await h.build({ type: "frame", width: 30, height: 40, fill: { style: "Brand" } });` });
  try {
    await entered.promise;
    const user = figma.createEllipse();
    const { id } = await sent;
    await figma.ui.onmessage({ type: "cancel", id });
    assert.match(textOf(await pending), /skipped automatic undo/i);
    const { writeLock, lastCancellation } = await run("get_status");
    assert.equal(writeLock.id, id);
    assert.equal(lastCancellation.id, id);
    assert.equal(lastCancellation.setters, "pending");
    assert.equal(lastCancellation.undo, "not attempted");
    assert.equal(lastCancellation.outcome, "unconfirmed");
    assert.equal(user.removed, false);
    assert.equal(figma._test.stats.undos, undos);
    assert.equal((await run("get_node", { nodeId: screen.id })).id, screen.id);
    await fails("execute_code", { code: "figma.createRectangle();" }, /setter has not settled/);
  } finally {
    finish.resolve();
    figma.createFrame = create;
  }
  const after = await run("get_status");
  assert.equal(after.writeLock, undefined);
  assert.equal(after.lastCancellation.setters, "settled");
  assert.equal(after.lastCancellation.outcome, "unconfirmed");
  assert.doesNotMatch(after.lastCancellation.hint, /settled after undo/);
  assert.equal(screen.devStatus.type, "READY_FOR_DEV");
});

test("an unawaited build helper with a pending native setter cannot report success", async () => {
  await run("define_tokens", { paintStyles: { Brand: "#123456" } });
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const create = figma.createFrame.bind(figma);
  const lookup = figma.getNodeByIdAsync.bind(figma);
  figma.getNodeByIdAsync = (id) => id === "wait-for-setter" ? entered.promise : lookup(id);
  figma.createFrame = () => {
    const frame = create();
    const native = frame.setFillStyleIdAsync.bind(frame);
    frame.setFillStyleIdAsync = async (id) => { entered.resolve(null); await gate.promise; return native(id); };
    return frame;
  };
  const pending = server.call("execute_code", { code: `
    h.build({ type: "frame", width: 40, height: 40, fill: { style: "Brand" } });
    figma.createRectangle();
    await figma.getNodeByIdAsync("wait-for-setter");
    return "must not commit";` });
  try {
    await entered.promise;
    await sleep(40);
  } finally {
    gate.resolve();
    figma.createFrame = create;
    figma.getNodeByIdAsync = lookup;
  }
  const result = await pending;
  assert.equal(result.isError, true);
  assert.match(textOf(result), /await all pending Figma setters/i);
  assert.equal(figma.currentPage.children.length, 0);
  await call("execute_code", { code: "figma.createRectangle();" });
  assert.equal(figma.currentPage.children.length, 1);
});

test("late native style writes settle before rollback and cannot leak into the next undo step", async () => {
  await run("define_tokens", { paintStyles: { Start: "#112233", End: "#445566" } });
  const [start] = await figma.getLocalPaintStylesAsync();
  const rect = figma.createRectangle();
  await rect.setFillStyleIdAsync(start.id);
  figma.commitUndo();
  const original = rect.setFillStyleIdAsync.bind(rect);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const controller = new AbortController();
  rect.setFillStyleIdAsync = async (id) => { started.resolve(); await finish.promise; return original(id); };
  const send = figma.ui.postMessage;
  let error;
  figma.ui.postMessage = (msg) => { if (msg.payload?.ok === false) error = msg.payload.error; send(msg); };
  const pending = server.client.callTool({
    name: "replace_usages", arguments: { kind: "style", from: "Start", to: "End" },
  }, undefined, { signal: controller.signal });
  try {
    await started.promise;
    controller.abort();
    await assert.rejects(pending, /abort|cancel/i);
    await run("get_status");
  } finally {
    finish.resolve();
  }
  await call("execute_code", { code: "figma.createRectangle();" });
  assert.match(error, /undo marker disappeared.*may still finish/);
  assert.equal(rect.fillStyleId, start.id);
  figma.triggerUndo();
  assert.deepEqual(figma.currentPage.children.map((n) => n.id), [rect.id]);
  assert.equal(rect.fillStyleId, start.id);
});

test("a reconnect retains the lock but a fresh plugin cannot rule out an older native write", async () => {
  await run("define_tokens", { paintStyles: { Brand: "#123456" } });
  const [brand] = await figma.getLocalPaintStylesAsync();
  const rect = figma.createRectangle();
  figma.commitUndo();
  const original = rect.setFillStyleIdAsync.bind(rect);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const late = finish.promise.then(() => original(brand.id));
  rect.setFillStyleIdAsync = () => { entered.resolve(); return late; };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const pending = server.call("update_nodes", { updates: [{ nodeId: rect.id, props: { fill: { style: "Brand" } } }] });
  try {
    await entered.promise;
    const { id } = await sent;
    await figma.ui.onmessage({ type: "cancel", id });
    assert.match(textOf(await pending), /cancelled/i);
    await plugin.close();
    plugin = await plugin.reconnect();
    assert.equal((await run("get_status")).writeLock.id, id);
    await fails("execute_code", { code: "return 1;" }, /setter has not settled/);
    await plugin.close();
    plugin = await connectPlugin({ port: PORT, figma });
    const fresh = await run("get_status");
    assert.equal(fresh.writeLock, undefined);
    assert.deepEqual(fresh.recentCancellations, []);
    assert.equal(rect.fillStyleId, "");
  } finally {
    finish.resolve();
    await late;
  }
  assert.equal(rect.fillStyleId, brand.id, "a new session did not cancel this mock native write");
});

for (const reject of [false, true]) {
  test("a setter outliving rollback blocks edits until settlement, reject = " + reject, () => checkWriteLock(reject));
}

async function checkWriteLock(reject) {
  await run("define_tokens", { paintStyles: { Start: "#112233", End: "#445566" } });
  const [start, end] = await figma.getLocalPaintStylesAsync();
  const rect = figma.createRectangle();
  await rect.setFillStyleIdAsync(start.id);
  figma.commitUndo();
  const original = rect.setFillStyleIdAsync.bind(rect);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const native = finish.promise.then(() => original(end.id));
  rect.setFillStyleIdAsync = () => { started.resolve(); return native; };
  const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
  const replace = server.call("replace_usages", { kind: "style", from: "Start", to: "End" });
  try {
    await started.promise;
    const { id } = await sent;
    const start = performance.now();
    await figma.ui.onmessage({ type: "cancel", id });
    const waiting = await run("get_status");
    assert.equal(waiting.writeLock?.id, id);
    assert.equal(waiting.lastCancellation.outcome, "cancelling");
    const reply = await Promise.race([replace, sleep(1800).then(() => null)]);
    const elapsed = performance.now() - start;
    assert.ok(reply && elapsed >= 930 && elapsed < 1800, "rollback grace should be one second, got " + elapsed);
    assert.match(textOf(reply), /already in progress may still finish/);
    const status = await run("get_status");
    assert.equal(status.writeLock?.id, id);
    assert.equal(status.writeLock.command, "replace_usages");
    assert.match(status.writeLock.hint, /resolve or reject.*inspect.*no safe forced unlock/i);
    assert.match(status.writeLock.hint, /restart.*clears.*lock.*cannot guarantee.*old writes/i);
    assert.equal(status.lastCancellation.setters, "pending");
    assert.equal(status.lastCancellation.settersSettledAt, undefined);
    assert.equal(status.lastCancellation.outcome, "unconfirmed");
    await fails("execute_code", { code: "figma.createRectangle();" }, /setter has not settled/);
    assert.equal(figma.currentPage.children.length, 1);
  } finally {
    if (reject) {
      finish.reject(new Error("Figma refused the setter"));
      await assert.rejects(native, /refused/);
    } else {
      finish.resolve();
      await native;
    }
  }
  const after = await run("get_status");
  assert.equal(after.writeLock, undefined, "release the lock even after rejection");
  assert.equal(after.lastCancellation.outcome, "unconfirmed");
  assert.equal(after.lastCancellation.setters, "settled");
  assert.ok(Date.parse(after.lastCancellation.settersSettledAt) >= Date.parse(after.lastCancellation.cancelledAt));
  assert.match(after.lastCancellation.hint, /settled after the command ended.*effects are unknown/i);
  const expected = reject ? start.id : end.id;
  assert.equal(rect.fillStyleId, expected, "a native setter may still finish after the grace period");
  await call("execute_code", { code: "figma.createRectangle();" });
  figma.triggerUndo();
  assert.equal(rect.fillStyleId, expected, "the late result stays out of the next step");
}

for (const [method, key] of [
  ["setRangeTextStyleIdAsync", "textStyleId"],
  ["setRangeFillStyleIdAsync", "fillStyleId"],
  ["setEffectStyleIdAsync", "effectStyleId"],
]) {
  test("replace_usages waits for " + method + " before undo", async () => {
    const effect = key === "effectStyleId";
    const text = key === "textStyleId";
    const styles = effect ? { effectStyles: { A: { y: 1, blur: 3 }, B: { y: 2, blur: 6 } } } :
      text ? { textStyles: { A: { size: 12 }, B: { size: 16 } } } : { paintStyles: { A: "#123456", B: "#abcdef" } };
    await run("define_tokens", styles);
    const [a, b] = await (effect ? figma.getLocalEffectStylesAsync() : text ? figma.getLocalTextStylesAsync() : figma.getLocalPaintStylesAsync());
    const item = effect ? figma.createFrame() : figma.createText();
    let original;
    if (effect) {
      await item.setEffectStyleIdAsync(a.id);
      original = item[method].bind(item);
    } else {
      // Simulate two style runs. Store the first run's id in undoable mock
      // plugin data rather than assuming a full-node setter covers ranges.
      item.characters = "AB";
      item.setPluginData(key, a.id);
      Object.defineProperty(item, key, { value: figma.mixed });
      const segments = item.getStyledTextSegments.bind(item);
      item.getStyledTextSegments = (fields, ...rest) => fields.includes(key) ? [
        { start: 0, end: 1, [key]: item.getPluginData(key) }, { start: 1, end: 2, [key]: b.id },
      ] : segments(fields, ...rest);
      a.getStyleConsumersAsync = async () => [{ node: item, fields: [key] }];
      original = (_, __, id) => item.setPluginData(key, id);
    }
    figma.commitUndo();
    const value = () => effect ? item.effectStyleId : item.getPluginData(key);
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let applied;
    item[method] = async (...args) => {
      entered.resolve(args);
      await gate.promise;
      await original(...args);
      applied = value();
    };
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const pending = server.call("replace_usages", { kind: "style", from: "A", to: "B" });
    try {
      const args = await Promise.race([entered.promise, pending]);
      assert.deepEqual(args, effect ? [b.id] : [0, 1, b.id]);
      await figma.ui.onmessage({ type: "cancel", id: (await sent).id });
      await sleep(40);
    } finally {
      gate.resolve();
    }
    assert.match(textOf(await pending), /cancelled/i);
    const status = await run("get_status");
    assert.equal(applied, b.id);
    assert.equal(value(), a.id, "the late write must be included in undo");
    assert.equal(status.lastCancellation.setters, "settled");
  });
}

for (const [command, method, key, props] of [
  ["update_nodes", "setFillStyleIdAsync", "fillStyleId", { fill: { style: "Accent" } }],
  ["update_nodes", "setStrokeStyleIdAsync", "strokeStyleId", { stroke: { style: "Accent" } }],
  ["update_nodes", "setTextStyleIdAsync", "textStyleId", { textStyle: "Body" }],
  ["update_nodes", "setEffectStyleIdAsync", "effectStyleId", { effectStyle: "Shadow" }],
  ["fix_design", "setFillStyleIdAsync", "fillStyleId"],
  ["fix_design", "setStrokeStyleIdAsync", "strokeStyleId"],
  ["fix_design", "setTextStyleIdAsync", "textStyleId"],
  ["link_prototype", "setReactionsAsync", "reactions"],
]) {
  test(command + " waits for a late " + method + " before undo", async () => {
    await run("define_tokens", {
      paintStyles: { Accent: "#123456" }, textStyles: { Body: { size: 14, lineHeight: 20 } }, effectStyles: { Shadow: { y: 4, blur: 8 } },
    });
    const spec = key === "textStyleId" ? { type: "text", text: "Body", size: 14, lineHeight: 20 } :
      { type: "frame", width: 120, height: 120, [key === "strokeStyleId" ? "stroke" : "fill"]: "#123456" };
    const { root } = await run("build_design", { spec });
    const node = await figma.getNodeByIdAsync(root.id);
    const target = figma.createFrame();
    figma.commitUndo();
    const before = node[key];
    const original = node[method].bind(node);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    let applied;
    node[method] = async (...args) => {
      started.resolve();
      await finish.promise;
      await original(...args);
      applied = node[key];
    };
    const sent = new Promise((resolve) => plugin.ws.once("message", (data) => resolve(JSON.parse(data.toString()))));
    const args = props ? { updates: [{ nodeId: root.id, props }] } :
      command === "fix_design" ? { nodeId: root.id } : { links: [{ from: root.id, to: target.id }] };
    const pending = server.call(command, args);
    try {
      const early = await Promise.race([started.promise, pending]);
      assert.equal(early, undefined, early && textOf(early));
      const { id } = await sent;
      await figma.ui.onmessage({ type: "cancel", id });
      await sleep(60);
    } finally {
      finish.resolve();
    }
    const reply = await pending;
    assert.match(textOf(reply), /cancelled[\s\S]*undo marker disappeared/);
    await call("execute_code", { code: "figma.createRectangle();" });
    assert.notEqual(applied, undefined, "the native setter actually finished");
    assert.notDeepEqual(applied, before);
    assert.deepEqual(node[key], before, "revert the setter, not just the preceding JS writes");
    figma.triggerUndo();
    assert.deepEqual(node[key], before, "undoing the next edit must not affect the previous layer");
    const { lastCancellation } = await run("get_status");
    assert.equal(lastCancellation.outcome, "unconfirmed", "the end marker verifies only one step");
    assert.equal(lastCancellation.undo, "marker removed");
    assert.equal(lastCancellation.setters, "settled");
  });
}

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

/** WCAG contrast, written apart from the tool. */
function contrastOf(a, b) {
  const light = (hex) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("make_palette keeps the brand colour, and its text can be read in both modes", async () => {
  for (const color of ["#0B6342", "#FFC629", "#B3412C", "#0EA5E9", "#0A0F3C", "#39FF14", "#C2185B", "#000000", "#FFFFFF"]) {
    const { tokens, contrast, tooLittleContrast } = await run("make_palette", { color, accent: "#7A3E9D" });
    const roles = tokens.collections[0].variables;
    assert.equal(roles["main/solid"].Light, color, "the brand is not adjusted");
    assert.equal(roles["accent/solid"].Light, "#7A3E9D");
    assert.match(contrast, /^All \d+ pairs/, `${color}: ${tooLittleContrast}`);
    for (const mode of ["Light", "Dark"]) {
      const reads = (text, ground, min) => {
        const value = contrastOf(roles[text][mode], roles[ground][mode]);
        assert.ok(value >= min, `${color} ${mode}: ${text} on ${ground} is ${value.toFixed(2)}`);
      };
      for (const ground of ["bg/page", "bg/surface", "bg/raised"]) {
        for (const text of ["text/default", "text/muted", "main/text", "accent/text", "danger/text", "warning/text", "success/text"]) reads(text, ground, 4.5);
        reads("line/control", ground, 3);
      }
      for (const role of ["main", "accent", "danger", "warning", "success"]) {
        reads(`${role}/on-solid`, `${role}/solid`, 4.5);
        reads(`${role}/text`, `${role}/soft`, 4.5);
      }
    }
  }
});

test("make_palette says what to watch, in place of changing the brand", async () => {
  const { notes } = await run("make_palette", { color: "#ffc629" });
  assert.match(notes[0], /^#FFC629 has only 1\.\d\d on the light page.*use main\/text for icons, lines and words/);
  assert.equal((await run("make_palette", { color: "#2563EB" })).notes, undefined);
});

test("make_palette keeps errors, warnings and success apart from the brand", async () => {
  // Found with the brand #C2410C: its danger colour, #C53732, looked like the brand's own button.
  const { makeTheme } = await import(ROOT + "skills/ui-design/scripts/palette.mjs");
  // Distance in OKLab, where equal steps look about equal; 0.1 tells two buttons apart.
  const lab = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const [l, m, s] = [[0.4122, 0.5363, 0.0514], [0.2119, 0.6807, 0.1074], [0.0883, 0.2817, 0.63]].map(([x, y, z]) => Math.cbrt(x * r + y * g + z * b));
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  const apart = (a, b) => Math.hypot(...lab(a).map((value, i) => value - lab(b)[i]));
  assert.ok(apart("#C2410C", "#C53732") < 0.06, "the pair that was too close");
  for (const [color, state] of [["#C2410C", "danger"], ["#E11D48", "danger"], ["#AF3C57", "danger"], ["#1F7236", "success"], ["#298646", "success"], ["#996600", "warning"], ["#F59E0B", "warning"]]) {
    const theme = makeTheme(color);
    for (const mode of ["light", "dark"]) {
      const [brand, other] = [theme[mode]["main/solid"], theme[mode][`${state}/solid`]];
      assert.ok(apart(brand, other) >= 0.095, `${color} ${mode}: ${state} ${other} beside ${brand}`);
    }
    assert.match(theme.notes.join(" "), new RegExp(`same family of colour as ${state}: .*icon and a word`), color);
  }
  const { notes } = await run("make_palette", { color: "#2563EB", accent: "#C2410C" });
  assert.match(notes.join(" "), /same family of colour as danger/, "an accent counts too");
});

test("define_tokens takes what make_palette returns", async () => {
  const { tokens } = await run("make_palette", { color: "#0B6342" });
  const { collections } = await run("define_tokens", tokens);
  assert.deepEqual([collections[0].name, collections[0].modes, collections[0].created.length], ["Color", ["Light", "Dark"], Object.keys(tokens.collections[0].variables).length]);
  const page = await variable("bg/page");
  assert.equal(Object.keys(page.valuesByMode).length, 2);
  assert.equal(page.resolvedType, "COLOR");
});

test("make_palette also gives CSS, a ramp and measured pairs", async () => {
  const { css } = await run("make_palette", { color: "#0B6342", format: "css" });
  assert.match(css, /^:root \{\n {2}color-scheme: light dark;[\s\S]*--main-solid: #0B6342;[\s\S]*@media \(prefers-color-scheme: dark\)/);

  const { ramp, pairs: beside } = await run("make_palette", { color: "#2563EB", format: "ramp", pairs: [{ text: "#000", background: "#FFF" }] });
  assert.deepEqual([ramp.length, ramp[0].step, ramp.at(-1).step, beside[0].ratio], [11, "50", "950", 21]);
  assert.ok(ramp.every((step, i) => !i || step.onWhite > ramp[i - 1].onWhite), "each step is darker than the one before");

  const { pairs } = await run("make_palette", { pairs: [{ text: "#111", background: "#ffffff" }, { text: "#777777", background: "#FFFFFF" }, { text: "#9CA3AF", background: "#FFFFFF" }] });
  assert.deepEqual(pairs.map((p) => p.enoughFor), ["all text", "text from 24 px, icons and borders of controls", "nothing that has to be read"]);
  assert.equal(pairs[0].nearestThatPasses, undefined);
  for (const pair of pairs) {
    assert.ok(Math.abs(pair.ratio - contrastOf(pair.text, pair.background)) <= 0.011, JSON.stringify(pair));
    if (pair.nearestThatPasses) assert.ok(contrastOf(pair.nearestThatPasses, pair.background) >= 4.5);
  }
});

test("make_palette explains wrong input", async () => {
  await fails("make_palette", {}, /Pass color to make a palette, or pairs/);
  await fails("make_palette", { color: "teal" }, /Not a hex colour: teal/);
  await fails("make_palette", { color: "#0B6342", accent: "#12345" }, /Not a hex colour: #12345/);
  await fails("make_palette", { pairs: [{ text: "#111", background: "white" }] }, /Not a hex colour: white/);
});

test("the script of the ui-design skill gives the same colours on its own", async () => {
  const script = (...args) => spawnSync(process.execPath, [join(ROOT, "skills", "ui-design", "scripts", "palette.mjs"), ...args], { encoding: "utf8" });
  const { tokens } = await run("make_palette", { color: "#B3412C", accent: "#0EA5E9" });
  const theme = script("theme", "#B3412C", "--accent", "#0EA5E9", "--format", "figma");
  assert.deepEqual([theme.status, JSON.parse(theme.stdout)], [0, tokens]);
  assert.equal(script("theme", "#B3412C", "--format", "css").stdout.trim(), (await run("make_palette", { color: "#B3412C", format: "css" })).css);
  const wrong = script("theme", "red");
  assert.deepEqual([wrong.status, wrong.stdout], [1, ""]);
  assert.match(wrong.stderr, /^Not a hex colour: red/);
});
