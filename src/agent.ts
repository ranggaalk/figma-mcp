// Who is using this server, for the plugin window: the MCP client's name and its folder.

import { homedir } from "node:os";
import { basename, parse, resolve } from "node:path";
import type { AgentInfo } from "./protocol.js";

/** What clients call themselves over MCP, when that is not what people call them. */
const KNOWN: Record<string, string> = {
  "claude-code": "Claude Code",
  "claude-ai": "Claude",
  "codex-mcp-client": "Codex",
  "cursor-vscode": "Cursor",
  "gemini-cli-mcp-client": "Gemini CLI",
};
const MAX_NAME = 40;

export function agentInfo(client: { name?: string; title?: string; version?: string } | undefined, cwd: string): AgentInfo {
  const own = client?.name?.trim() ?? "";
  const name = client?.title?.trim() || KNOWN[own.toLowerCase()] || own || "Agent";
  const folder = resolve(cwd);
  // Desktop apps start their servers in the root or home folder, which says nothing.
  const telling = folder !== parse(folder).root && folder !== homedir();
  return {
    name: name.slice(0, MAX_NAME),
    ...(client?.version ? { version: client.version.slice(0, MAX_NAME) } : {}),
    ...(telling ? { folder: basename(folder).slice(0, MAX_NAME) } : {}),
  };
}
