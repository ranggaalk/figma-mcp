// Tools for the design system: tokens, components, usages, fonts and icons.

import { z } from "zod";
import { outputPath, writeOutput } from "../files.js";
import { iconSvg, searchIcons } from "../icons.js";
import { loadPalette } from "../palette.js";
import { BUILD_TIMEOUT_MS, LONG_TIMEOUT_MS, PLUGIN_TIMEOUT_MARGIN_MS } from "../protocol.js";
import { formatTokens, type TokenData } from "../token-format.js";
import { normalizeNodeId, optionalId, READ_TIMEOUT_MS, resultWithScreenshot, SCAN_TIMEOUT_MS, screenshotSchema, textResult, type ToolContext } from "../tool-context.js";

const usageKind = z.enum(["variable", "style", "component"]);
const styleMap = z.record(z.string(), z.unknown());

export function registerSystemTools({ server, bridge, guarded }: ToolContext): void {
  server.registerTool(
    "define_tokens",
    {
      title: "Create or update design tokens",
      description: [
        "Create or update variables (with modes such as Light and Dark) and text, color and effect styles from one spec, usually in one undo step. Matching is by name, so running it again updates what changed and never duplicates; tokens the spec does not mention are left alone.",
        "",
        'A variable is a value ("#0969DA", 16, true), an alias ("{blue/500}"), one of those per mode ({"Light":"{white}","Dark":"{gray/900}"}), or {"value":…, "scopes":["TEXT_FILL"], "codeSyntax":{"web":"var(--bg)"}, "description":"…", "type":"string"}. The type follows from the value; text needs "type":"string".',
        "Example:",
        '{"collections":[{"name":"Primitives","variables":{"blue/500":"#0969DA","white":"#FFFFFF","gray/900":"#0F172A","space/4":16}},',
        ' {"name":"Semantic","modes":["Light","Dark"],"variables":{"bg/surface":{"Light":"{white}","Dark":"{gray/900}"},"accent/default":"{blue/500}"}}],',
        ' "textStyles":{"Heading/L":{"weight":600,"size":28,"lineHeight":36}},',
        ' "effectStyles":{"Shadow/M":{"y":4,"blur":16,"color":"#0F172A14"}}}',
      ].join("\n"),
      inputSchema: {
        collections: z
          .array(z.looseObject({ name: z.string(), modes: z.array(z.string()).optional(), variables: styleMap.optional() }))
          .optional()
          .describe("Variable collections. Leave modes out for a single mode."),
        textStyles: styleMap.optional().describe('Name → { font (default Inter), weight, italic, size, lineHeight, letterSpacing, description }.'),
        paintStyles: styleMap.optional().describe('Name → color or alias, e.g. {"Accent":"{accent/default}"}. Variables alone are usually enough.'),
        effectStyles: styleMap.optional().describe('Name → shadow { x, y, blur, spread, color, inner } or a list of them.'),
        dryRun: z.boolean().default(false).describe("Only report what would be created or changed."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    (params, { signal }) =>
      guarded(async () => {
        if (!params.collections && !params.textStyles && !params.paintStyles && !params.effectStyles) {
          throw new Error("Nothing to define: pass collections, textStyles, paintStyles or effectStyles.");
        }
        return textResult(await bridge.request("define_tokens", params, BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS, signal));
      }),
  );

  server.registerTool(
    "make_palette",
    {
      title: "Make a colour palette with checked contrast",
      description: [
        "From one brand colour, make roles for a light and a dark mode (page, surface, text, lines, main, danger, warning, success) with measured contrast. The brand colour itself stays as given. Changes nothing in Figma: pass `tokens` on to define_tokens.",
        "Use it when the file has no colours yet; a file's own variables come first (get_styles). With `pairs` it measures text on backgrounds instead, and names the nearest colour that passes.",
      ].join("\n"),
      inputSchema: {
        color: z.string().optional().describe('The brand or main colour, e.g. "#0B6342".'),
        accent: z.string().optional().describe("A second colour with a role of its own."),
        format: z.enum(["figma", "css", "ramp"]).default("figma").describe('"figma": input for define_tokens. "css": custom properties. "ramp": eleven steps of the colour.'),
        pairs: z
          .array(z.object({ text: z.string(), background: z.string() }))
          .min(1)
          .max(50)
          .optional()
          .describe('Pairs to measure, e.g. [{"text":"#6B7280","background":"#FFFFFF"}].'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ color, accent, format, pairs }) =>
      guarded(async () => {
        if (!color && !pairs) throw new Error("Pass color to make a palette, or pairs to measure contrast.");
        const palette = await loadPalette();
        const measured = pairs ? { pairs: pairs.map((pair) => palette.checkPair(pair.text, pair.background)) } : {};
        if (!color) return textResult(measured);
        if (format === "ramp") return textResult({ ramp: palette.makeRamp(color), ...measured });
        const theme = palette.makeTheme(color, accent);
        const contrast = theme.weak.length ? { tooLittleContrast: theme.weak } : { contrast: `All ${theme.checked} pairs of text and controls pass.` };
        const notes = theme.notes.length ? { notes: theme.notes } : {};
        return textResult({ ...(format === "css" ? { css: palette.themeCss(theme) } : { tokens: palette.themeTokens(theme) }), ...contrast, ...notes, ...measured });
      }),
  );

  server.registerTool(
    "export_tokens",
    {
      title: "Write design tokens to a file",
      description:
        "Export the file's variables and styles for code: CSS custom properties (modes as [data-theme] blocks, text styles as classes), a Tailwind v4 @theme, or JSON in the Design Tokens format. Aliases stay references. With path the file is written into the project; without it the text is returned.",
      inputSchema: {
        format: z.enum(["css", "tailwind", "json"]).default("css"),
        path: z.string().optional().describe('File to write, e.g. "src/styles/tokens.css". Relative to the project folder.'),
        collections: z.array(z.string()).optional().describe("Only these variable collections. Default: all."),
        includeStyles: z.boolean().default(true).describe("Also export color, text and effect styles."),
        modeSelector: z
          .string()
          .default('[data-theme="{mode}"]')
          .describe('CSS selector for the modes after the first, e.g. ".{mode}" for class="dark".'),
        overwrite: z.boolean().default(false).describe("Replace an existing file that this tool did not generate."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    ({ format, path, collections, includeStyles, modeSelector, overwrite }, { signal }) =>
      guarded(async () => {
        const target = path === undefined ? undefined : outputPath(path);
        const data = (await bridge.request("get_tokens", {}, READ_TIMEOUT_MS, signal)) as TokenData;
        const { text, count } = formatTokens(data, { format, collections, styles: includeStyles, modeSelector });
        if (!target) return textResult(text);
        const status = await writeOutput(target, text, { overwrite, generated: true, signal });
        return textResult({ path: target, status, tokens: count, format });
      }),
  );

  server.registerTool(
    "audit_design_system",
    {
      title: "Audit the design system",
      description:
        "Look through the whole file for tokens, styles and components nobody uses, several tokens with the same value, components without a description or without the states they need (hover, focus, disabled, error), and aliases that point nowhere. Changes nothing.",
      annotations: { readOnlyHint: true },
    },
    () => guarded(async () => textResult(await bridge.request("audit_design_system", {}, LONG_TIMEOUT_MS))),
  );

  server.registerTool(
    "find_usages",
    {
      title: "Find where a token or component is used",
      description:
        "List the layers that use a variable, a style or a component, and the tokens and styles that take their value from it. Use it before renaming, replacing or deleting one.",
      inputSchema: {
        kind: usageKind,
        name: z.string().describe('Name ("color/primary", "Button"), id or library key.'),
        withinNodeId: z.string().optional().describe("Only look inside this node."),
        allPages: z.boolean().default(true).describe("Look on every page, not only the current one."),
        insideInstances: z.boolean().default(false).describe("Also list layers inside instances, which normally follow their main component."),
        limit: z.number().int().min(1).max(500).default(50),
      },
      annotations: { readOnlyHint: true },
    },
    ({ withinNodeId, ...params }) =>
      guarded(async () => textResult(await bridge.request("find_usages", { ...params, withinNodeId: optionalId(withinNodeId) }, SCAN_TIMEOUT_MS))),
  );

  server.registerTool(
    "replace_usages",
    {
      title: "Replace a token or component everywhere",
      description:
        "Make every layer that uses one variable, style or component use another, usually in one undo step. Swapped instances keep their texts and overrides where the new component has the same properties. The old one stays in the file. Try it with dryRun first when many layers are involved.",
      inputSchema: {
        kind: usageKind,
        from: z.string().describe("Name, id or library key of what to replace."),
        to: z.string().describe("Name, id or library key of the replacement; must be of the same type."),
        withinNodeId: z.string().trim().min(1).optional().describe("Restrict layer changes to this node and its descendants."),
        allPages: z.boolean().default(true),
        inTokens: z.boolean().optional().describe("Variables: also update file-wide tokens and styles. Defaults to false with withinNodeId or allPages: false, true for the whole file."),
        dryRun: z.boolean().default(false).describe("Only report what would change."),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ withinNodeId, inTokens, ...params }, { signal }) =>
      guarded(async () =>
        resultWithScreenshot(
          await bridge.request(
            "replace_usages",
            { ...params, withinNodeId: optionalId(withinNodeId), inTokens: inTokens ?? (withinNodeId === undefined && params.allPages) },
            LONG_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
            signal,
          ),
        ),
      ),
  );

  server.registerTool(
    "create_component_set",
    {
      title: "Create components with variants and properties",
      description: [
        "Turn layers into a component, combine several into one component set with variants, and connect text, boolean and instance-swap properties to layers by name. With componentId, add variants or properties to an existing one.",
        "Build each variant first with build_design (type component or frame), with the same layer names in all of them.",
        'Example: {"name":"Button","variants":[{"nodeId":"1:2","props":{"Kind":"Primary","State":"Default"}},{"nodeId":"1:5","props":{"Kind":"Primary","State":"Hover"}}],"properties":[{"name":"Label","type":"text","layer":"Label"},{"name":"Show icon","type":"boolean","layer":"Icon"}]}',
        "Converting a frame gives it a new ID. On failure automatic undo is skipped. If conversion started, inspect the reported IDs, layers and properties before retrying. The old IDs may no longer exist.",
      ].join("\n"),
      inputSchema: {
        name: z.string().optional().describe('Component name, e.g. "Button".'),
        description: z.string().optional().describe("When to use it; shown in the assets panel and in get_components."),
        componentId: z.string().optional().describe("Existing component or set (id or name) to extend."),
        variants: z
          .array(z.object({ nodeId: z.string(), props: z.record(z.string(), z.string()).optional() }))
          .optional()
          .describe("Layers to use. One without props becomes a single component; several each need props."),
        properties: z
          .array(
            z.object({
              name: z.string().min(1),
              type: z.enum(["text", "boolean", "swap"]).describe("text: the characters; boolean: show or hide; swap: which component an instance shows."),
              layer: z.string().describe("Name of the layer it controls, in every variant."),
              default: z.union([z.string(), z.boolean()]).optional().describe("Default: what the layer has now."),
              options: z.array(z.string()).optional().describe("swap: components to suggest, by name or id."),
            }),
          )
          .optional(),
        screenshot: screenshotSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ variants, componentId, ...params }, { signal }) =>
      guarded(async () =>
        resultWithScreenshot(
          await bridge.request(
            "create_component_set",
            {
              ...params,
              componentId: optionalId(componentId),
              variants: variants?.map((variant) => ({ ...variant, nodeId: normalizeNodeId(variant.nodeId) })),
            },
            BUILD_TIMEOUT_MS + PLUGIN_TIMEOUT_MARGIN_MS,
            signal,
          ),
        ),
      ),
  );

  server.registerTool(
    "list_fonts",
    {
      title: "List available fonts",
      description: "Search the font families Figma can use here, with their weights and styles. Use it before choosing a font other than Inter.",
      inputSchema: {
        query: z.string().optional().describe('Part of the family name, e.g. "jakarta".'),
        limit: z.number().int().min(1).max(200).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    (params) => guarded(async () => textResult(await bridge.request("list_fonts", params, READ_TIMEOUT_MS))),
  );

  server.registerTool(
    "find_icons",
    {
      title: "Find icons",
      description:
        'Search the Lucide icon set (about 2,200 outline icons, works offline) in English or Indonesian. Place one with build_design: {"type":"svg","icon":"search","width":20,"color":{"variable":"text/default"}}. Look first whether the file has its own icon components (get_components).',
      inputSchema: {
        query: z.string().min(1).describe('What the icon shows or means, e.g. "delete", "keranjang".'),
        limit: z.number().int().min(1).max(100).default(20),
        withSvg: z.boolean().default(false).describe("Also return the SVG markup, for h.build in execute_code or for code."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ query, limit, withSvg }) =>
      guarded(async () => {
        const { total, names } = searchIcons(query, limit);
        if (!names.length) return textResult({ total, icons: [], hint: "Try another word for what the icon shows, in English." });
        return textResult({ total, icons: withSvg ? names.map((name) => ({ name, svg: iconSvg(name) })) : names });
      }),
  );
}
