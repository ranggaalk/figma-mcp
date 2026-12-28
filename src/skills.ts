// Built-in skills: design know-how shipped with the server as Markdown files
// (skills/<name>/SKILL.md, some with more files in references/), offered to agents as a tool, as MCP resources,
// and inside MCP prompts.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Skill {
  name: string;
  description: string;
  /** SKILL.md without its frontmatter. */
  body: string;
  uri: string;
  /** What SKILL.md refers to, read only when the job needs it. */
  files: SkillFile[];
}

export interface SkillFile {
  /** As SKILL.md writes it: "references/figma.md". */
  path: string;
  text: string;
  uri: string;
}

export const SKILLS_DIR = process.env.FIGMA_BRIDGE_SKILLS_DIR || fileURLToPath(new URL("../skills/", import.meta.url));

function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { meta, body: text.slice(match[0].length).trimStart() };
}

function loadFiles(dir: string, uri: string): SkillFile[] {
  const folder = join(dir, "references");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({ path: `references/${name}`, text: readFileSync(join(folder, name), "utf8"), uri: `${uri}/references/${name}` }));
}

/** Finds a file by the path in SKILL.md, or by its bare name: "figma". */
export function skillFile(skill: Skill, wanted: string): SkillFile | undefined {
  const name = basename(wanted.trim()).replace(/\.md$/i, "").toLowerCase();
  return skill.files.find((file) => basename(file.path, ".md") === name);
}

/** The skill as an agent reads it, with the call that opens its other files. */
export function skillText(skill: Skill): string {
  if (!skill.files.length) return skill.body;
  const names = skill.files.map((file) => file.path).join(", ");
  return `${skill.body.trimEnd()}\n\n---\nRead the files named above with get_skill {"name":"${skill.name}","file":"${skill.files[0].path}"}. There are: ${names}.\n`;
}

export function loadSkills(dir = SKILLS_DIR): Skill[] {
  if (!existsSync(dir)) return [];
  const skills: Skill[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name, "SKILL.md");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    const { meta, body } = parseFrontmatter(readFileSync(file, "utf8"));
    const name = meta.name || entry.name;
    const uri = `skill://figma-bridge/${name}`;
    skills.push({ name, description: meta.description || "", body, uri, files: loadFiles(join(dir, entry.name), uri) });
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}
