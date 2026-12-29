import { Transform, type Readable } from "node:stream";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { FigmaBridge } from "./bridge.js";

/** Longest line the server reads, newline included. The SDK closes its transport without a reply beyond this. */
export const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;
const MAX_ID_BYTES = 1024;

export type RequestId = string | number;

/**
 * Finds the id of a request that is too long to parse, wherever the client put
 * it. It follows strings and brackets through the whole line, so an "id" inside
 * the arguments is never taken for it.
 */
export class IdFinder {
  id: RequestId | undefined;
  private depth = 0;
  private quoted = false;
  private escaped = false;
  /** The present member of the outer object, unless it is too long to be the id. */
  private member: number[] = [];

  read(chunk: Buffer): void {
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      const outer = this.depth === 1 && !this.quoted;
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (byte === 0x5c) this.escaped = true;
        else if (byte === 0x22) this.quoted = false;
      } else if (byte === 0x22) this.quoted = true;
      else if (byte === 0x7b || byte === 0x5b) this.depth++; // { [
      else if (byte === 0x7d || byte === 0x5d) this.depth--; // } ]
      if (outer && (byte === 0x2c || this.depth === 0)) this.endMember(); // ,
      else if (this.depth > 0 && this.member.length < MAX_ID_BYTES) this.member.push(byte);
    }
  }

  private endMember(): void {
    const cut = this.member.length === MAX_ID_BYTES;
    const match = cut ? null : /^[\s{]*"id"\s*:\s*(-?\d+|"(?:[^"\\]|\\.)*")\s*$/.exec(Buffer.from(this.member).toString());
    this.member = [];
    if (!match) return;
    try {
      this.id = JSON.parse(match[1]);
    } catch {
      // Not JSON, so there is no request to answer.
    }
  }
}

/**
 * A large JSON line can still be arriving when an earlier edit completes, so
 * hold each line and hand it to the SDK under the target from its first chunk.
 * An oversized line is dropped here, which keeps the connection and every
 * other call alive. The SDK still does the parsing and dispatch.
 */
export function targetedInput(bridge: FigmaBridge, onOversized?: (id: RequestId | undefined, bytes: number) => void): Transform {
  let target: ReturnType<FigmaBridge["captureTarget"]> | undefined;
  let parts: Buffer[] = [];
  let size = 0;
  let oversized: IdFinder | undefined;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      while (chunk.length) {
        target ??= bridge.captureTarget();
        const end = chunk.indexOf(10) + 1;
        const part = end ? chunk.subarray(0, end) : chunk;
        chunk = chunk.subarray(part.length);
        size += part.length;
        parts.push(part);
        if (size > MAX_MESSAGE_BYTES) {
          oversized ??= new IdFinder();
          for (const read of parts) oversized.read(read);
          parts = [];
        }
        if (!end) break;
        const [run, line, bytes, dropped] = [target, parts, size, oversized];
        target = undefined;
        oversized = undefined;
        parts = [];
        size = 0;
        if (dropped) onOversized?.(dropped.id, bytes);
        else run(() => this.push(line.length === 1 ? line[0] : Buffer.concat(line)));
      }
      done();
    },
  });
}

export function forwardInput(source: Readable, input: Transform, transport: StdioServerTransport): void {
  const onError = (error: Error) => transport.onerror?.(error);
  // A source that breaks off closes without an end, which pipe() does not pass on.
  const onSourceClose = () => input.end();
  source.on("error", onError);
  source.once("close", onSourceClose);
  const onClose = transport.onclose;
  transport.onclose = () => {
    source.unpipe(input);
    source.off("error", onError);
    source.off("close", onSourceClose);
    onClose?.();
  };
  source.pipe(input);
}

/** The text of a reply that says the call failed. */
function errorIn(reply: object): string | undefined {
  const { error, result } = reply as { error?: { message: string }; result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  if (error) return error.message;
  return result?.isError ? (result.content?.[0]?.text ?? "").replace(/^Error: /, "") : undefined;
}

/**
 * Gives every tool call its place in line as it arrives (FigmaBridge.takeTurn),
 * and takes it back when the call is answered or cancelled. Connect the server
 * to the transport first. Returns a function that waits until every request
 * received so far has been answered.
 */
export function followRequests(bridge: FigmaBridge, transport: StdioServerTransport): () => Promise<void> {
  const open = new Map<RequestId, (error?: string) => void>();
  let onIdle: (() => void) | undefined;
  const finish = (id: RequestId | undefined, error?: string) => {
    if (id === undefined) return;
    open.get(id)?.(error);
    if (open.delete(id) && !open.size) onIdle?.();
  };
  const { onmessage } = transport;
  const send = transport.send.bind(transport);
  transport.onmessage = (message) => {
    const receive = () => onmessage?.(message);
    if (!("method" in message)) return receive();
    if (!("id" in message)) {
      // The SDK never answers a cancelled request. It cannot send an edit any more either.
      if (message.method === "notifications/cancelled") finish((message.params as { requestId?: RequestId } | undefined)?.requestId, "Cancelled by the agent.");
      return receive();
    }
    const { id } = message;
    finish(id);
    open.set(id, () => {});
    if (message.method === "tools/call") open.set(id, bridge.takeTurn(receive, message.params as { name: string; arguments?: unknown }));
    else receive();
  };
  transport.send = (message) => {
    // Written once this returns. It can stay pending for as long as nobody reads it.
    const sent = send(message);
    if (!("method" in message)) finish(message.id, errorIn(message));
    return sent;
  };
  return () => new Promise((resolve) => {
    if (open.size) onIdle = resolve;
    else resolve();
  });
}
