// Built-in skills: the get_skill tool, skill:// resources and prompts.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connectPlugin, jsonOf, ROOT, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3907);
const SKILLS = [
  "accessibility", "copywriting", "data-visualization", "design-direction", "design-handoff", "design-system", "polish-screen", "ui-design", "usability-review",
  "ux-writing",
];
/** Read one by one through get_skill, when the skill sends an agent there. */
const FILES = Object.fromEntries(
  Object.entries({
    accessibility: ["audit", "interactions"],
    copywriting: ["claims", "indonesian", "pages", "voice"],
    "data-visualization": ["data-checks"],
    "design-direction": ["responsive", "shared-files"],
    "design-handoff": ["prototype"],
    "design-system": ["components", "documentation", "governance", "migration", "tokens"],
    "ui-design": ["critique", "direction", "figma", "foundations", "patterns", "rework", "web"],
    "ux-writing": ["localization"],
  }).map(([skill, names]) => [skill, names.map((name) => `references/${name}.md`)]),
);
const UI_FILES = FILES["ui-design"];
/** One client cuts a skill off at 8,000 bytes. */
const MAX_SKILL_BYTES = 8000;
/** The craft rules of check_design, which polish-screen spreads over its passes. */
const CRAFT_RULES = [
  "duplicate-heading", "focal-point", "grouping", "icon-size", "invisible-surface", "mixed-formats", "near-alignment",
  "nested-radius", "padding-eaten", "sibling-mismatch", "small-text", "unlinked-number", "uppercase-labels",
];
let server;

before(async () => {
  server = await startServer({ port: PORT });
});
after(() => server.close());

test("get_skill lists the skills and reads one", async () => {
  const list = jsonOf(await server.call("get_skill"));
  assert.deepEqual(list.skills.map((s) => s.name), SKILLS);
  for (const skill of list.skills) {
    assert.ok(skill.description.length > 40, `${skill.name} has a real description`);
    assert.equal(skill.uri, `skill://figma-bridge/${skill.name}`);
  }
  const text = textOf(await server.call("get_skill", { name: "design-direction" }));
  assert.match(text, /^# Designing a screen/);
  assert.doesNotMatch(text, /^---/, "frontmatter is stripped");

  const unknown = await server.call("get_skill", { name: "nope" });
  assert.equal(unknown.isError, true);
});

test("get_skill also reads the files a skill refers to", async () => {
  const { skills } = jsonOf(await server.call("get_skill"));
  assert.deepEqual(Object.fromEntries(skills.filter((s) => s.files).map((s) => [s.name, s.files])), FILES, "only skills that have files list them");

  for (const [name, files] of Object.entries(FILES)) {
    const text = textOf(await server.call("get_skill", { name }));
    assert.match(text, /^# /);
    assert.ok(Buffer.byteLength(text) < MAX_SKILL_BYTES, `${name}: with the list of files it still fits every client`);
    // The call at the end works as written, and every file is listed.
    const end = text.lastIndexOf("\n---\n");
    const example = JSON.parse(/get_skill (\{.*?\})/.exec(text.slice(end))[1]);
    assert.match(textOf(await server.call("get_skill", example)), /^# /);
    const onDisk = readdirSync(join(ROOT, "skills", name, "references")).map((file) => `references/${file}`).sort();
    assert.deepEqual(onDisk, files);
    for (const file of files) {
      assert.ok(text.slice(0, end).includes(file), `${name}/SKILL.md says when to read ${file}`);
      assert.ok(text.slice(end).includes(file), `${name}: ${file} is in the list`);
      const read = textOf(await server.call("get_skill", { name, file }));
      assert.equal(read, readFileSync(join(ROOT, "skills", name, file), "utf8"));
    }
  }
  for (const file of ["rework", "Rework.md", " references/rework.md "]) {
    assert.match(textOf(await server.call("get_skill", { name: "ui-design", file })), /^# Making an existing screen better/, file);
  }

  const refused = async (args, message) => {
    const result = await server.call("get_skill", args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(textOf(result), message);
  };
  await refused({ name: "ui-design", file: "colours" }, /has no file "colours".*references\/figma\.md/);
  await refused({ name: "ui-design", file: "../SKILL.md" }, /has no file/);
  await refused({ name: "ui-design", file: "../../package.json" }, /has no file/);
  await refused({ name: "usability-review", file: "figma" }, /one text: call get_skill with the name alone/);
  await refused({ name: "ux-writing", file: "tokens" }, /has no file "tokens".*references\/localization\.md/);
  await refused({ file: "references/figma.md" }, /name of the skill/);
});

test("the tool description tells agents what each skill is for", async () => {
  const { tools } = await server.client.listTools();
  const tool = tools.find((t) => t.name === "get_skill");
  for (const name of SKILLS) assert.match(tool.description, new RegExp(`- ${name}: `));
  assert.deepEqual(tool.inputSchema.properties.name.enum, SKILLS);
});

test("skills are also MCP resources", async () => {
  const { resources } = await server.client.listResources();
  const skills = resources.filter((r) => r.uri.startsWith("skill://"));
  assert.deepEqual(skills.map((r) => r.uri).sort(), [...SKILLS, ...Object.entries(FILES).flatMap(([skill, files]) => files.map((file) => `${skill}/${file}`))].map((n) => `skill://figma-bridge/${n}`).sort());
  assert.ok(skills.every((r) => r.mimeType === "text/markdown"));
  const read = await server.client.readResource({ uri: "skill://figma-bridge/accessibility" });
  assert.match(read.contents[0].text, /^# Accessibility in designs/);
  const part = await server.client.readResource({ uri: "skill://figma-bridge/ui-design/references/web.md" });
  assert.match(part.contents[0].text, /^# Building in code/);
});

test("prompts bring the brief and the matching skill", async () => {
  const { prompts } = await server.client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["audit_design", "design_screen", "polish_screen", "review_copy", "setup_design_system"]);

  const design = await server.client.getPrompt({ name: "design_screen", arguments: { brief: "Pricing page for teams", platform: "desktop 1440" } });
  const text = design.messages[0].content.text;
  assert.match(text, /Pricing page for teams/);
  assert.match(text, /Platform: desktop 1440/);
  assert.match(text, /# UI design/);
  assert.match(text, /read design-direction with get_skill/);

  const audit = await server.client.getPrompt({ name: "audit_design", arguments: { nodeId: "12:34" } });
  assert.match(audit.messages[0].content.text, /Review the node 12:34 .* read-only: do not change anything/);
  assert.match(audit.messages[0].content.text, /# Accessibility in designs/);
  const auditInstructions = audit.messages[0].content.text.split("\n---\n")[0];
  assert.doesNotMatch(auditInstructions, /preview_design/, "the read-only prompt must not require temporary writes");

  const copy = await server.client.getPrompt({ name: "review_copy", arguments: {} });
  assert.match(copy.messages[0].content.text, /the frame selected in Figma/);
  assert.match(copy.messages[0].content.text, /# Writing interface text/);

  const polish = await server.client.getPrompt({ name: "polish_screen", arguments: { nodeId: "12:34", notes: "Keep the capitals" } });
  assert.match(polish.messages[0].content.text, /Polish the node 12:34 /);
  assert.match(polish.messages[0].content.text, /Notes: Keep the capitals/);
  assert.match(polish.messages[0].content.text, /# Polishing a screen/);
  const selected = await server.client.getPrompt({ name: "polish_screen", arguments: {} });
  assert.match(selected.messages[0].content.text, /Polish the frame selected in Figma/);
  assert.doesNotMatch(selected.messages[0].content.text, /Notes:|undefined/);

  const system = await server.client.getPrompt({ name: "setup_design_system", arguments: { brief: "Brand blue #0969DA" } });
  assert.match(system.messages[0].content.text, /Brief: Brand blue #0969DA/);
  assert.match(system.messages[0].content.text, /# Design systems in Figma/);
});

/** The JSON examples in skills/design-system/SKILL.md: a define_tokens and a create_component_set call. */
function recipes() {
  const skill = readFileSync(join(ROOT, "skills", "design-system", "SKILL.md"), "utf8");
  const blocks = [...skill.matchAll(/^[ \t]*```json\n([\s\S]*?)^[ \t]*```/gm)].map((m) => JSON.parse(m[1]));
  assert.equal(blocks.length, 2, "tokens and a component set");
  return { tokens: blocks[0], component: blocks[1] };
}

test("the design-system recipes run as written", async () => {
  // Runs the examples through the tools (against the mock), so they cannot drift
  // into something the tools refuse.
  const figma = createMockFigma();
  const plugin = await connectPlugin({ port: PORT, figma });
  const run = async (name, args) => {
    const result = await server.call(name, args);
    assert.equal(result.isError, undefined, textOf(result));
    return jsonOf(result);
  };
  try {
    const { tokens, component } = recipes();
    await run("define_tokens", tokens);
    const styles = await run("get_styles");
    const theme = styles.variableCollections.find((c) => c.name === "Theme");
    assert.deepEqual(theme.modes.map((m) => m.name), ["Light", "Dark"]);
    const surface = theme.variables.find((v) => v.name === "bg/surface");
    assert.ok(Object.values(surface.valuesByMode).every((value) => value.alias), "semantic tokens alias primitives");
    assert.ok(styles.variableCollections.find((c) => c.name === "Dimension").variables.some((v) => v.name === "space/16"));
    assert.deepEqual(styles.textStyles.map((s) => s.name), ["Heading/H1", "Body/Base", "Label/Small"]);
    assert.equal(styles.effectStyles[0].name, "Elevation/1");

    const built = await run("build_design", {
      spec: {
        type: "frame",
        name: "Components",
        layout: "horizontal",
        gap: 24,
        children: ["Primary", "Secondary"].map((kind) => ({
          type: "component",
          name: kind,
          padding: [10, 16],
          children: [
            { type: "svg", name: "Icon", icon: "plus", width: 16 },
            { type: "text", name: "Label", text: "Button", textStyle: "Label/Small" },
          ],
        })),
      },
    });
    const ids = built.nodes.filter((n) => n.type === "COMPONENT").map((n) => n.id);
    component.variants.forEach((variant, i) => (variant.nodeId = ids[i]));
    await run("create_component_set", component);
    const set = (await run("get_components", { query: "Button" })).local[0];
    assert.equal(set.type, "COMPONENT_SET");
    assert.ok(Object.keys(set.properties).some((k) => k.startsWith("Label#")));
    assert.deepEqual(set.properties.Kind.variantOptions, ["Primary", "Secondary"]);
    await run("build_design", { spec: { type: "instance", component: "Button", variant: { Kind: "Secondary" }, props: { Label: "Save", "Show icon": true } } });
  } finally {
    await plugin.close();
  }
});

test("the token recipe still works on plans that allow one mode", async () => {
  // Found in Figma: addMode throws "Limited to 1 modes only" on some plans.
  const figma = createMockFigma({ maxModes: 1 });
  const plugin = await connectPlugin({ port: PORT, figma });
  try {
    const result = await server.call("define_tokens", recipes().tokens);
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(jsonOf(result).skippedModes[0].mode, "Dark");
    const styles = jsonOf(await server.call("get_styles"));
    assert.deepEqual(styles.variableCollections.find((c) => c.name === "Theme").modes.map((m) => m.name), ["Light"]);
  } finally {
    await plugin.close();
  }
});

test("polish-screen names each craft rule of check_design in one pass, and no other", () => {
  const skill = readFileSync(join(ROOT, "skills", "polish-screen", "SKILL.md"), "utf8");
  const passes = [...skill.matchAll(/^\d\. \*\*[^*]+\*\* \(([^)]+)\)/gm)].map((m) => [...m[1].matchAll(/`([^`]+)`/g)].map((id) => id[1]));
  assert.equal(passes.length, 5, "spacing, corners, alignment and icons, type, content");
  assert.deepEqual(passes.flat().sort(), CRAFT_RULES);
  // Anywhere else in the text, too: a word with a hyphen in code style is a rule or a skill.
  for (const [, word] of skill.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) assert.ok(CRAFT_RULES.includes(word) || SKILLS.includes(word), word);
});

test("the polish-screen recipes run as written", async () => {
  const figma = createMockFigma();
  const plugin = await connectPlugin({ port: PORT, figma });
  const run = async (name, args) => {
    const result = await server.call(name, args);
    assert.equal(result.isError, undefined, textOf(result));
    return jsonOf(result);
  };
  try {
    const skill = readFileSync(join(ROOT, "skills", "polish-screen", "SKILL.md"), "utf8");
    const row = (label, width) => ({ type: "frame", name: label, layout: "horizontal", gap: 8, children: [{ type: "svg", name: "Icon", icon: "house", width }, { type: "text", text: label }] });
    const built = await run("build_design", { spec: { type: "frame", name: "Dashboard", width: 800, padding: 24, gap: 16, children: [{ type: "text", text: "ACCOUNTS" }, row("Cards", 16), row("Savings", 20)] } });
    const original = built.nodes[0].id;

    const copyCall = JSON.parse(/`(\{"operations".*\})`/.exec(skill)[1]);
    Object.assign(copyCall.operations[0], { nodeId: original, x: 900, y: 0 });
    const copy = (await run("edit_layers", copyCall)).done[0].copies[0];
    const tree = await run("get_node", { nodeId: copy, depth: 4 });
    assert.deepEqual([tree.name, tree.x, tree.y], ["Dashboard (polished)", 900, 0]);
    const layer = (name, node = tree) => (node.name === name ? node : (node.children ?? []).map((child) => layer(name, child)).find(Boolean));

    const code = /```js\n([\s\S]*?)```/.exec(skill)[1].replace('"1:2"', JSON.stringify(original)).replace('"1:90"', JSON.stringify(copy));
    const compare = async () => (await run("execute_code", { code })).result;
    assert.deepEqual(await compare(), { lost: [], added: [] });

    // An empty frame with a smaller gap takes the heading and its content.
    const group = await run("build_design", { spec: { type: "frame", name: "Accounts", width: "fill", gap: 8 }, parentId: copy, index: 0 });
    const members = ["ACCOUNTS", "Cards", "Savings"].map((name) => layer(name).id);
    await run("edit_layers", { operations: members.map((nodeId) => ({ action: "move", nodeId, parentId: group.nodes[0].id })) });
    assert.deepEqual(await compare(), { lost: [], added: [] }, "regrouping keeps every text");

    const icon = layer("Icon", layer("Savings"));
    assert.match(skill, /`width`, `strokeWeight`, `color` on the icon/);
    await run("update_nodes", { updates: [{ nodeId: icon.id, props: { width: 16, strokeWeight: 1.5 } }] });
    assert.equal((await run("get_node", { nodeId: icon.id, depth: 0 })).width, 16);

    // A hidden, a deleted and a doubled text all show up.
    await run("update_nodes", { updates: [{ nodeId: layer("ACCOUNTS").id, props: { text: "Accounts" } }, { nodeId: members[1], props: { visible: false } }] });
    await run("edit_layers", { operations: [{ action: "copy", nodeId: members[2] }] });
    assert.deepEqual(await compare(), { lost: ["ACCOUNTS", "Cards"], added: ["Accounts", "Savings"] });
    await run("check_design", { nodeId: copy, maxIssues: 200 });
    await run("fix_design", { nodeId: copy });
    await run("show_in_figma", { nodeIds: [original, copy] });
  } finally {
    await plugin.close();
  }
});

test("skills only mention tools that exist, and follow the SKILL.md format", async () => {
  const { tools } = await server.client.listTools();
  const toolNames = new Set(tools.map((t) => t.name));
  const dir = join(ROOT, "skills");
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.(md|mjs)$/.test(file)) continue;
    const bytes = readFileSync(join(dir, file)).byteLength;
    assert.ok(bytes < MAX_SKILL_BYTES, `${file}: ${bytes} bytes`);
  }
  const check = (name, text) => {
    // Inline code that looks like a tool name must be one.
    for (const [, word] of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
      assert.ok(toolNames.has(word), `${name} mentions \`${word}\`, which is not a tool`);
    }
  };
  for (const [skill, files] of Object.entries(FILES)) {
    for (const file of files) {
      const text = readFileSync(join(dir, skill, file), "utf8");
      check(`${skill}/${file}`, text);
      // Files point to each other by path; the path must lead somewhere, here or in the skill named before it.
      for (const [, other, path] of text.matchAll(/(?:`([a-z-]+)`, (?:its )?)?`(references\/[a-z-]+\.md)`/g)) {
        assert.ok(FILES[SKILLS.includes(other) ? other : skill]?.includes(path), `${skill}/${file} points to ${path}`);
      }
    }
  }
  for (const name of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    const text = readFileSync(join(dir, name, "SKILL.md"), "utf8");
    check(name, text);
    const meta = /^---\n([\s\S]*?)\n---/.exec(text)[1];
    assert.match(meta, new RegExp(`^name: ${name}$`, "m"), `${name}: frontmatter name matches the folder`);
    const description = /^description: (.*)$/m.exec(meta)[1];
    assert.ok(description.length <= 1024, `${name}: description fits the 1024-character limit`);
    // The same files are used as skills by Claude Code and Codex, which read the header as YAML.
    assert.doesNotMatch(description, /: | #|^["'\[{&*!|>%@`]/, `${name}: the description is a plain YAML value`);
  }
});

test("the chart in data-visualization is built as written, and to scale", async () => {
  const figma = createMockFigma();
  const plugin = await connectPlugin({ port: PORT, figma });
  const run = async (name, args) => {
    const result = await server.call(name, args);
    assert.equal(result.isError, undefined, textOf(result));
    return jsonOf(result);
  };
  try {
    const skill = readFileSync(join(ROOT, "skills", "data-visualization", "SKILL.md"), "utf8");
    const spec = JSON.parse(/```json\n([\s\S]*?)```/.exec(skill)[1]);
    const built = await run("build_design", { spec });
    const chart = await run("get_node", { nodeId: built.nodes[0].id, depth: 3 });
    const bars = chart.children.flatMap((row) => row.children ?? []).filter((node) => /^Value \d+$/.test(node.name));
    assert.equal(bars.length, 2);
    const scale = bars.map((bar) => bar.width / Number(bar.name.slice(6)));
    assert.ok(Math.abs(scale[0] - scale[1]) < 0.05, `one scale for all bars: ${scale}`);
    // The sentence above the example works out one more length.
    const [, space, largest, value, length] = /With (\d+) px for the largest value \((\d+)\), (\d+) becomes (\d+)/.exec(skill).map(Number);
    assert.equal(Math.round((value / largest) * space), length);
    assert.equal(bars[0].width, space);
  } finally {
    await plugin.close();
  }
});

test("the call in design-handoff runs as written", async () => {
  const figma = createMockFigma();
  const plugin = await connectPlugin({ port: PORT, figma });
  const run = async (name, args) => {
    const result = await server.call(name, args);
    assert.equal(result.isError, undefined, textOf(result));
    return jsonOf(result);
  };
  try {
    const built = await run("build_design", { spec: { type: "frame", name: "Order", width: 390, children: [{ type: "text", text: "Kopi susu gula aren" }, { type: "frame", name: "Pay", children: [{ type: "text", text: "Bayar" }] }] } });
    const [screen, name, button] = ["Order", "Kopi susu gula aren", "Pay"].map((wanted) => built.nodes.find((node) => node.name === wanted).id);
    const skill = readFileSync(join(ROOT, "skills", "design-handoff", "SKILL.md"), "utf8");
    const ids = { "12:40": screen, "12:47": name, "12:52": button };
    const call = JSON.parse(/```json\n([\s\S]*?)```/.exec(skill)[1].replace(/"(12:\d+)"/g, (_, id) => JSON.stringify(ids[id])));
    const done = await run("prepare_handoff", call);
    assert.equal(done.status.status, "ready");
    const code = await run("get_code_context", { nodeId: screen });
    for (const note of call.notes) assert.ok(JSON.stringify(code).includes(JSON.stringify(note.text).slice(1, 40)), note.category);
  } finally {
    await plugin.close();
  }
});

test("an existing component gets its description the way design-system says", async () => {
  const figma = createMockFigma();
  const plugin = await connectPlugin({ port: PORT, figma });
  const run = async (name, args) => {
    const result = await server.call(name, args);
    assert.equal(result.isError, undefined, textOf(result));
    return jsonOf(result);
  };
  try {
    const built = await run("build_design", { spec: { type: "component", name: "Chip", children: [{ type: "text", text: "New" }] } });
    const description = "Deprecated: use Tag. Removed in 3.0";
    await run("create_component_set", { componentId: built.nodes[0].id, description });
    assert.equal((await run("get_components", { query: "Chip" })).local[0].description, description);
    // Durations as text: a plain number would come out in pixels.
    await run("define_tokens", { collections: [{ name: "Motion", variables: { "motion/duration/fast": { value: "200ms", type: "string" } } }] });
    assert.match(textOf(await server.call("export_tokens", { format: "css" })), /--motion-duration-fast: 200ms;/);
  } finally {
    await plugin.close();
  }
});
