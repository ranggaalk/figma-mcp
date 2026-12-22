// Reading and writing files on this computer for the tools that need them.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, resolve } from "node:path";

const MAX_DATA_BYTES = 10 * 1024 * 1024;

/** Written into every generated text file; its presence means the file may be replaced. */
export const GENERATED_MARK = "Generated from Figma by figma-mcp-bridge";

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
export async function writeOutput(path: string, data: string | Buffer, options: { overwrite: boolean; generated?: boolean }): Promise<WriteStatus> {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const before = await existing(path);
  if (before) {
    if (before.equals(bytes)) return "unchanged";
    const ours = options.generated === true && before.includes(GENERATED_MARK);
    if (!options.overwrite && !ours) throw new Error(`${path} already exists and is different. Pass overwrite: true to replace it, or choose another name.`);
  } else {
    await mkdir(dirname(path), { recursive: true });
  }
  await writeFile(path, bytes);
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
