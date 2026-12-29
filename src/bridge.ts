import { AsyncLocalStorage } from "node:async_hooks";
import { randomInt, randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import {
  isSafeRead, PLUGIN_TIMEOUT_MARGIN_MS, PLUGIN_VERSION, PROTOCOL_VERSION, UPDATE_BOTH,
  type AgentInfo, type AgentMessage, type CalledMessage, type CallMessage, type CancelMessage, type CommandMessage, type CommandName, type CommandParams, type PluginHello, type ReadCommand, type StartMessage,
} from "./protocol.js";

const helloSchema = z.object({
  fileName: z.string(),
  pageName: z.string(),
  editorType: z.string(),
  pluginVersion: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  protocolVersion: z.number().int().optional(),
  activity: z.boolean().optional(),
});

const MAX_ARG_CHARS = 120;
const MAX_ERROR_CHARS = 1000;

/** What the plugin window needs to put a tool call into words. */
function briefly(args: unknown): CallMessage["args"] {
  const out: CallMessage["args"] = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (typeof value === "string") out[key] = value.slice(0, MAX_ARG_CHARS);
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    else if (Array.isArray(value)) out[key] = value.length;
  }
  return out;
}

interface PluginConnection {
  /** Opaque connection number, safe to round-trip through JSON. */
  id: number;
  socket: WebSocket;
  hello: PluginHello | undefined;
  alive: boolean;
  /** End of the list of edits sent here. A waiting call keeps its place in it, and with that every later edit. */
  lastEdit: SentEdit;
  /** Settles when no earlier tool call can send its first command here any more. */
  line: Promise<void>;
}

/** The place of a tool call among the others, in the order they arrived. */
interface Turn {
  before: Promise<void>;
  end: () => void;
}

interface SentEdit {
  id?: string;
  next?: SentEdit;
}

interface Interruption {
  id: string;
  connectionId: number;
  command: string;
  reason: "client cancelled" | "server timeout" | "disconnected";
  observedAt: string;
}

interface PendingRequest {
  socket: WebSocket;
  command: string;
  resolve: (value: unknown) => void;
  reject: (error: Error, reason?: Interruption["reason"]) => void;
  timer: NodeJS.Timeout;
  edit: boolean;
  startBy?: number;
}

const LISTEN_RETRY_MS = 3000;
const HEARTBEAT_MS = 30000;

const RERUN_PLUGIN =
  'Ask the user to close the plugin window in Figma and run Plugins → Development → "Figma MCP Bridge" again ' +
  "(and to copy the rebuilt plugin files again if they import the plugin from a Windows folder).";

// stdout carries the MCP stdio protocol, so all logging goes to stderr.
const log = (...args: unknown[]) => console.error("[figma-bridge]", ...args);

/**
 * Figma plugin iframes run with an opaque origin, which browsers send as the
 * literal string "null". Ordinary web pages send their real origin and are
 * refused, so a site open in the user's browser cannot pose as the plugin.
 */
function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin || origin === "null") return true;
  try {
    const { hostname } = new URL(origin);
    return hostname === "figma.com" || hostname.endsWith(".figma.com");
  } catch {
    return false;
  }
}

/**
 * WebSocket server the Figma plugin connects to. Commands go out as
 * `{type: "command", id, command, params, budgetMs, protocolVersion}` and come back as
 * `{id, ok: true, result}` or `{id, ok: false, error}`.
 */
export class FigmaBridge {
  private wss: WebSocketServer | undefined;
  private listenError: string | undefined;
  /** Ordered oldest → newest; commands go to the newest connection, unless a file was chosen. */
  private readonly connections: PluginConnection[] = [];
  // Preserve numeric IDs, but don't recycle the same sequence on every restart.
  private lastId = randomInt(2 ** 46, 2 ** 47);
  /** Names are only for display. Different documents can have the same name. */
  private selected: { id: number; fileName: string; sessionId?: string } | undefined;
  private readonly target = new AsyncLocalStorage<{
    id?: number;
    running: string[];
    since?: SentEdit;
    turn?: Turn;
    call?: string;
  }>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly interruptions: Interruption[] = [];
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private stopListening: (() => void) | undefined;
  private stopped = false;
  private agent: AgentInfo | undefined;
  private readonly session = randomUUID();
  private listeningPort: number;

  /** With a last port, the server takes the first free port from `firstPort` up to that one. */
  constructor(
    private readonly firstPort: number,
    readonly host: string,
    private readonly lastPort = firstPort,
  ) {
    this.listeningPort = firstPort;
  }

  /** The port this server has, or the first one it will try. */
  get port(): number {
    return this.listeningPort;
  }

  /** Names the agent in the plugin window. Known once the MCP client has introduced itself. */
  identify(agent: AgentInfo): void {
    this.agent = agent;
    for (const connection of this.connections) if (connection.hello) this.introduce(connection.socket);
  }

  private introduce(socket: WebSocket): void {
    if (!this.agent || socket.readyState !== WebSocket.OPEN) return;
    const message: AgentMessage = { type: "agent", session: this.session, agent: this.agent };
    socket.send(JSON.stringify(message));
  }

  start(): void {
    this.listen();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_MS).unref();
  }

  /** Lets go of the port and the plugin, so another server can take over. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.heartbeatTimer);
    this.stopListening?.();
    for (const { socket } of this.connections) socket.close(1001, "The MCP server stopped");
  }

  private listen(port = this.firstPort): void {
    if (this.stopped) return;
    const wss = new WebSocketServer({
      port,
      host: this.host,
      maxPayload: 256 * 1024 * 1024,
      verifyClient: ({ origin }: { origin: string }) => {
        const allowed = isAllowedOrigin(origin);
        if (!allowed) log(`rejected connection from origin ${origin}`);
        return allowed;
      },
    });
    this.stopListening = () => wss.close();

    wss.on("listening", () => {
      this.wss = wss;
      this.listeningPort = port;
      this.listenError = undefined;
      log(`waiting for the Figma plugin on ws://${this.host}:${this.port}`);
    });

    wss.on("error", (err: NodeJS.ErrnoException) => {
      if (this.wss === wss) this.wss = undefined;
      wss.close();
      // Another agent session has this port. The plugin looks at the next ones too.
      if (err.code === "EADDRINUSE" && port < this.lastPort) return this.listen(port + 1);
      this.listenError =
        err.code !== "EADDRINUSE" ? `WebSocket server error: ${err.message}`
          : this.lastPort > this.firstPort
            ? `Ports ${this.firstPort} to ${this.lastPort} are all in use, most likely by other running copies of this MCP server (other agent sessions). Close one of them.`
            : `Port ${port} is already in use, most likely by another running copy of this MCP server (another agent session). Close the other session, or set FIGMA_BRIDGE_PORT.`;
      log(this.listenError);
      // Keep retrying so this instance takes over once a port frees up.
      setTimeout(() => this.listen(), LISTEN_RETRY_MS).unref();
    });

    wss.on("connection", (socket) => this.onConnection(socket));
  }

  private onConnection(socket: WebSocket): void {
    const connection: PluginConnection = { id: ++this.lastId, socket, hello: undefined, alive: true, lastEdit: {}, line: Promise.resolve() };
    this.connections.push(connection);
    log("plugin connected");

    socket.on("pong", () => {
      connection.alive = true;
    });

    socket.on("message", (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "hello") {
        const parsed = helloSchema.safeParse(msg.info);
        if (!parsed.success) return;
        const hello = parsed.data;
        if (connection.hello && connection.hello.sessionId !== hello.sessionId) return;
        if (!connection.hello) this.introduce(socket);
        connection.hello = hello;
        if (this.selected && this.active === connection) this.selected.fileName = hello.fileName;
        if (hello.pluginVersion !== PLUGIN_VERSION) {
          log(`plugin version ${hello.pluginVersion} does not match server version ${PLUGIN_VERSION}`);
        }
        return;
      }
      if (typeof msg.id !== "string") return;
      const request = this.pending.get(msg.id);
      if (!request || request.socket !== socket) return;
      if (msg.type === "ready" && request.startBy !== undefined) {
        // Includes delivery to a stalled UI/plugin and queue time. Never renew a permit.
        const budgetMs = Math.max(0, Math.floor(request.startBy - performance.now()));
        request.startBy = undefined;
        const permit: StartMessage = { type: "start", id: msg.id, budgetMs };
        socket.send(JSON.stringify(permit));
        return;
      }
      if (typeof msg.ok !== "boolean") return;
      this.pending.delete(msg.id);
      clearTimeout(request.timer);
      if (msg.ok) request.resolve(msg.result);
      else request.reject(new Error(this.explainError(String(msg.error ?? "Unknown error in the Figma plugin"), request)));
    });

    socket.on("error", (err) => log("socket error:", err.message));

    socket.on("close", () => {
      const index = this.connections.indexOf(connection);
      if (index !== -1) this.connections.splice(index, 1);
      log("plugin disconnected");
      for (const [id, request] of this.pending) {
        if (request.socket !== socket) continue;
        this.pending.delete(id);
        clearTimeout(request.timer);
        request.reject(
          new Error(
            "The Figma plugin disconnected before the command finished. The command may or may not have been applied.",
          ),
          "disconnected",
        );
      }
    });
  }

  /** An old plugin does not know newer commands; say so instead of "Unknown command". */
  private explainError(error: string, request: PendingRequest): string {
    if (error.startsWith("Unknown command")) {
      const version = this.connections.find((c) => c.socket === request.socket)?.hello?.pluginVersion ?? "unknown";
      return `The Figma plugin is outdated (version ${version}, this server needs ${PLUGIN_VERSION}) and does not support "${request.command}". ${RERUN_PLUGIN}`;
    }
    return error;
  }

  private heartbeat(): void {
    for (const connection of this.connections) {
      if (!connection.alive) {
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
  }

  /** The connection commands go to; undefined when there is none, or when the chosen file is gone. */
  private get active(): PluginConnection | undefined {
    const { selected } = this;
    if (!selected) return this.connections.findLast((c) => c.hello !== undefined);
    const original = this.connections.find((c) => c.id === selected.id);
    if (original || !selected.sessionId) return original;
    const matches = this.connections.filter((c) => c.hello?.sessionId === selected.sessionId);
    return matches.length === 1 ? matches[0] : undefined;
  }

  get connected(): boolean {
    return this.active !== undefined;
  }

  /**
   * Sends commands to one file from now on, by file name or connection number.
   * Without a file, back to the default: the one that connected last.
   */
  select(file: string | undefined): void {
    if (file === undefined) {
      this.selected = undefined;
      return;
    }
    const wanted = file.trim().toLowerCase();
    if (!wanted) throw new Error("Pass a non-empty file name or connection number, or omit file to reset the selection.");
    const named = this.connections.filter((c): c is PluginConnection & { hello: PluginHello } => !!c.hello);
    const byName = (match: (name: string) => boolean) => named.filter((c) => match(c.hello.fileName.toLowerCase()));
    let found = named.filter((c) => String(c.id) === wanted);
    if (!found.length && /^\d+$/.test(wanted)) {
      throw new Error(`Connection ${wanted} is no longer active. Check get_status and select the current connection number.`);
    }
    if (!found.length) found = byName((name) => name === wanted);
    if (!found.length) found = byName((name) => name.includes(wanted));
    const list = (connections: PluginConnection[]) => connections.map((c) => `"${c.hello?.fileName}" (${c.id})`).join(", ");
    if (!found.length) {
      throw new Error(
        `No open file matches "${file}". ${named.length ? `Connected: ${list(named)}.` : "No file is connected."} ` +
          'To add one, open it in Figma and run Plugins → Development → "Figma MCP Bridge" there.',
      );
    }
    if (found.length > 1) throw new Error(`"${file}" matches several open files: ${list(found)}. Pass the number.`);
    const { fileName, sessionId } = found[0].hello;
    this.selected = { id: found[0].id, fileName, sessionId };
  }

  /** Warning text when the active plugin was built from a different version than this server. */
  versionWarning(): string | undefined {
    const hello = this.active?.hello;
    if (!hello) return undefined;
    if (hello.pluginVersion === PLUGIN_VERSION) {
      if (hello.protocolVersion === PROTOCOL_VERSION) return undefined;
      return `Warning: ${UPDATE_BOTH}`;
    }
    return (
      `Warning: the Figma plugin is version ${hello.pluginVersion} but this MCP server is ${PLUGIN_VERSION}. ` +
      (hello.protocolVersion === PROTOCOL_VERSION ? `Newer tools and helpers may fail until the plugin is reloaded. ${RERUN_PLUGIN}` : UPDATE_BOTH)
    );
  }

  status() {
    const { active } = this;
    return {
      listening: this.wss !== undefined,
      url: `ws://${this.host}:${this.port}`,
      serverVersion: PLUGIN_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      listenError: this.listenError,
      selectedFile: this.selected?.fileName,
      recentInterruptions: this.interruptions.slice(),
      connections: this.connections.filter((connection) => connection.hello).map((connection) => ({
        id: connection.id,
        fileName: connection.hello?.fileName,
        pageName: connection.hello?.pageName,
        editorType: connection.hello?.editorType,
        pluginVersion: connection.hello?.pluginVersion,
        protocolVersion: connection.hello?.protocolVersion,
        active: connection === active,
      })),
    };
  }

  notConnectedMessage(): string {
    if (this.listenError) return this.listenError;
    if (this.selected) {
      return (
        `"${this.selected.fileName}", chosen with select_file, is no longer connected. After restarting the plugin, ` +
        "check get_status and call select_file with the new connection number, or omit file to reset the selection."
      );
    }
    return (
      "The Figma plugin is not connected. Ask the user to open the design file in the Figma desktop app " +
      'and run Plugins → Development → "Figma MCP Bridge". The plugin window must stay open while you work.' +
      // The one thing that looks right to the user and still cannot work.
      (this.port === this.firstPort ? "" : ` Other agent sessions use the ports from ${this.firstPort}, so this server listens on ${this.port}. ` +
        "If the plugin window is open but does not list this port, it runs an older version that knows only one port: it must be closed and run again.")
    );
  }

  /** A tool can await file I/O or make several requests. Never retarget it midway. */
  withTarget<T>(run: () => Promise<T>): Promise<T> {
    return this.target.getStore() ? run() : this.captureTarget()(run);
  }

  /** Bind the file and view at the start of an incoming MCP message. */
  captureTarget() {
    const active = this.active;
    // Edits in flight now, and the place in the list from which to find those
    // sent during file I/O or compilation, even if they have finished by then.
    const running = Array.from(this.pending).filter(([, p]) => p.edit && p.socket === active?.socket).map(([id]) => id);
    const target = { id: active?.id, running, since: active?.lastEdit };
    return <T>(run: () => T) => this.target.run(target, run);
  }

  /**
   * Runs `receive`, which starts a tool call, with the next place in line. The
   * call gives it up when it sends its first command. The function returned
   * does the same, for a call that ends without sending any. Pass it the error
   * if there was one: the plugin window shows how each call went.
   */
  takeTurn(receive: () => void, tool?: { name: string; arguments?: unknown }): (error?: string) => void {
    const target = this.target.getStore();
    if (!target) return this.captureTarget()(() => this.takeTurn(receive, tool));
    let end: (error?: string) => void = () => {};
    const connection = this.connections.find((c) => c.id === target.id);
    if (connection) {
      const { line, socket } = connection;
      let endTurn = () => {};
      const ended = new Promise<void>((resolve) => { endTurn = resolve; });
      connection.line = line.then(() => ended);
      target.turn = { before: line, end: endTurn };
      end = endTurn;
      if (tool && connection.hello?.activity) {
        const id = randomUUID();
        target.call = id;
        const tell = (message: CallMessage | CalledMessage) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
        };
        tell({ type: "call", id, tool: tool.name, args: briefly(tool.arguments) });
        end = (error) => {
          endTurn();
          tell({ type: "called", id, ...(error === undefined ? {} : { error: error.slice(0, MAX_ERROR_CHARS) }) });
        };
      }
    }
    receive();
    return end;
  }

  /**
   * Send a command to the active plugin and wait for its reply. Some calls read
   * files or compile first. Edits still go out in the order their calls came in,
   * because a later one may count on what an earlier one did.
   */
  async request<K extends CommandName>(
    command: K, params: CommandParams[K], timeoutMs: number,
    ...[signal]: K extends ReadCommand ? [AbortSignal?] : [AbortSignal]
  ): Promise<unknown> {
    const turn = this.target.getStore()?.turn;
    if (!turn) return this.send(command, params, timeoutMs, signal);
    try {
      const left = isSafeRead(command, params) ? timeoutMs : await this.waitForTurn(turn, command, timeoutMs, signal);
      return this.send(command, params, left, signal);
    } finally {
      turn.end();
    }
  }

  /** Resolves with the time that is left once every earlier call has sent its edit. */
  private async waitForTurn({ before }: Turn, command: string, timeoutMs: number, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) return timeoutMs;
    const start = performance.now();
    let timer: NodeJS.Timeout | undefined;
    let onAbort = () => {};
    try {
      await Promise.race([before, new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("MCP request cancelled before dispatch."));
        signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => reject(new Error(
          `Timed out after ${timeoutMs} ms, while an earlier call was still reading its files or compiling. "${command}" was not sent. No changes were made.`,
        )), timeoutMs);
      })]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    return Math.max(1, Math.round(timeoutMs - (performance.now() - start)));
  }

  private send<K extends CommandName>(
    command: K, params: CommandParams[K], timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error("MCP request cancelled before dispatch."));
    const connection = this.active;
    if (!connection) return Promise.reject(new Error(this.notConnectedMessage()));
    const target = this.target.getStore();
    if (target && target.id !== connection.id) {
      return Promise.reject(new Error("The active Figma connection changed during this call. Check get_status and select_file before retrying."));
    }
    if (connection.hello?.protocolVersion !== PROTOCOL_VERSION && !isSafeRead(command, params)) {
      const reason = command === "fill_from_data" && "replaceSiblings" in params && params.replaceSiblings
        ? "This plugin does not confirm component protection for replaceSiblings. " : "";
      return Promise.reject(new Error(reason + UPDATE_BOTH));
    }

    const edit = !isSafeRead(command, params);
    const id = randomUUID();
    // Only the plugin knows whether these changed the page or selection. It
    // compares scripts with them, and edits that do not name their target.
    let overlaps: string[] | undefined;
    if (edit && target) {
      overlaps = target.running.slice();
      for (let sent = target.since?.next; sent; sent = sent.next) overlaps.push(sent.id!);
    }
    if (edit) connection.lastEdit = connection.lastEdit.next = { id };
    // The server timer still covers transport. Do not send this machine's wall clock to Figma.
    const budgetMs = timeoutMs > PLUGIN_TIMEOUT_MARGIN_MS ? timeoutMs - PLUGIN_TIMEOUT_MARGIN_MS : timeoutMs;
    const message: CommandMessage = { type: "command", id, command, params, budgetMs, overlaps, protocolVersion: PROTOCOL_VERSION, call: target?.call };
    const cancel = (reason: string, cause: Interruption["reason"]) => {
      const request = this.pending.get(id);
      if (!request) return;
      this.pending.delete(id);
      clearTimeout(request.timer);
      if (connection.socket.readyState === WebSocket.OPEN) {
        const notice: CancelMessage = { type: "cancel", id };
        connection.socket.send(JSON.stringify(notice), (err) => { if (err) log("cancel failed:", err.message); });
      }
      request.reject(new Error(reason), cause);
    };
    const onAbort = () => cancel("MCP request cancelled.", "client cancelled");
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        cancel(
          `Timed out after ${timeoutMs} ms waiting for Figma to finish "${command}". ` +
            "It may still complete inside Figma, so check the document before retrying.",
          "server timeout",
        );
      }, timeoutMs);
      const startBy = edit ? performance.now() + budgetMs : undefined;
      const fail: PendingRequest["reject"] = (error, reason) => {
        // An MCP client that aborted locally may never receive this error.
        // Keep just enough metadata to match the plugin's cancellation by id.
        if (edit && reason) {
          this.interruptions.unshift({ id, command, connectionId: connection.id, reason, observedAt: new Date().toISOString() });
          if (this.interruptions.length > 10) this.interruptions.pop();
        }
        reject(edit ? new Error(`${error.message}\nCommand ID: ${id}`) : error);
      };
      this.pending.set(id, { socket: connection.socket, command, resolve, reject: fail, timer, edit, startBy });
      signal?.addEventListener("abort", onAbort, { once: true });
      connection.socket.send(JSON.stringify(message), (err) => {
        if (!err) return;
        this.pending.delete(id);
        clearTimeout(timer);
        fail(new Error(`Could not send the command to the Figma plugin: ${err.message}`));
      });
    }).finally(() => signal?.removeEventListener("abort", onAbort));
  }
}
