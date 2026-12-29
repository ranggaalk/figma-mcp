// Builds the plugin: code.js for Figma's sandbox, and ui.html, which has to be
// one file with its script, styles and icons inside.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL("../plugin/" + path, import.meta.url));

// ES2016 turns every `await` into a `then` call, which src/run.ts counts on.
await build({ entryPoints: [at("src/code.ts")], bundle: true, target: "es2016", outfile: at("code.js"), logLevel: "warning" });

/** The Lucide icons the window names, so that a missing one stops the build. */
function icons() {
  const set = createRequire(import.meta.url)("@iconify-json/lucide/icons.json");
  const names = new Set(JSON.parse(readFileSync(at("src/ui/icons.json"), "utf8")));
  return Object.fromEntries([...names].map((name) => {
    let key = name;
    while (!set.icons[key]) {
      key = set.aliases?.[key]?.parent;
      if (!key) throw new Error(`Lucide has no icon "${name}" (plugin/src/ui/icons.json)`);
    }
    return [name, set.icons[key].body];
  }));
}

const { outputFiles } = await build({
  entryPoints: [at("src/ui/main.ts")], bundle: true, target: "es2022", write: false, logLevel: "warning",
  define: { ICONS: JSON.stringify(icons()) },
});
const page = readFileSync(at("src/ui/index.html"), "utf8");
const [before, after] = page.split("<!-- script -->");
if (after === undefined) throw new Error("plugin/src/ui/index.html has no <!-- script --> mark");
// A closing tag inside a string would end the script element.
const script = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
writeFileSync(at("ui.html"), `${before}<script>\n${script}</script>${after}`);
