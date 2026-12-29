// What the main thread tells the plugin window about a command: facts only, no
// words. The window (src/ui) turns them into sentences.
// Keep this file free of Figma and DOM APIs: both sides use it.

/** `token` and `style` are names. */
export type Value = string | number | boolean | null | { color: string; token?: string } | { number: number; token: string } | { style: string };

export interface Known {
  name: string;
  type: string;
  /** The screen the layer is on, when that is another layer. */
  screen?: string;
}

export interface LayerChange {
  id: string;
  name: string;
  type: string;
  kind: "changed" | "created" | "deleted";
  /** Without `from`, the earlier value is not known. */
  props: Array<{ prop: string; from?: Value; to?: Value }>;
}

/** In pixels of the design, from the top left corner of the picture. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

export interface Picture {
  frame: string;
  name: string;
  width: number;
  height: number;
  bytes: Uint8Array;
  boxes: Box[];
}

export interface ActivityMessage {
  type: "activity";
  /** The command. */
  id: string;
  /** The layers it names, by id, and the page. */
  about?: { layers: Record<string, Known>; page: string };
  /** An edit had its turn and starts now. */
  running?: true;
  /** Layers built so far. */
  done?: number;
  before?: Picture;
  /** While it runs, or as it is now. */
  after?: Picture;
  /** Where the layers that changed were before, on the picture sent as `before`. */
  beforeBoxes?: Box[];
  changes?: LayerChange[];
  /** How many layers changed. `changes` can hold fewer. */
  total?: number;
  /** After a failure: what became of the changes made until then. */
  left?: "nothing" | "undone" | "unsure";
}

/** The part of the plugin window that shows the design. */
export const VIEW = { width: 320, height: 192, side: 20, top: 8 };

export function union(boxes: Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x, y, width: right - x, height: bottom - y, radius: 0 };
}

/** Phone screens fit the view. On wider ones, a change would be too small to see: those come closer. */
export function zoomFor(width: number, boxes: Box[]): number {
  const room = VIEW.width - 2 * VIEW.side;
  const fit = Math.min(1, room / width);
  const area = union(boxes);
  if (fit >= 0.5 || !area) return fit;
  return Math.max(fit, Math.min(0.72, room / Math.max(1, area.width), (VIEW.height - 40) / Math.max(1, area.height)));
}
