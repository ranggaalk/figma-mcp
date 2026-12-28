// What a layer looks like against what is behind it: solid paints, contrast,
// and whether a frame has an edge people can see. Shared by the checks.

import { safe } from "./util";

export function singleSolid(paints: unknown): SolidPaint | undefined {
  if (!Array.isArray(paints)) return undefined;
  const visible = paints.filter((p: Paint) => p.visible !== false);
  return visible.length === 1 && visible[0].type === "SOLID" ? (visible[0] as SolidPaint) : undefined;
}

function luminance(color: RGB): number {
  const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

export function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function blend(top: RGB, opacity: number, bottom: RGB): RGB {
  return {
    r: top.r * opacity + bottom.r * (1 - opacity),
    g: top.g * opacity + bottom.g * (1 - opacity),
    b: top.b * opacity + bottom.b * (1 - opacity),
  };
}

/** The solid color behind a node, from the nearest ancestor with a fill; undefined when that is a picture, a gradient or see-through. */
export function colorBehind(node: SceneNode): RGB | undefined {
  for (let current = node.parent; current && current.type !== "PAGE" && current.type !== "DOCUMENT"; current = current.parent) {
    const fills = (current as any).fills;
    if (!Array.isArray(fills) || fills.filter((p: Paint) => p.visible !== false).length === 0) continue;
    const solid = singleSolid(fills);
    return solid && (solid.opacity === undefined || solid.opacity >= 0.99) ? solid.color : undefined;
  }
  return { r: 1, g: 1, b: 1 };
}

/** A visible stroke or effect (shadow) draws the outline of the node. */
export function hasEdge(node: SceneNode): boolean {
  const n = node as any;
  const stroked = Array.isArray(n.strokes) && n.strokes.some((p: Paint) => p.visible !== false && p.opacity !== 0) && n.strokeWeight !== 0;
  return stroked || (Array.isArray(n.effects) && n.effects.some((e: Effect) => e.visible !== false));
}

/** Fills this close to what is behind them do not read as a surface of their own. */
export const SAME_SURFACE = 1.03;

/** People can see where this node begins and ends: a border, a shadow, a picture, or a fill that differs from what is behind it. */
export function isBounded(node: SceneNode): boolean {
  if (hasEdge(node)) return true;
  const fills = safe(() => (node as any).fills);
  const visible = Array.isArray(fills) ? fills.filter((p: Paint) => p.visible !== false && p.opacity !== 0) : [];
  if (!visible.length) return false;
  const solid = singleSolid(fills);
  const behind = colorBehind(node);
  if (!solid || !behind) return true;
  return contrast(blend(solid.color, solid.opacity === undefined ? 1 : solid.opacity, behind), behind) >= SAME_SURFACE;
}
