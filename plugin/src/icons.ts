// Telling an icon from a frame that lays something out, and setting the weight of its lines.

/** Frames up to this size that hold only shapes are taken to be icons. */
export const MAX_ICON = 64;

const DRAWN: Record<string, boolean> = { VECTOR: true, BOOLEAN_OPERATION: true, STAR: true, POLYGON: true };
const PLAIN: Record<string, boolean> = { LINE: true, ELLIPSE: true, RECTANGLE: true };

/** At least one paint that shows. Paints that differ inside one vector (`figma.mixed`) count as none here. */
export function hasPaint(paints: unknown): boolean {
  return Array.isArray(paints) && paints.some((p: Paint) => p.visible !== false && p.opacity !== 0);
}

const isPicture = (shape: any) => Array.isArray(shape.fills) && shape.fills.some((p: Paint) => p.type === "IMAGE" || p.type === "VIDEO");

/**
 * Whether a frame, component or instance is an icon: small, no auto layout, no border of its own, and
 * nothing but shapes inside, in groups or not. Strict on purpose, since an icon is scaled as a whole
 * and a frame is not:
 * - A frame inside counts as grouping only when it covers the icon. A smaller one makes the outer
 *   frame a touch target around an icon, or a row of them.
 * - Without a real vector every shape has to be an outline ("layout-grid" may be four rectangles),
 *   so progress bars and switches stay frames.
 */
export function isIcon(node: SceneNode): node is FrameNode | ComponentNode | InstanceNode {
  if (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "INSTANCE") return false;
  if (node.width > MAX_ICON || node.height > MAX_ICON || node.layoutMode !== "NONE" || hasPaint(node.strokes)) return false;
  const shapes: SceneNode[] = [];
  const onlyShapes = (parent: ChildrenMixin): boolean =>
    parent.children.every((child) => {
      if (DRAWN[child.type] || PLAIN[child.type]) {
        shapes.push(child);
        return !isPicture(child);
      }
      if (child.type === "GROUP") return onlyShapes(child);
      const covers = child.width >= node.width - 0.5 && child.height >= node.height - 0.5;
      return child.type === "FRAME" && covers && onlyShapes(child);
    });
  if (!onlyShapes(node) || !shapes.length) return false;
  return shapes.some((shape) => DRAWN[shape.type]) || shapes.every((shape) => hasPaint((shape as any).strokes) && !hasPaint((shape as any).fills));
}

/** Gives every stroked shape in an icon the same line weight. Filled icons have none, so nothing changes. */
export function setLineWeight(icon: SceneNode, weight: number): void {
  for (const part of "findAll" in icon ? (icon as FrameNode).findAll() : []) {
    if (hasPaint((part as any).strokes)) (part as VectorNode).strokeWeight = weight;
  }
}
