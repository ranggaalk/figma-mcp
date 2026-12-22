// Built-in skills: the get_skill tool, skill:// resources and prompts.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connectPlugin, jsonOf, ROOT, startServer, testPort, textOf } from "./helpers.mjs";
import { createMockFigma } from "./mock-figma.mjs";

const PORT = testPort(3907);
const SKILLS = ["accessibility", "design-direction", "design-system", "ux-writing"];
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

test("the tool description tells agents what each skill is for", async () => {
  const { tools } = await server.client.listTools();
  const tool = tools.find((t) => t.name === "get_skill");
  for (const name of SKILLS) assert.match(tool.description, new RegExp(`- ${name}: `));
  assert.deepEqual(tool.inputSchema.properties.name.enum, SKILLS);
});

test("skills are also MCP resources", async () => {
  const { resources } = await server.client.listResources();
  const skills = resources.filter((r) => r.uri.startsWith("skill://"));
  assert.deepEqual(skills.map((r) => r.uri).sort(), SKILLS.map((n) => `skill://figma-bridge/${n}`));
  assert.ok(skills.every((r) => r.mimeType === "text/markdown"));
  const read = await server.client.readResource({ uri: "skill://figma-bridge/accessibility" });
  assert.match(read.contents[0].text, /^# Accessibility in designs/);
});

test("prompts bring the brief and the matching skill", async () => {
  const { prompts } = await server.client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["audit_design", "design_screen", "review_copy", "setup_design_system"]);

  const design = await server.client.getPrompt({ name: "design_screen", arguments: { brief: "Pricing page for teams", platform: "desktop 1440" } });
  const text = design.messages[0].content.text;
  assert.match(text, /Pricing page for teams/);
  assert.match(text, /Platform: desktop 1440/);
  assert.match(text, /# Designing a screen/);

  const audit = await server.client.getPrompt({ name: "audit_design", arguments: { nodeId: "12:34" } });
  assert.match(audit.messages[0].content.text, /Review the node 12:34 .* read-only: do not change anything/);
  assert.match(audit.messages[0].content.text, /# Accessibility in designs/);

  const copy = await server.client.getPrompt({ name: "review_copy", arguments: {} });
  assert.match(copy.messages[0].content.text, /the frame selected in Figma/);
  assert.match(copy.messages[0].content.text, /# Writing interface text/);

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

test("skills only mention tools that exist, and follow the SKILL.md format", async () => {
  const { tools } = await server.client.listTools();
  const toolNames = new Set(tools.map((t) => t.name));
  const dir = join(ROOT, "skills");
  for (const name of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    const text = readFileSync(join(dir, name, "SKILL.md"), "utf8");
    const meta = /^---\n([\s\S]*?)\n---/.exec(text)[1];
    assert.match(meta, new RegExp(`^name: ${name}$`, "m"), `${name}: frontmatter name matches the folder`);
    const description = /^description: (.*)$/m.exec(meta)[1];
    assert.ok(description.length <= 1024, `${name}: description fits the 1024-character limit`);
    // Inline code that looks like a tool name must be one.
    for (const [, word] of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
      assert.ok(toolNames.has(word), `${name} mentions \`${word}\`, which is not a tool`);
    }
  }
});
