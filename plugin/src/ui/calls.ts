// A tool call as the window knows it.

import type { Box, Known, LayerChange } from "../activity-types";

export interface Shown {
  /** Names the image in `images`. */
  image: string;
  frame: string;
  name: string;
  width: number;
  height: number;
  boxes: Box[];
}

/** The pictures the window has, as PNG files. */
export const images = new Map<string, Blob>();

export interface Call {
  id: string;
  /** Who made it. The name stays after the agent has left. */
  client: string;
  agent: string;
  tool: string;
  args: Record<string, string | number | boolean>;
  /** The last command it sent. */
  command?: string;
  params: any;
  result?: any;
  commands: number;
  started: number;
  ended?: number;
  error?: string;
  /** When its edit got in line, and when it had its turn. */
  queued?: number;
  turn?: number;
  layers: Record<string, Known>;
  page?: string;
  done?: number;
  before?: Shown;
  after?: Shown;
  beforeBoxes?: Box[];
  changes?: LayerChange[];
  total?: number;
  left?: "nothing" | "undone" | "unsure";
}

/** Waiting for less than this does not show. */
export const PATIENCE_MS = 250;
export const isWaiting = (call: Call, now: number) => call.ended === undefined && call.queued !== undefined && call.turn === undefined && now - call.queued >= PATIENCE_MS;
