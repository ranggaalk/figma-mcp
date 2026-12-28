// A layer tree that asks Figma for each property once. Reading a property is slow
// there, and the rules of check_design look at the same ones again and again.

import { isBounded } from "./surfaces";
import { safe } from "./util";

/** Read as they are; undefined where a node type has no such property. */
const PROPERTIES = [
  "id", "type", "name", "width", "height", "absoluteBoundingBox", "absoluteTransform", "cornerRadius", "boundVariables",
  "fills", "strokes", "effects", "fillStyleId", "strokeStyleId", "strokeWeight", "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight",
  "layoutMode", "layoutWrap", "layoutPositioning", "layoutSizingHorizontal", "layoutSizingVertical", "primaryAxisAlignItems", "counterAxisAlignItems",
  "itemSpacing", "counterAxisSpacing", "gridColumnGap", "gridRowGap", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "strokesIncludedInLayout", "overflowDirection", "clipsContent", "isMask", "reactions",
  "characters", "fontSize", "fontName", "letterSpacing", "textCase", "textStyleId", "textAutoResize", "textAlignHorizontal",
] as const;

/** Has the property names of a node, so that the helpers for nodes take it too (see asNode). */
export interface Layer extends Readonly<Record<(typeof PROPERTIES)[number], any>> {
  readonly parent: Layer | null;
  /** Visible children. None for an instance: its contents are checked in the main component. */
  readonly children: Layer[];
  /** The children that auto layout places. */
  readonly flow: Layer[];
  /** See isBounded. */
  readonly bounded: boolean;
  /** The shapes of a small drawing: a vector, or a frame holding nothing but vectors. */
  readonly shapes: Layer[] | undefined;
}

export class Layer {
  constructor(
    readonly node: SceneNode,
    private readonly above?: Layer,
  ) {}
}

function once(name: string, read: (layer: any) => unknown): void {
  Object.defineProperty(Layer.prototype, name, {
    get() {
      const value = read(this);
      Object.defineProperty(this, name, { value });
      return value;
    },
  });
}

const MAX_ICON = 48;
const SHAPES: Record<string, boolean> = { VECTOR: true, BOOLEAN_OPERATION: true, LINE: true, STAR: true, POLYGON: true, ELLIPSE: true, RECTANGLE: true };

const visibleIn = (layer: Layer): Layer[] =>
  (safe(() => (layer.node as FrameNode).children) || []).filter((child) => child.visible !== false).map((child) => new Layer(child, layer));

/** Every shape in a layer, or undefined when it holds anything else (text, instances). */
function shapesIn(layer: Layer, children = layer.children): Layer[] | undefined {
  if (SHAPES[layer.type]) return [layer];
  const shapes: Layer[] = [];
  for (const child of children) {
    const inside = SHAPES[child.type] || child.type === "FRAME" || child.type === "GROUP" ? shapesIn(child) : undefined;
    if (!inside) return undefined;
    shapes.push(...inside);
  }
  return shapes;
}

for (const name of PROPERTIES) once(name, (layer) => safe(() => layer.node[name]));
once("parent", (layer) => layer.above || (layer.node.parent ? new Layer(layer.node.parent) : null));
once("children", (layer: Layer) => (layer.type === "INSTANCE" ? [] : visibleIn(layer)));
once("flow", (layer: Layer) => layer.children.filter((child) => child.layoutPositioning !== "ABSOLUTE" && child.isMask !== true));
once("bounded", (layer: Layer) => isBounded(asNode(layer)));
once("shapes", (layer: Layer) => {
  if (layer.width > MAX_ICON || layer.height > MAX_ICON) return undefined;
  const shapes = shapesIn(layer, layer.type === "INSTANCE" ? visibleIn(layer) : undefined);
  return shapes && shapes.some(({ type }) => type === "VECTOR" || type === "BOOLEAN_OPERATION") ? shapes : undefined;
});

/** The layer, for a helper that takes a node and only reads the properties above. */
export function asNode(layer: Layer): SceneNode {
  return layer as unknown as SceneNode;
}
