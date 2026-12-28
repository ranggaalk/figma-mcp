#!/usr/bin/env node
// Colour helper: even ramps in OKLCH, a light and dark set of roles, and contrast checks. No dependencies.
// The make_palette tool of figma-bridge uses the exported functions.
//   node palette.mjs ramp  <hex>                               eleven steps with contrast on white and black
//   node palette.mjs theme <hex> [--accent <hex>] [--format css|figma|table]
//   node palette.mjs check <text> <background> [<text> <background> …]
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HELP = "Usage: palette.mjs ramp <hex> | theme <hex> [--accent <hex>] [--format css|figma|table] | check <text> <background> …";

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));

function parse(hex) {
  const h = String(hex ?? "").replace(/^#/, "");
  const full = /^[0-9a-f]{3}$/i.test(h) ? [...h].map((c) => c + c).join("") : h;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Not a hex colour: ${hex}. Use #RRGGBB or #RGB.`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}
const toHex = (rgb) => "#" + rgb.map((c) => Math.round(clamp(c) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function oklch(hex) {
  const [r, g, b] = parse(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: Math.atan2(B, A) };
}
function linearOf({ l, c, h }) {
  const [a, b] = [c * Math.cos(h), c * Math.sin(h)];
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
}
/** Takes chroma away until the screen can show the colour, so that lightness and hue stay. */
function hexOf(color) {
  let { l, c, h } = color;
  const fits = (chroma) => linearOf({ l, c: chroma, h }).every((x) => x >= -0.0005 && x <= 1.0005);
  if (!fits(c)) {
    let [lo, hi] = [0, c];
    for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    c = lo;
  }
  return toHex(linearOf({ l, c, h }).map((x) => toGamma(clamp(x))));
}

const luminance = (hex) => { const [r, g, b] = parse(hex).map(toLinear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const ratio = (a, b) => (Math.floor(contrast(a, b) * 100) / 100).toFixed(2);

/** The nearest lightness of the same hue that reaches `min` on every background. */
function readable(color, backgrounds, min) {
  const passes = (hex) => backgrounds.every((bg) => contrast(hex, bg) >= min);
  for (let step = 0; step <= 100; step++) {
    for (const sign of [-1, 1]) {
      const l = color.l + sign * step * 0.01;
      if (l < 0 || l > 1) continue;
      const hex = hexOf({ ...color, l });
      if (passes(hex)) return hex;
    }
  }
  return undefined;
}

const STEPS = { 50: 0.975, 100: 0.945, 200: 0.89, 300: 0.82, 400: 0.72, 500: 0.62, 600: 0.53, 700: 0.45, 800: 0.37, 900: 0.29, 950: 0.21 };
/** Very light and very dark steps carry less colour; the strongest stays as strong as the given one. */
function ramp(hex) {
  const { c, h } = oklch(hex);
  return Object.entries(STEPS).map(([name, l]) => [name, hexOf({ l, c: c * clamp(1 - Math.abs(l - 0.58) ** 1.5 * 2.4, 0.12, 1), h })]);
}

const hue = (degrees) => (degrees * Math.PI) / 180;
/** The usual colour of each state first, then others that still say the same beside a brand of that hue. */
const STATES = {
  danger: [{ l: 0.55, c: 0.18, h: hue(27) }, { l: 0.47, c: 0.17, h: hue(17) }, { l: 0.42, c: 0.16, h: hue(10) }, { l: 0.62, c: 0.2, h: hue(27) }],
  warning: [{ l: 0.55, c: 0.13, h: hue(75) }, { l: 0.6, c: 0.13, h: hue(95) }, { l: 0.48, c: 0.12, h: hue(60) }, { l: 0.64, c: 0.14, h: hue(105) }],
  success: [{ l: 0.55, c: 0.13, h: hue(150) }, { l: 0.48, c: 0.11, h: hue(165) }, { l: 0.6, c: 0.15, h: hue(138) }, { l: 0.42, c: 0.1, h: hue(145) }],
};
/** Closer than this in OKLab, two buttons side by side pass for the same one. */
const APART = 0.1;
function distance(first, second) {
  const [a, b] = [oklch(first), oklch(second)];
  return Math.hypot(a.l - b.l, a.c * Math.cos(a.h) - b.c * Math.cos(b.h), a.c * Math.sin(a.h) - b.c * Math.sin(b.h));
}

/** States of the same family as the brand: the colour alone does not tell them apart. */
function relatives(brand) {
  const turn = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  return Object.keys(STATES).filter((name) => brand.some((color) => color.c > 0.05 && turn(color.h, STATES[name][0].h) < hue(32)));
}

function mode(main, accent, dark) {
  const base = oklch(main);
  const neutral = (l, c) => hexOf({ l, c: Math.min(c, base.c), h: base.h });
  const out = dark
    ? { "bg/page": neutral(0.17, 0.012), "bg/surface": neutral(0.21, 0.013), "bg/raised": neutral(0.255, 0.014), "text/default": neutral(0.94, 0.006), "text/muted": neutral(0.75, 0.012), "line/default": neutral(0.32, 0.014) }
    : { "bg/page": neutral(0.98, 0.005), "bg/surface": "#FFFFFF", "bg/raised": "#FFFFFF", "text/default": neutral(0.22, 0.02), "text/muted": neutral(0.47, 0.02), "line/default": neutral(0.9, 0.009) };
  const grounds = [out["bg/page"], out["bg/surface"], out["bg/raised"]];
  out["line/control"] = readable({ l: dark ? 0.5 : 0.66, c: 0.016, h: base.h }, grounds, 3);
  const solidOf = (color) => {
    // A given colour is the brand: it stays as it is, on dark too as long as it can be seen there.
    if (color.hex && (!dark || grounds.every((bg) => contrast(color.hex, bg) >= 3))) return color.hex;
    return readable({ ...color, l: dark ? Math.max(color.l, 0.7) : color.l, c: dark ? color.c * 0.85 : color.c }, grounds, 3);
  };
  const family = (name, color, solid = solidOf(color)) => {
    const choices = ["#FFFFFF", neutral(0.17, 0.02), "#000000"];
    const on = choices.find((hex) => contrast(hex, solid) >= 4.5) || choices.sort((a, b) => contrast(b, solid) - contrast(a, solid))[0];
    const soft = hexOf({ ...color, l: dark ? 0.28 : 0.95, c: Math.min(color.c, dark ? 0.06 : 0.035) });
    out[`${name}/solid`] = solid;
    out[`${name}/on-solid`] = on;
    out[`${name}/soft`] = soft;
    out[`${name}/text`] = readable({ ...color, l: dark ? Math.max(color.l, 0.75) : Math.min(color.l, 0.55) }, [...grounds, soft], 4.5);
  };
  family("main", { ...base, hex: main });
  if (accent) family("accent", { ...oklch(accent), hex: accent });
  const brand = [out["main/solid"], out["accent/solid"]].filter(Boolean);
  for (const [name, options] of Object.entries(STATES)) {
    const tries = (dark ? [0.64, 0.74, 0.58] : [undefined]).flatMap((l) => options.map((option) => {
      const color = { ...option, l: l ?? option.l };
      const solid = readable({ ...color, c: dark ? color.c * 0.85 : color.c }, grounds, 3);
      return { color, solid, apart: Math.min(...brand.map((hex) => distance(hex, solid))) };
    }));
    const { color, solid } = tries.find(({ apart }) => apart >= APART) ?? tries.sort((a, b) => b.apart - a.apart)[0];
    family(name, color, solid);
  }
  return out;
}

/** Every pair the roles promise, with the ratio they need. */
function pairs(roles) {
  const grounds = ["bg/page", "bg/surface", "bg/raised"];
  const list = [];
  for (const bg of grounds) list.push(["text/default", bg, 4.5], ["text/muted", bg, 4.5], ["line/control", bg, 3]);
  for (const name of Object.keys(roles).filter((key) => key.endsWith("/solid")).map((key) => key.split("/")[0])) {
    list.push([`${name}/on-solid`, `${name}/solid`, 4.5], [`${name}/text`, `${name}/soft`, 4.5], [`${name}/text`, "bg/page", 4.5]);
  }
  return list;
}

const upper = (hex) => toHex(parse(hex));

/** Eleven steps of one hue, each with its contrast on white and black. */
export function makeRamp(hex) {
  return ramp(upper(hex)).map(([step, value]) => ({ step, hex: value, onWhite: Number(ratio(value, "#FFFFFF")), onBlack: Number(ratio(value, "#000000")) }));
}

/** Roles for light and dark. `weak` lists the pairs that miss their contrast, `notes` what to watch. */
export function makeTheme(main, accent) {
  const [first, second] = [upper(main), accent && upper(accent)];
  const brand = [first, second].filter(Boolean).map(oklch);
  const [light, dark] = [mode(first, second, false), mode(first, second, true)];
  const sets = [["Light", light], ["Dark", dark]];
  const weak = sets.flatMap(([label, roles]) =>
    pairs(roles).filter(([a, b, min]) => contrast(roles[a], roles[b]) < min).map(([a, b, min]) => `${label}: ${a} on ${b} is ${ratio(roles[a], roles[b])}, needs ${min}`));
  const notes = (second ? ["main", "accent"] : ["main"]).filter((name) => contrast(light[`${name}/solid`], light["bg/page"]) < 3).map((name) =>
    `${light[`${name}/solid`]} has only ${ratio(light[`${name}/solid`], light["bg/page"])} on the light page: fine as an area with ${name}/on-solid text on it, but use ${name}/text for icons, lines and words.`);
  const family = relatives(brand);
  if (family.length) notes.push(`The brand has the same family of colour as ${family.join(" and ")}: there the state also needs an icon and a word, never the colour alone.`);
  return { light, dark, checked: pairs(light).length * 2, weak, notes };
}

export function themeCss({ light, dark }) {
  const lines = (roles, indent) => Object.entries(roles).map(([name, hex]) => `${indent}--${name.replace("/", "-")}: ${hex};`).join("\n");
  return `:root {\n  color-scheme: light dark;\n${lines(light, "  ")}\n}\n@media (prefers-color-scheme: dark) {\n  :root {\n${lines(dark, "    ")}\n  }\n}`;
}

/** The input of define_tokens. */
export function themeTokens({ light, dark }) {
  return { collections: [{ name: "Color", modes: ["Light", "Dark"], variables: Object.fromEntries(Object.keys(light).map((name) => [name, { Light: light[name], Dark: dark[name] }])) }] };
}

export function checkPair(text, background) {
  const [front, back] = [upper(text), upper(background)];
  const value = contrast(front, back);
  const result = { text: front, background: back, ratio: Number(ratio(front, back)), enoughFor: value >= 4.5 ? "all text" : value >= 3 ? "text from 24 px, icons and borders of controls" : "nothing that has to be read" };
  return value >= 4.5 ? result : { ...result, nearestThatPasses: readable(oklch(front), [back], 4.5) };
}

function cli([command, ...rest]) {
  const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest.splice(i, 2)[1]; };
  const [accent, format = "table"] = [flag("accent"), flag("format")];
  if (command === "ramp" && rest.length === 1) {
    for (const { step, hex, onWhite, onBlack } of makeRamp(rest[0])) console.log(`${step.padStart(4)}  ${hex}  on white ${onWhite.toFixed(2).padStart(5)}  on black ${onBlack.toFixed(2).padStart(5)}`);
  } else if (command === "theme" && rest.length === 1 && ["css", "figma", "table"].includes(format)) {
    const theme = makeTheme(rest[0], accent);
    if (format === "css") console.log(themeCss(theme));
    else if (format === "figma") console.log(JSON.stringify(themeTokens(theme), null, 2));
    else for (const name of Object.keys(theme.light)) console.log(`${name.padEnd(17)} ${theme.light[name]}  ${theme.dark[name]}`);
    // On stderr, so that the output can go straight into a file.
    console.error([theme.weak.length ? `Too little contrast:\n${theme.weak.join("\n")}` : `All ${theme.checked} text and control pairs have enough contrast.`, ...theme.notes].join("\n"));
  } else if (command === "check" && rest.length >= 2 && rest.length % 2 === 0) {
    for (let i = 0; i < rest.length; i += 2) {
      const pair = checkPair(rest[i], rest[i + 1]);
      console.log(`${pair.text} on ${pair.background}: ${pair.ratio.toFixed(2)}, enough for ${pair.enoughFor}${pair.nearestThatPasses ? `; nearest that passes for all text: ${pair.nearestThatPasses}` : ""}`);
    }
  } else throw new Error(HELP);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    cli(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
