// export_tokens: the file's variables and styles as CSS, a Tailwind theme, or JSON.

import { GENERATED_MARK, kebab } from "./files.js";

type Value = string | number | boolean | { alias?: { name: string; collection?: string } };

interface TokenVariable {
  name: string;
  type: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
  description?: string;
  scopes: string[];
  webSyntax?: string;
  values: Record<string, Value>;
}

interface Length {
  unit: "PIXELS" | "PERCENT" | "AUTO";
  value?: number;
}

interface Effect {
  type: string;
  visible?: boolean;
  radius?: number;
  spread?: number;
  offset?: { x: number; y: number };
  color?: string;
}

export interface TokenData {
  fileName: string;
  collections: Array<{ name: string; defaultMode: string; modes: string[]; variables: TokenVariable[] }>;
  paintStyles: Array<{ name: string; description?: string; color?: string; alias?: { name: string; collection?: string } }>;
  textStyles: Array<{ name: string; description?: string; family: string; fontStyle: string; weight?: number; italic: boolean; size: number; lineHeight: Length; letterSpacing: Length; textCase?: string }>;
  effectStyles: Array<{ name: string; description?: string; effects: Effect[] }>;
}

export type TokenFormat = "css" | "tailwind" | "json";

export interface FormatOptions {
  format: TokenFormat;
  collections?: string[];
  styles: boolean;
  /** Selector for the modes other than the default one; "{mode}" becomes the mode's name. */
  modeSelector: string;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const px = (value: number) => (value === 0 ? "0" : `${round(value)}px`);

/** Numbers without a unit: weights, opacities, ratios. Everything else in a design file is pixels. */
function isUnitless(variable: TokenVariable): boolean {
  const only = (...scopes: string[]) => variable.scopes.length > 0 && variable.scopes.every((scope) => scopes.includes(scope));
  return only("FONT_WEIGHT", "OPACITY") || /(^|\/|-)(weight|opacity|alpha|ratio|z-?index|columns?)(\/|-|$)/i.test(variable.name);
}

const letterSpacing = (value: Length) => (!value.value ? undefined : value.unit === "PERCENT" ? `${round(value.value / 100)}em` : px(value.value));
const lineHeight = (value: Length) => (value.unit === "AUTO" || value.value === undefined ? "normal" : value.unit === "PERCENT" ? String(round(value.value / 100)) : px(value.value));

/** Figma's text case as CSS text-transform (and as the Tailwind class of the same name). */
const TEXT_TRANSFORM: Record<string, string> = { UPPER: "uppercase", LOWER: "lowercase", TITLE: "capitalize" };

function shadow(effects: Effect[]): string | undefined {
  const parts = effects
    .filter((effect) => effect.visible !== false && (effect.type === "DROP_SHADOW" || effect.type === "INNER_SHADOW"))
    .map((e) => `${e.type === "INNER_SHADOW" ? "inset " : ""}${px(e.offset?.x ?? 0)} ${px(e.offset?.y ?? 0)} ${px(e.radius ?? 0)} ${px(e.spread ?? 0)} ${e.color ?? "#000000"}`);
  return parts.length ? parts.join(", ") : undefined;
}

/** Gives each token its CSS name, adding the collection when two collections use the same one. */
class Names {
  private readonly byToken = new Map<string, string>();

  constructor(data: TokenData, tailwind: boolean) {
    const owners = new Map<string, number>();
    const assigned = new Map<string, string>();
    const plain = (variable: TokenVariable) => customName(variable) ?? (tailwind ? tailwindName(variable) : kebab(variable.name));
    for (const collection of data.collections) for (const variable of collection.variables) owners.set(plain(variable), (owners.get(plain(variable)) ?? 0) + 1);
    for (const collection of data.collections) {
      for (const variable of collection.variables) {
        const name = plain(variable);
        const shared = (owners.get(name) ?? 0) > 1 && !customName(variable);
        const cssName = shared ? `${name}-${kebab(collection.name)}` : name;
        const source = `${collection.name}/${variable.name}`;
        const previous = assigned.get(cssName);
        if (previous !== undefined) {
          throw new Error(`"${previous}" and "${source}" both export as --${cssName}. Rename one or give it a unique web code name in Figma.`);
        }
        assigned.set(cssName, source);
        this.byToken.set(`${collection.name}\n${variable.name}`, cssName);
      }
    }
  }

  get(collection: string | undefined, name: string): string {
    return this.byToken.get(`${collection}\n${name}`) ?? kebab(name);
  }
}

/** The name set in Figma for web code, e.g. "var(--bg-surface)". */
function customName(variable: TokenVariable): string | undefined {
  return /^(?:var\(\s*)?--([\w-]+)/.exec(variable.webSyntax?.trim() ?? "")?.[1];
}

/** Tailwind v4 makes utilities from the first part of a name: --color-* → bg-*, --radius-* → rounded-*. */
function tailwindName(variable: TokenVariable): string {
  const name = kebab(variable.name);
  const strip = (...words: string[]) => name.replace(new RegExp(`^(?:${words.join("|")})-`), "");
  if (variable.type === "COLOR") return `color-${strip("colors?", "colours?")}`;
  if (variable.type !== "FLOAT") return variable.scopes.includes("FONT_FAMILY") || /(^|-)font(-|$)/.test(name) ? `font-${strip("font", "font-family")}` : name;
  if (variable.scopes.includes("CORNER_RADIUS") || /radius|rounded/.test(name)) return `radius-${strip("radius", "radii", "rounded", "corner-radius", "border-radius")}`;
  if (/^(font-)?weight-|font-weight/.test(name)) return `font-weight-${strip("font-weight", "weight")}`;
  if (/^(font-size|text-size|text)-/.test(name)) return `text-${strip("font-size", "text-size", "text")}`;
  if (variable.scopes.includes("GAP") || /^(space|spacing|gap)-/.test(name)) return `spacing-${strip("space", "spacing", "gap")}`;
  return name;
}

function cssValue(value: Value, variable: TokenVariable, names: Names): string | undefined {
  if (value !== null && typeof value === "object") return value.alias ? `var(--${names.get(value.alias.collection, value.alias.name)})` : undefined;
  if (typeof value === "number") return isUnitless(variable) ? String(round(value)) : px(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  if (variable.type === "COLOR") return value;
  return /^[\w-]+$/.test(value) ? value : JSON.stringify(value);
}

const block = (selector: string, lines: string[]) => (lines.length ? `${selector} {\n${lines.map((line) => `  ${line}`).join("\n")}\n}\n` : "");

function toCss(data: TokenData, options: FormatOptions): string {
  const tailwind = options.format === "tailwind";
  const names = new Names(data, tailwind);
  const base: string[] = [];
  const modes = new Map<string, string[]>();
  for (const collection of data.collections) {
    if (base.length) base.push("");
    base.push(`/* ${collection.name}${collection.modes.length > 1 ? ` (${collection.defaultMode})` : ""} */`);
    for (const variable of collection.variables) {
      const name = names.get(collection.name, variable.name);
      const line = (mode: string) => {
        const value = variable.values[mode] === undefined ? undefined : cssValue(variable.values[mode], variable, names);
        return value === undefined ? undefined : `--${name}: ${value};`;
      };
      const first = line(collection.defaultMode);
      if (first) base.push(first);
      for (const mode of collection.modes) {
        if (mode === collection.defaultMode) continue;
        const other = line(mode);
        if (other && other !== first) modes.set(mode, [...(modes.get(mode) ?? []), other]);
      }
    }
  }

  const classes: string[] = [];
  if (options.styles) {
    const extra: string[] = [];
    for (const style of data.paintStyles) {
      const value = style.alias ? `var(--${names.get(style.alias.collection, style.alias.name)})` : style.color;
      const name = kebab(style.name);
      if (value) extra.push(`--${tailwind ? `color-${name.replace(/^colors?-/, "")}` : name}: ${value};`);
    }
    for (const style of data.effectStyles) {
      const value = shadow(style.effects);
      if (value) extra.push(`--shadow-${kebab(style.name).replace(/^shadows?-/, "")}: ${value};`);
    }
    for (const style of data.textStyles) {
      const name = kebab(style.name);
      const spacing = letterSpacing(style.letterSpacing);
      const transform = TEXT_TRANSFORM[style.textCase ?? ""];
      if (tailwind) {
        extra.push(`--text-${name}: ${px(style.size)};`, `--text-${name}--line-height: ${lineHeight(style.lineHeight)};`);
        if (style.weight) extra.push(`--text-${name}--font-weight: ${style.weight};`);
        if (spacing) extra.push(`--text-${name}--letter-spacing: ${spacing};`);
        // Font size variables cannot carry it in Tailwind.
        if (transform) extra.push(`/* text-${name} also needs the class "${transform}" */`);
        continue;
      }
      classes.push(
        block(`.${name}`, [
          `font-family: ${JSON.stringify(style.family)}, sans-serif;`,
          `font-size: ${px(style.size)};`,
          ...(style.weight ? [`font-weight: ${style.weight};`] : []),
          ...(style.italic ? ["font-style: italic;"] : []),
          `line-height: ${lineHeight(style.lineHeight)};`,
          ...(spacing ? [`letter-spacing: ${spacing};`] : []),
          ...(transform ? [`text-transform: ${transform};`] : []),
        ]),
      );
    }
    if (extra.length) base.push(...(base.length ? [""] : []), "/* Styles */", ...extra);
  }

  const fileName = data.fileName.replace(/\*\//g, "").replace(/[\r\n]/g, " ");
  const parts = [`/* ${GENERATED_MARK} (${fileName}). Change the tokens in Figma and export again. */\n`];
  if (tailwind) parts.push('/* Tailwind CSS v4: import this file after @import "tailwindcss"; */\n');
  parts.push(block(tailwind ? "@theme" : ":root", base));
  for (const [mode, lines] of modes) parts.push(block(options.modeSelector.replaceAll("{mode}", kebab(mode)), lines));
  parts.push(...classes);
  return parts.filter(Boolean).join("\n");
}

/** Design Tokens Community Group format, with the other modes under $extensions. */
function toJson(data: TokenData, options: FormatOptions): string {
  const out: Record<string, any> = { $description: `${GENERATED_MARK} (${data.fileName})` };
  const put = (path: string[], token: Record<string, unknown>) => {
    let group = out;
    for (const part of path) group = group[part] ??= {};
    Object.assign(group, token);
  };
  const reference = (alias: { name: string; collection?: string }) => `{${[alias.collection, ...alias.name.split("/")].filter(Boolean).join(".")}}`;
  const typeOf = (variable: TokenVariable) =>
    variable.type === "COLOR" ? "color" : variable.type === "FLOAT" ? (isUnitless(variable) ? "number" : "dimension") : variable.type === "BOOLEAN" ? "boolean" : "string";
  const valueOf = (value: Value, variable: TokenVariable): unknown => {
    if (value !== null && typeof value === "object") return value.alias ? reference(value.alias) : null;
    return typeof value === "number" && !isUnitless(variable) ? { value: round(value), unit: "px" } : value;
  };

  for (const collection of data.collections) {
    for (const variable of collection.variables) {
      const first = variable.values[collection.defaultMode];
      if (first === undefined) continue;
      const token: Record<string, unknown> = { $type: typeOf(variable), $value: valueOf(first, variable) };
      if (variable.description) token.$description = variable.description;
      if (collection.modes.length > 1) {
        token.$extensions = { mode: Object.fromEntries(collection.modes.filter((m) => variable.values[m] !== undefined).map((m) => [m, valueOf(variable.values[m], variable)])) };
      }
      put([collection.name, ...variable.name.split("/")], token);
    }
  }
  if (options.styles) {
    const describe = (style: { description?: string }) => (style.description ? { $description: style.description } : {});
    for (const style of data.paintStyles) {
      if (style.color) put(["Color styles", ...style.name.split("/")], { $type: "color", $value: style.alias ? reference(style.alias) : style.color, ...describe(style) });
    }
    for (const style of data.textStyles) {
      const $value = {
        fontFamily: style.family,
        fontWeight: style.weight ?? style.fontStyle,
        fontSize: { value: style.size, unit: "px" },
        lineHeight: style.lineHeight.unit === "PIXELS" ? { value: round(style.lineHeight.value ?? 0), unit: "px" } : lineHeight(style.lineHeight),
        letterSpacing: letterSpacing(style.letterSpacing) ?? "0",
        ...(style.italic ? { fontStyle: "italic" } : {}),
        ...(TEXT_TRANSFORM[style.textCase ?? ""] ? { textTransform: TEXT_TRANSFORM[style.textCase ?? ""] } : {}),
      };
      put(["Text styles", ...style.name.split("/")], { $type: "typography", $value, ...describe(style) });
    }
    for (const style of data.effectStyles) {
      const $value = style.effects
        .filter((e) => e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW")
        .map((e) => ({
          color: e.color,
          offsetX: { value: e.offset?.x ?? 0, unit: "px" },
          offsetY: { value: e.offset?.y ?? 0, unit: "px" },
          blur: { value: e.radius ?? 0, unit: "px" },
          spread: { value: e.spread ?? 0, unit: "px" },
          ...(e.type === "INNER_SHADOW" ? { inset: true } : {}),
        }));
      if ($value.length) put(["Effect styles", ...style.name.split("/")], { $type: "shadow", $value, ...describe(style) });
    }
  }
  return JSON.stringify(out, null, 2) + "\n";
}

export function formatTokens(data: TokenData, options: FormatOptions): { text: string; count: number } {
  let { collections } = data;
  if (options.collections?.length) {
    const wanted = options.collections.map((name) => name.toLowerCase());
    collections = collections.filter((collection) => wanted.includes(collection.name.toLowerCase()));
    const missing = options.collections.filter((name) => !data.collections.some((c) => c.name.toLowerCase() === name.toLowerCase()));
    if (missing.length) throw new Error(`No collection named ${missing.map((m) => JSON.stringify(m)).join(", ")}. This file has: ${data.collections.map((c) => c.name).join(", ") || "none"}.`);
  }
  const chosen = { ...data, collections };
  const count =
    collections.reduce((sum, collection) => sum + collection.variables.length, 0) +
    (options.styles ? data.paintStyles.length + data.textStyles.length + data.effectStyles.length : 0);
  if (count === 0) throw new Error("This file has no variables or styles to export. Create them with define_tokens first.");
  return { text: options.format === "json" ? toJson(chosen, options) : toCss(chosen, options), count };
}
