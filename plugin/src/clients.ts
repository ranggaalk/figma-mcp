// The agents connected to this plugin. Each has its own MCP server on its own
// port. ui.html puts "port/session" in `client` on every command it passes on,
// or only the port for a server that is too old to tell its session.

/** How long an agent counts as working next to the others after its last edit. */
const BUSY_MS = 60000;

let connected: Array<{ client: string; name: string }> = [];
const lastEdit = new Map<string | undefined, number>();
/** Also of agents that left: what they did can still be news. */
const names = new Map<string, string>();
const portOf = (client: string) => parseInt(client, 10);

/** From ui.html, whenever an agent comes, goes or says its name. */
export function setClients(list: unknown): void {
  if (!Array.isArray(list)) return;
  connected = list
    .filter((item) => item && typeof item.client === "string")
    .map((item) => ({ client: item.client as string, name: typeof item.name === "string" && item.name ? (item.name as string) : "Agent" }));
  for (const { client, name } of connected) names.set(client, name);
}

export const connectedClients = () => connected.map((item) => item.client);

export function clientName(client: string | undefined): string {
  if (!client) return "another agent";
  const name = names.get(client);
  return name ? `${name} (port ${portOf(client)})` : `the agent on port ${portOf(client)}`;
}

/** For people: with its port when another agent has the same name, as in the window. */
export function labelOf(client: string): string {
  const name = names.get(client) ?? "Agent";
  return connected.filter((item) => item.name === name).length > 1 ? `${name} ${portOf(client)}` : name;
}

export function editSent(client: string | undefined): void {
  lastEdit.set(client, Date.now());
}

const isBusy = (client: string | undefined) => Date.now() - (lastEdit.get(client) ?? -Infinity) < BUSY_MS;

export function otherAgents(client: string | undefined) {
  return connected
    .filter((item) => item.client !== client)
    .map((item) => ({ name: item.name, port: portOf(item.client), editedInTheLastMinute: isBusy(item.client) }));
}

/** Whether another agent works here too. The user's view should then stay where it is. */
export function othersBusy(client: string | undefined): boolean {
  return connected.some((other) => other.client !== client && isBusy(other.client));
}
