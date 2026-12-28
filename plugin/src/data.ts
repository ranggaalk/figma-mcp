// fill_from_data: repeating a card or row once per record.

import type { CommandParams } from "../../src/protocol";
import { fontsOfTextNode, loadFonts } from "./fonts";
import { cloneInto, instanceAround, isInside, requireUnused, targetNode, walk } from "./layers";
import { errorMessage, safe, type Json } from "./util";

type Row = Record<string, unknown>;

const friendly = (name: string) => (name.lastIndexOf("#") > 0 ? name.slice(0, name.lastIndexOf("#")) : name);
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]/g, "");
const PLACEHOLDER = /\{\{\s*([^}]+?)\s*\}\}/g;

type Slot =
  | { kind: "text"; layer: string; node: TextNode; template?: string }
  | { kind: "visible"; layer: string; node: SceneNode }
  | { kind: "property"; layer: string; node: InstanceNode; property: string; type: ComponentPropertyType };

/** Places in a row that can take a value: component properties, text layers, and any layer's visibility. */
function slotsIn(row: SceneNode): Slot[] {
  const slots: Slot[] = [];
  walk(
    row,
    (node) => {
      if (node.type === "INSTANCE") {
        const properties = safe(() => node.componentProperties) || {};
        for (const key of Object.keys(properties)) slots.push({ kind: "property", layer: friendly(key), node, property: key, type: properties[key].type });
      }
      if (node.type === "TEXT") slots.push({ kind: "text", layer: node.name, node, template: node.characters.search(PLACEHOLDER) !== -1 ? node.characters : undefined });
      else if (node !== row) slots.push({ kind: "visible", layer: node.name, node });
    },
    true,
  );
  return slots;
}

const asText = (value: unknown) => (value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));

function truthy(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  const text = asText(value).trim().toLowerCase();
  if (["true", "yes", "ya", "1"].indexOf(text) !== -1) return true;
  if (["false", "no", "tidak", "0", ""].indexOf(text) !== -1) return false;
  return undefined;
}

/** Plain true/false only: "0" next to a layer "Stock" is a number, not a wish to hide it. */
function flagOf(value: unknown): boolean | undefined {
  return value === true || value === "true" ? true : value === false || value === "false" ? false : undefined;
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === "";

async function setText(node: TextNode, value: string): Promise<void> {
  if (node.characters === value) return;
  await loadFonts(fontsOfTextNode(node));
  node.characters = value;
}

class Filler {
  readonly used: Record<string, string[]> = {};
  readonly problems: Json[] = [];

  constructor(
    private readonly columns: string[],
    /** Layer or property name → column. */
    private readonly mapping: Record<string, string>,
    /** Columns with nothing but true and false: they show or hide layers, text layers too. */
    private readonly flags: string[],
  ) {}

  /** Which column goes into a slot: what the mapping says, or else the one with the same name. */
  private columnFor(slot: Slot): string | undefined {
    if (this.mapping[slot.layer] !== undefined) return this.mapping[slot.layer];
    const mapped = Object.keys(this.mapping).map((layer) => this.mapping[layer]);
    return this.columns.filter((column) => mapped.indexOf(column) === -1 && plain(column) === plain(slot.layer) && plain(column) !== "")[0];
  }

  /** A property and its text layer often share a name; the property is the one to set. */
  private planFor(row: SceneNode): Array<{ slot: Slot; column?: string }> {
    const slots = slotsIn(row);
    const taken: Record<string, boolean> = {};
    const plan: Array<{ slot: Slot; column?: string }> = [];
    for (const slot of slots) {
      if (slot.kind !== "property") continue;
      const column = this.columnFor(slot);
      if (column === undefined) continue;
      taken[column] = true;
      plan.push({ slot, column });
    }
    for (const slot of slots) {
      if (slot.kind === "text" && slot.template) plan.push({ slot });
      else if (slot.kind === "text") {
        const column = this.columnFor(slot);
        if (column !== undefined && !taken[column] && this.flags.indexOf(column) === -1) plan.push({ slot, column });
      }
    }
    const texts = plan.map((entry) => entry.column);
    for (const slot of slots) {
      if (slot.kind === "property" || (slot.kind === "text" && slot.template)) continue;
      const column = this.columnFor(slot);
      if (column === undefined || texts.indexOf(column) !== -1) continue;
      plan.push({ slot: { kind: "visible", layer: slot.layer, node: slot.node }, column });
    }
    return plan;
  }

  private readonly placeholder = (name: string) => this.columns.filter((column) => column === name || plain(column) === plain(name))[0];

  /** Whether any of the records has a value that would go somewhere in this row. */
  matches(row: SceneNode, records: Row[]): boolean {
    return this.planFor(row).some(({ slot, column }) => {
      if (slot.kind === "text" && slot.template) {
        return (slot.template.match(PLACEHOLDER) || []).some((whole) => this.placeholder(whole.slice(2, -2).trim()) !== undefined);
      }
      return column !== undefined && (slot.kind !== "visible" || records.some((record) => flagOf(record[column]) !== undefined));
    });
  }

  async fill(row: SceneNode, record: Row, index: number): Promise<void> {
    const properties: Array<{ node: InstanceNode; values: Record<string, string | boolean> }> = [];
    const plan = this.planFor(row);
    const note = (column: string, layer: string) => {
      this.used[column] = this.used[column] || [];
      if (this.used[column].indexOf(layer) === -1) this.used[column].push(layer);
    };
    const problem = (layer: string, reason: string) => this.problems.push({ row: index + 1, layer, reason });

    for (const { slot, column } of plan) {
      try {
        if (slot.kind === "text" && slot.template) {
          const text = slot.template.replace(PLACEHOLDER, (whole, name: string) => {
            const key = this.placeholder(name);
            if (key === undefined) return whole;
            note(key, slot.layer);
            return asText(record[key]);
          });
          await setText(slot.node, text);
          continue;
        }
        if (column === undefined) continue;
        const value = record[column];
        if (slot.kind === "text") await setText(slot.node, asText(value));
        else if (slot.kind === "visible") {
          const visible = flagOf(value);
          if (visible === undefined) continue;
          slot.node.visible = visible;
        } else {
          const flag = truthy(value);
          if (slot.type === "BOOLEAN" && flag === undefined) {
            problem(slot.layer, `"${asText(value)}" is not true or false`);
            continue;
          }
          let entry = properties.filter((p) => p.node === slot.node)[0];
          if (!entry) properties.push((entry = { node: slot.node, values: {} }));
          entry.values[slot.property] = slot.type === "BOOLEAN" ? (flag as boolean) : asText(value);
          if (slot.type === "TEXT") {
            for (const text of slot.node.findAllWithCriteria({ types: ["TEXT"] })) await loadFonts(safe(() => fontsOfTextNode(text)) || []);
          }
        }
        note(column, slot.layer);
      } catch (err) {
        problem(slot.layer, errorMessage(err));
      }
    }
    // Last: choosing another variant can replace the layers inside.
    for (const { node, values } of properties) {
      try {
        node.setProperties(values);
      } catch (err) {
        problem(node.name, errorMessage(err));
      }
    }
  }
}

export async function fillFromData(params: CommandParams["fill_from_data"], beginWrite: () => void): Promise<{ json: Json; touched: SceneNode[] }> {
  if (typeof params.nodeId !== "string" || !params.nodeId.trim()) throw new Error("fill_from_data requires a non-empty nodeId.");
  const template = await targetNode(params.nodeId, "the card or row to repeat");
  if (instanceAround(template)) throw new Error(`"${template.name}" is inside an instance, where layers cannot be added. Detach the instance, or change its main component.`);
  if (template.type === "COMPONENT" || template.type === "COMPONENT_SET") {
    throw new Error(`"${template.name}" is a main component; copies of it would become new components. Place an instance of it and repeat that.`);
  }
  const { records } = params;
  const columns: string[] = [];
  for (const record of records) for (const key of Object.keys(record)) if (columns.indexOf(key) === -1) columns.push(key);
  const mapping = params.mapping || {};
  const layers = slotsIn(template).map((slot) => slot.layer);
  const layerNames = layers.filter((name, i) => layers.indexOf(name) === i);
  for (const layer of Object.keys(mapping)) {
    if (layers.indexOf(layer) === -1) throw new Error(`mapping: "${template.name}" has no layer or property named "${layer}". It has: ${layerNames.join(", ") || "none"}`);
    if (columns.indexOf(mapping[layer]) === -1) throw new Error(`mapping.${layer}: the data has no column "${mapping[layer]}". Columns: ${columns.join(", ")}`);
  }

  const parent = template.parent as BaseNode & ChildrenMixin;
  const others = params.replaceSiblings ? (parent.children.filter((node) => node !== template && node.type === template.type && node.name === template.name) as SceneNode[]) : [];
  // A matching frame may contain a main component used outside this list.
  // Check the entire set before copying, editing or removing any rows.
  const removing = new Set(others.map((node) => node.id));
  const isGoing = (instance: BaseNode) => isInside(instance, (up) => removing.has(up.id));
  for (const node of others) await requireUnused(node, `replaceSiblings (${node.id})`, isGoing, "");
  const flows = "layoutMode" in parent && (parent as FrameNode).layoutMode !== "NONE";
  const gap = params.gap !== undefined ? params.gap : 16;

  // Copies first: the template is still as the user made it, with its placeholders.
  const removed = others.length;
  const rows: SceneNode[] = [template];
  let index = parent.children.indexOf(template);
  const flags = columns.filter((column) => {
    const values = records.map((record) => record[column]).filter((value) => !isEmpty(value));
    return values.length > 0 && values.every((value) => flagOf(value) !== undefined);
  });
  const filler = new Filler(columns, mapping, flags);
  const noMatch = `No column matches a layer of "${template.name}". Columns: ${columns.join(", ")}. Layers: ${layerNames.join(", ") || "none"}. Name layers after the columns, write {{column}} in a text, or pass mapping`;
  if (!filler.matches(template, records)) throw new Error(noMatch);
  beginWrite();
  for (let i = 1; i < records.length; i++) {
    const copy = await cloneInto(template, parent, ++index);
    if (!flows) {
      copy.x = template.x;
      copy.y = template.y + i * (template.height + gap);
    }
    rows.push(copy);
  }
  for (const node of others) node.remove();

  for (let i = 0; i < rows.length; i++) await filler.fill(rows[i], records[i], i);

  const unused = columns.filter((column) => !filler.used[column]);
  const json: Json = { rows: rows.length, removed, filled: filler.used, ids: rows.map((row) => row.id) };
  if (!Object.keys(filler.used).length) throw new Error(noMatch);
  if (unused.length) json.unusedColumns = unused;
  if (filler.problems.length) json.problems = filler.problems.slice(0, 20);
  if (unused.length || filler.problems.length) json.layers = layerNames;
  return { json, touched: [template] };
}
