// get_code_context: everything needed to turn a screen into code - CSS with token
// names, components with their properties, texts, and which layers are assets.

import type { CommandParams } from "../../src/protocol";
import { MAX_ICON } from "./icons";
import { targetNode, walk } from "./layers";
import { serializePropertyDefinitions, serializeVariableValue } from "./serialize";
import { round, safe, type Json } from "./util";

const SHAPES: Record<string, boolean> = { VECTOR: true, BOOLEAN_OPERATION: true, STAR: true, POLYGON: true, LINE: true, ELLIPSE: true, RECTANGLE: true };
const TEXT_TRANSFORM: Record<string, string> = { UPPER: "uppercase", LOWER: "lowercase", TITLE: "capitalize" };

const friendly = (name: string) => (name.lastIndexOf("#") > 0 ? name.slice(0, name.lastIndexOf("#")) : name);

/** A drawing to export as SVG rather than rebuild in HTML: shapes only, with at least one real vector. */
function isDrawing(node: SceneNode): boolean {
  if (node.type === "VECTOR" || node.type === "BOOLEAN_OPERATION" || node.type === "STAR" || node.type === "POLYGON") return true;
  if (!("children" in node) || node.type === "INSTANCE" || node.children.length === 0 || node.width > MAX_ICON || node.height > MAX_ICON) return false;
  let vectors = 0;
  let others = 0;
  for (const child of node.children) {
    walk(child, (part) => {
      if (part.type === "VECTOR" || part.type === "BOOLEAN_OPERATION" || part.type === "STAR" || part.type === "POLYGON") vectors++;
      else if (!SHAPES[part.type] && part.type !== "GROUP" && part.type !== "FRAME") others++;
    });
  }
  return vectors > 0 && others === 0;
}

const hasImage = (node: SceneNode) => {
  const fills = (node as any).fills;
  return Array.isArray(fills) && fills.some((paint: Paint) => paint.type === "IMAGE" && paint.visible !== false);
};

class Reader {
  count = 0;
  omitted = 0;
  private readonly variableIds: Record<string, boolean> = {};
  private readonly components: Record<string, Json> = {};
  private readonly fonts: Record<string, boolean> = {};
  private readonly assets: Json[] = [];
  private linksAvailable = true;

  constructor(private readonly options: { maxNodes: number; expandInstances: boolean }) {}

  async describe(node: SceneNode): Promise<Json | undefined> {
    if (node.visible === false) return undefined;
    if (this.count >= this.options.maxNodes) {
      this.omitted++;
      return undefined;
    }
    this.count++;
    const n = node as any;
    const out: Json = { id: node.id, name: node.name, type: node.type };
    const css = await this.cssOf(node);
    if (css) out.css = css;
    this.noteVariables(safe(() => n.boundVariables));

    if (isDrawing(node)) {
      out.asset = "svg";
      this.assets.push({ id: node.id, name: node.name, format: "svg" });
      return out;
    }
    if (hasImage(node)) {
      out.asset = "image";
      this.assets.push({ id: node.id, name: node.name, format: "png" });
    }
    if (node.type === "TEXT") this.describeText(node, out);
    if (node.type === "INSTANCE") {
      await this.describeInstance(node, out);
      if (!this.options.expandInstances) return out;
    }
    const notes = safe(() => n.annotations as Annotation[]);
    if (notes && notes.length) out.notes = notes.map((note) => note.labelMarkdown || note.label).filter(Boolean);
    const links = this.interactionsOf(n);
    if (links.length) out.interactions = links;

    if ("children" in node) {
      const children: Json[] = [];
      for (const child of node.children) {
        const described = await this.describe(child);
        if (described) children.push(described);
      }
      if (children.length) out.children = children;
    }
    return out;
  }

  private async cssOf(node: SceneNode): Promise<string | undefined> {
    try {
      const css = { ...(await node.getCSSAsync()) };
      // The text is given as typed, so the CSS has to say when it shows in capitals.
      const transform = node.type === "TEXT" && node.textCase !== figma.mixed ? TEXT_TRANSFORM[node.textCase] : undefined;
      if (transform && !css["text-transform"]) css["text-transform"] = transform;
      return Object.keys(css).map((key) => `${key}: ${css[key]}`).join("; ") || undefined;
    } catch (_) {
      return undefined;
    }
  }

  private describeText(node: TextNode, out: Json): void {
    out.text = node.characters;
    const segments = safe(() => node.getStyledTextSegments(["fontName", "fontSize", "textDecoration", "textCase"])) || [];
    for (const { fontName } of segments) this.fonts[`${fontName.family} ${fontName.style}`] = true;
    if (segments.length > 1) {
      out.spans = segments.map((segment) => {
        const span: Json = { text: segment.characters, font: `${segment.fontName.family} ${segment.fontName.style}`, size: segment.fontSize };
        if (segment.textDecoration !== "NONE") span.decoration = segment.textDecoration.toLowerCase();
        if (TEXT_TRANSFORM[segment.textCase]) span.textTransform = TEXT_TRANSFORM[segment.textCase];
        return span;
      });
    }
  }

  private async describeInstance(node: InstanceNode, out: Json): Promise<void> {
    let main: ComponentNode | null = null;
    try {
      main = await node.getMainComponentAsync();
    } catch (_) {
      // The library component was deleted.
    }
    const set = main && main.parent && main.parent.type === "COMPONENT_SET" ? (main.parent as ComponentSetNode) : undefined;
    const source = set || main;
    out.component = source ? source.name : node.name;
    const properties = safe(() => node.componentProperties) || {};
    const props: Json = {};
    for (const key of Object.keys(properties)) {
      let { value } = properties[key] as { value: unknown };
      if (properties[key].type === "INSTANCE_SWAP" && typeof value === "string") {
        const swapped = await figma.getNodeByIdAsync(value);
        if (swapped) value = swapped.name;
      }
      props[friendly(key)] = value;
    }
    if (Object.keys(props).length) out.props = props;
    const texts: string[] = [];
    walk(node, (part) => {
      if (part.visible === false) return false;
      if (part.type === "TEXT" && part.characters) texts.push(part.characters);
      return undefined;
    }, true);
    if (texts.length) out.texts = texts;
    if (source && !this.components[source.id]) await this.noteComponent(source);
    if (source) this.components[source.id].usedCount = (this.components[source.id].usedCount as number) + 1;
  }

  private async noteComponent(source: ComponentNode | ComponentSetNode): Promise<void> {
    const entry: Json = { name: source.name, id: source.id, usedCount: 0 };
    if (source.description) entry.description = source.description;
    const definitions = serializePropertyDefinitions(source);
    if (definitions) {
      const properties: Json = {};
      for (const key of Object.keys(definitions)) properties[friendly(key)] = definitions[key];
      entry.properties = properties;
    }
    // Links to the code, set with prepare_handoff. Not every plan allows reading them.
    if (this.linksAvailable) {
      try {
        const links = await source.getDevResourcesAsync();
        if (links.length) entry.links = links.map(({ name, url }) => ({ name, url }));
      } catch (_) {
        this.linksAvailable = false;
      }
    }
    this.components[source.id] = entry;
  }

  private interactionsOf(node: any): Json[] {
    const out: Json[] = [];
    for (const reaction of safe(() => node.reactions as Reaction[]) || []) {
      for (const action of reaction.actions || []) {
        const item: Json = { on: reaction.trigger ? reaction.trigger.type : undefined, do: action.type };
        if (action.type === "NODE") {
          item.do = action.navigation;
          item.to = action.destinationId;
        } else if (action.type === "URL") item.to = action.url;
        out.push(item);
      }
    }
    return out;
  }

  private noteVariables(bound: any): void {
    for (const key of Object.keys(bound || {})) {
      const value = bound[key];
      for (const alias of Array.isArray(value) ? value : [value]) if (alias && typeof alias.id === "string") this.variableIds[alias.id] = true;
    }
  }

  async tokens(): Promise<Json> {
    const out: Json = {};
    for (const id of Object.keys(this.variableIds)) {
      const variable = await figma.variables.getVariableByIdAsync(id);
      if (!variable) continue;
      const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
      const values: Json = {};
      for (const mode of collection ? collection.modes : []) {
        let value = variable.valuesByMode[mode.modeId] as any;
        const chain: string[] = [];
        // "accent/default" → "blue/500" → #0969DA. The raw value uses the target's first mode.
        for (let depth = 0; value && value.type === "VARIABLE_ALIAS" && depth < 10; depth++) {
          const next = await figma.variables.getVariableByIdAsync(value.id);
          if (!next) break;
          chain.push(next.name);
          value = next.valuesByMode[mode.modeId] || next.valuesByMode[Object.keys(next.valuesByMode)[0]];
        }
        const plain = serializeVariableValue(value);
        values[mode.name] = chain.length ? { alias: chain[0], value: plain } : plain;
      }
      out[variable.name] = { collection: collection ? collection.name : undefined, values: Object.keys(values).length === 1 ? values[Object.keys(values)[0]] : values };
    }
    return out;
  }

  summary(): Json {
    const out: Json = {};
    const components = Object.keys(this.components).map((id) => this.components[id]);
    if (components.length) out.components = components;
    if (this.assets.length) out.assets = this.assets;
    out.fonts = Object.keys(this.fonts);
    return out;
  }
}

export async function getCodeContext(params: CommandParams["get_code_context"]): Promise<Json> {
  const root = await targetNode(params.nodeId, "a frame");
  const reader = new Reader({ maxNodes: Math.max(1, Math.min(2000, params.maxNodes || 300)), expandInstances: params.expandInstances });
  const tree = await reader.describe(root);
  if (!tree) throw new Error(`"${root.name}" is hidden, so there is nothing to describe.`);
  const out: Json = { size: { width: round(root.width), height: round(root.height) }, tokens: await reader.tokens(), ...reader.summary(), tree };
  if (reader.omitted) out.note = `Stopped after ${reader.count} layers. Ask for the remaining parts by their own node id, or raise maxNodes.`;
  return out;
}
