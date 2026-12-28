// place_image: adding image files to the document.

import type { CommandParams } from "../../src/protocol";
import { freeSpot, resolveParent } from "./builder";
import { thumbnail } from "./export";
import { requireNode, round, type Json } from "./util";

export interface PlacedImage {
  node: SceneNode;
  json: Json;
  /** Waits until Figma draws the picture. Only there when a screenshot was asked for. */
  drawn?: () => Promise<void>;
}

/** Longest wait for a picture. One that is fully transparent cannot be seen, so it always takes this long. */
const DRAW_LIMIT_MS = 2000;
const DRAW_STEP_MS = 30;
/** Leaves no trace in an export. With opacity 0 the layer would count as empty and be exported in another size. */
const UNSEEN: SolidPaint = { type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 0.001 };

/**
 * Found in Figma: for the first 50 to 150 ms a layer is exported without its new picture, and nothing
 * tells when that is over (getSizeAsync and getBytesAsync are done long before). So this keeps what
 * the layer looks like without the picture, and the returned function waits until it looks different.
 */
async function fillAndWatch(node: SceneNode & GeometryMixin, paint: ImagePaint): Promise<() => Promise<void>> {
  node.fills = [UNSEEN];
  const without = await thumbnail(node);
  node.fills = [paint];
  return async () => {
    const start = Date.now();
    while (without && Date.now() - start < DRAW_LIMIT_MS) {
      const now = await thumbnail(node);
      if (!now || now.length !== without.length || now.some((byte, i) => byte !== without[i])) return;
      await new Promise((resolve) => setTimeout(resolve, DRAW_STEP_MS));
    }
  };
}

export async function placeImage(params: CommandParams["place_image"], beginWrite: () => void): Promise<PlacedImage> {
  const image = figma.createImage(figma.base64Decode(params.base64));
  const size = await image.getSizeAsync();
  const paint: ImagePaint = { type: "IMAGE", imageHash: image.hash, scaleMode: params.scaleMode, visible: true, opacity: 1, blendMode: "NORMAL" } as ImagePaint;

  let node: SceneNode & GeometryMixin;
  if (params.nodeId) {
    const target = await requireNode(params.nodeId);
    if (!("fills" in target)) throw new Error(`a ${target.type} has no fills, so it cannot show an image`);
    beginWrite();
    node = target as SceneNode & GeometryMixin;
  } else {
    const parent = await resolveParent(params.parentId);
    // Measure free space before the new rectangle exists, or it would count itself.
    const spot = parent.type === "PAGE" ? freeSpot(parent as PageNode) : undefined;
    beginWrite();
    const rect = figma.createRectangle();
    rect.name = params.name;
    const scale = params.width ? params.width / size.width : 1;
    rect.resize(Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)));
    parent.appendChild(rect);
    if (spot) {
      rect.x = spot.x;
      rect.y = spot.y;
    }
    node = rect;
  }
  let drawn: PlacedImage["drawn"];
  if (params.screenshot) drawn = await fillAndWatch(node, paint);
  else node.fills = [paint];
  return {
    node,
    drawn,
    json: {
      imageHash: image.hash,
      imageWidth: size.width,
      imageHeight: size.height,
      node: { id: node.id, name: node.name, type: node.type, width: round(node.width), height: round(node.height) },
      hint: 'Reuse the image in build_design or update_nodes with fill: { "image": "<imageHash>", "scaleMode": "fill" }.',
    },
  };
}
