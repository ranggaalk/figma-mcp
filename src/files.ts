// Reading text files for the file inputs of build_design (specPath) and execute_code (codePath, dataPath).
// Large specs and data sets stay on disk instead of travelling through the agent's tool arguments.

import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { normalizeImagePath } from "./images.js";

const MAX_BYTES = 20 * 1024 * 1024;

/** Same rules as image paths: ~/…, relative paths, and Windows paths read through /mnt/<drive> under WSL. */
export const normalizeLocalPath = normalizeImagePath;

/**
 * Reads a UTF-8 text file. Only the given extensions are accepted, so a mistyped path cannot pull an unrelated file
 * (a .env, a key) into Figma, and error messages never quote the file's content.
 */
export async function readTextFile(
  input: string,
  option: string,
  extensions: string[],
): Promise<{ text: string; path: string }> {
  const path = normalizeLocalPath(input);
  const extension = extname(path).toLowerCase();
  if (!extensions.includes(extension)) {
    throw new Error(`${option} must point to a ${extensions.join(" or ")} file; got ${path}.`);
  }
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`${option}: no file at ${path}${path !== input ? ` (from "${input}")` : ""}.`);
  }
  if (!info.isFile()) throw new Error(`${option}: ${path} is not a file.`);
  if (info.size > MAX_BYTES) {
    throw new Error(`${option}: ${path} is ${(info.size / 1048576).toFixed(1)} MB; the limit is 20 MB.`);
  }
  return { text: await readFile(path, "utf8"), path };
}

/** Reads a .json file and parses it. Returns the raw text too, for callers that embed it. */
export async function readJsonFile(input: string, option: string): Promise<{ value: unknown; text: string; path: string }> {
  const { text, path } = await readTextFile(input, option, [".json"]);
  try {
    return { value: JSON.parse(text), text, path };
  } catch (err) {
    // Node's message can quote a piece of the file; keep only the position.
    const position = /position (\d+)/.exec(err instanceof Error ? err.message : "");
    throw new Error(`${option}: ${path} is not valid JSON${position ? ` (near character ${position[1]})` : ""}.`);
  }
}

/** "exactly one of" check for an inline option and its file twin. */
export function oneOf(inline: unknown, file: unknown, inlineName: string, fileName: string): void {
  if (inline === undefined && file === undefined) {
    throw new Error(`Give either ${inlineName} or ${fileName}.`);
  }
  if (inline !== undefined && file !== undefined) {
    throw new Error(`Give ${inlineName} or ${fileName}, not both.`);
  }
}
