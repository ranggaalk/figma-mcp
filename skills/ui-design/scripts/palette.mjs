#!/usr/bin/env node
// Colour helper: even ramps in OKLCH, a light and dark set of roles, and contrast checks. No dependencies.
// The make_palette tool of figma-bridge uses the exported functions.
//   node palette.mjs ramp  <hex>                               eleven steps with contrast on white and black
//   node palette.mjs theme <hex> [--accent <hex>] [--format css|figma|table]
//   node palette.mjs check <text> <background> [<text> <background> …]
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contrast, mode, oklch, ramp, ratio, readable, relatives, upper } from "./palette-core.mjs";

const HELP = "Usage: palette.mjs ramp <hex> | theme <hex> [--accent <hex>] [--format css|figma|table] | check <text> <background> …";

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
