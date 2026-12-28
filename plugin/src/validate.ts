// Checking the JSON agents send. Every problem is reported with its path,
// e.g. `spec.children[2].fill: must be a color`.

import { closest } from "./util";

export class SpecError extends Error {}

export function fail(path: string, message: string): never {
  throw new SpecError(`${path}: ${message}`);
}

export function isObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SYNONYMS: Record<string, string> = {
  background: "fill",
  backgroundColor: "fill",
  bg: "fill",
  border: "stroke",
  borderColor: "stroke",
  borderWidth: "strokeWeight",
  strokeWidth: "strokeWeight",
  borderRadius: "radius",
  cornerRadius: "radius",
  fontSize: "size",
  fontWeight: "weight",
  fontFamily: "font",
  characters: "text",
  content: "text",
  itemSpacing: "gap",
  spacing: "gap",
  direction: "layout",
  layoutMode: "layout",
  cols: "columns",
  gridTemplateColumns: "columns",
  columnGap: "gap",
  colSpan: "columnSpan",
  justify: "align",
  justifyContent: "align",
  alignItems: "crossAlign",
  fills: "fill",
  textColor: "color",
  textAlign: "align",
  textTransform: "textCase",
  case: "textCase",
  boxShadow: "shadow",
  variants: "variant",
  properties: "props",
  overrides: "texts",
  pin: "constraints",
  constraint: "constraints",
};

export function checkKeys(object: Record<string, unknown>, allowed: string[], path: string, what: string): void {
  for (const key of Object.keys(object)) {
    if (allowed.indexOf(key) !== -1) continue;
    const synonym = SYNONYMS[key];
    const hint = synonym && allowed.indexOf(synonym) !== -1 ? synonym : closest(key, allowed);
    fail(
      `${path}.${key}`,
      `unknown property for ${what}` + (hint ? ` (did you mean "${hint}"?)` : "") + `. Allowed: ${allowed.join(", ")}`,
    );
  }
}

export function number(value: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(path, `must be a number, got ${JSON.stringify(value)}`);
  if (value < min || value > max) fail(path, `must be between ${min} and ${max}, got ${value}`);
  return value;
}

export function wholeNumber(value: unknown, path: string, min: number, max: number): number {
  const n = number(value, path, min, max);
  if (!Number.isInteger(n)) fail(path, `must be a whole number, got ${n}`);
  return n;
}

export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path, `must be true or false, got ${JSON.stringify(value)}`);
  return value;
}

export function string(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, `must be a string, got ${JSON.stringify(value)}`);
  return value;
}

export function oneOf<T extends string>(value: unknown, options: Record<string, T>, path: string): T {
  if (typeof value !== "string" || !Object.prototype.hasOwnProperty.call(options, value)) {
    fail(path, `must be one of ${Object.keys(options).map((o) => JSON.stringify(o)).join(", ")}, got ${JSON.stringify(value)}`);
  }
  return options[value];
}

export function lineHeight(value: unknown, path: string): LineHeight {
  if (value === "auto") return { unit: "AUTO" };
  if (typeof value === "string" && /^\d+(\.\d+)?%$/.test(value)) return { unit: "PERCENT", value: parseFloat(value) };
  if (typeof value === "number" && value > 0) {
    // CSS habit: 1.5 means 150%.
    return value <= 3 ? { unit: "PERCENT", value: Math.round(value * 1000) / 10 } : { unit: "PIXELS", value };
  }
  fail(path, 'must be pixels (24), a multiplier up to 3 (1.5), a percentage ("150%") or "auto"');
}

export function letterSpacing(value: unknown, path: string): LetterSpacing {
  if (typeof value === "number" && Number.isFinite(value)) return { unit: "PIXELS", value };
  if (typeof value === "string" && /^-?\d+(\.\d+)?%$/.test(value)) return { unit: "PERCENT", value: parseFloat(value) };
  fail(path, 'must be pixels (0.5) or a percentage ("-2%")');
}
