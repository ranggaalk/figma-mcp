// Reading and writing files on this computer for the tools that need them.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, resolve } from "node:path";

const MAX_DATA_BYTES = 10 * 1024 * 1024;
/** For specPath, codePath and dataPath: the same limit as images. */
const MAX_INPUT_BYTES = 20 * 1024 * 1024;

/** Used in the CSS header and the top-level JSON description of token exports. */
export const GENERATED_MARK = "Generated from Figma by figma-mcp-bridge";

function isTokenExport(bytes: Buffer): boolean {
  const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0];
  if (firstLine.startsWith(`/* ${GENERATED_MARK} (`) && firstLine.endsWith("). Change the tokens in Figma and export again. */")) return true;
  if (!text.trimStart().startsWith("{")) return false;
  try {
    const description = JSON.parse(text).$description;
    return typeof description === "string" && description.startsWith(`${GENERATED_MARK} (`) && description.endsWith(")");
  } catch {
    return false;
  }
}

/** Accepts ~/…, relative paths, and Windows paths such as C:\Users\me\logo.png (read through /mnt/c under WSL). */
export function normalizePath(input: string): string {
  let path = input.trim();
  const windows = /^([a-zA-Z]):[\\/](.*)$/.exec(path);
  if (windows && process.platform !== "win32") {
    path = `/mnt/${windows[1].toLowerCase()}/${windows[2].replace(/\\/g, "/")}`;
  }
  if (path === "~" || path.startsWith("~/")) path = homedir() + path.slice(1);
  return resolve(path);
}

/** Where to write: relative paths start at the folder the agent works in. */
export function outputPath(input: string): string {
  if (!input.trim()) throw new Error("The path is empty.");
  // Desktop apps start their servers in "/", where nobody wants files.
  if (process.cwd() === "/" && !isAbsolute(input.trim()) && !/^(~|[a-zA-Z]:[\\/])/.test(input.trim())) {
    throw new Error(`"${input}" is relative, and this server was not started in a project folder. Give an absolute path.`);
  }
  return normalizePath(input);
}

async function existing(path: string): Promise<Buffer | undefined> {
  try {
    if ((await stat(path)).isDirectory()) throw new Error(`${path} is a folder; give a file name.`);
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

export type WriteStatus = "created" | "replaced" | "unchanged";

/**
 * Writes a file, creating its folder. A file that is already there and differs is
 * only replaced when asked for, or when this server generated it itself.
 */
export async function writeOutput(path: string, data: string | Buffer, options: { overwrite: boolean; generated?: boolean; signal?: AbortSignal }): Promise<WriteStatus> {
  options.signal?.throwIfAborted();
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const before = await existing(path);
  if (before) {
    if (before.equals(bytes)) return "unchanged";
    const ours = options.generated === true && isTokenExport(before);
    if (!options.overwrite && !ours) throw new Error(`${path} already exists and is different. Pass overwrite: true to replace it, or choose another name.`);
  } else {
    options.signal?.throwIfAborted();
    await mkdir(dirname(path), { recursive: true });
  }
  // Don't interrupt a write already in progress: it could leave a partial file.
  options.signal?.throwIfAborted();
  // A second writer may have created the file since existing() checked it.
  await writeFile(path, bytes, { flag: before || options.overwrite ? "w" : "wx" });
  return before ? "replaced" : "created";
}

export async function readTextFile(input: string): Promise<{ path: string; text: string }> {
  const path = normalizePath(input);
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`No file at ${path}.`);
  }
  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  if (info.size > MAX_DATA_BYTES) throw new Error(`${path} is ${(info.size / 1048576).toFixed(1)} MB; the limit is 10 MB.`);
  // Excel puts a byte order mark in front of UTF-8 files.
  return { path, text: (await readFile(path, "utf8")).replace(/^\uFEFF/, "") };
}

/**
 * Reads a file given instead of a tool argument (build_design's specPath, execute_code's codePath and dataPath), so
 * large specs and data sets stay on disk. Only the given extensions are accepted, so a mistyped path cannot pull an
 * unrelated file (a .env, a key) into Figma, and error messages never quote the file's content.
 */
export async function readInputFile(input: string, option: string, extensions: string[]): Promise<{ path: string; text: string }> {
  const path = normalizePath(input);
  if (!extensions.includes(extname(path).toLowerCase())) {
    throw new Error(`${option} must point to a ${extensions.join(" or ")} file; got ${path}.`);
  }
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`${option}: no file at ${path}${path !== input ? ` (from "${input}")` : ""}.`);
  }
  if (!info.isFile()) throw new Error(`${option}: ${path} is not a file.`);
  if (info.size > MAX_INPUT_BYTES) throw new Error(`${option}: ${path} is ${(info.size / 1048576).toFixed(1)} MB; the limit is 20 MB.`);
  return { path, text: (await readFile(path, "utf8")).replace(/^\uFEFF/, "") };
}

/** Reads and parses a .json file given instead of a tool argument. Returns the raw text too, for callers that embed it. */
export async function readJsonFile(input: string, option: string): Promise<{ value: unknown; text: string; path: string }> {
  const { text, path } = await readInputFile(input, option, [".json"]);
  try {
    return { value: JSON.parse(text), text, path };
  } catch (err) {
    // The parser's message can quote a piece of the file; keep only the position.
    const position = /position (\d+)/.exec(err instanceof Error ? err.message : "");
    throw new Error(`${option}: ${path} is not valid JSON${position ? ` (near character ${position[1]})` : ""}.`);
  }
}

/** "exactly one of" check for an inline option and its file twin. */
export function oneOf(inline: unknown, file: unknown, inlineName: string, fileName: string): void {
  if (inline === undefined && file === undefined) throw new Error(`Give either ${inlineName} or ${fileName}.`);
  if (inline !== undefined && file !== undefined) throw new Error(`Give ${inlineName} or ${fileName}, not both.`);
}

/** CSV as in RFC 4180: quoted fields may hold separators, quotes ("") and line breaks. */
export function parseCsv(text: string, separator?: string): string[][] {
  const firstLine = text.slice(0, text.search(/[\r\n]|$/));
  // Excel writes ";" in regions where "," is the decimal mark, Indonesia included.
  const sep = separator ?? [",", ";", "\t"].reduce((best, c) => (firstLine.split(c).length > firstLine.split(best).length ? c : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (quoted) throw new Error("The CSV has a quoted field that is never closed.");
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

export function toCsv(rows: string[][]): string {
  const cell = (value: string) => (/[",;\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Rows of a CSV with a header line, as objects. */
export function csvRecords(text: string, separator?: string): Array<Record<string, string>> {
  const [header, ...rows] = parseCsv(text, separator);
  if (!header) return [];
  const names = header.map((name) => name.trim());
  return rows.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i] ?? ""]).filter(([name]) => name)));
}

/** Records from a .json, .csv or .tsv file. JSON may be a list, or an object holding one (`{ "items": [ … ] }`). */
export async function readRecords(input: string): Promise<Array<Record<string, unknown>>> {
  const { path, text } = await readTextFile(input);
  const type = extname(path).toLowerCase();
  if (type === ".csv" || type === ".tsv") return csvRecords(text, type === ".tsv" ? "\t" : undefined);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(data) && data && typeof data === "object") {
    const lists = Object.entries(data).filter(([, value]) => Array.isArray(value));
    if (lists.length !== 1) throw new Error(`${path} must hold a list of records${lists.length ? `; it has several lists: ${lists.map(([key]) => key).join(", ")}` : ""}.`);
    data = lists[0][1];
  }
  if (!Array.isArray(data) || data.some((item) => !item || typeof item !== "object" || Array.isArray(item))) throw new Error(`${path} must hold a list of objects.`);
  return data as Array<Record<string, unknown>>;
}

/** "Icon / Search (24)" → "icon-search-24" */
export function kebab(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
  );
}
