// Serialize edits. Undo is best effort and cannot establish ownership.

import type { CommandMessage } from "../../src/protocol";
import { beforeEdit, editRuns, storyOf } from "./activity";
import { agentEditEnded, agentEditStarted, othersReported } from "./changes";
import { clientName } from "./clients";
import { Run } from "./run";
import { pageSwitches } from "./show";
import { errorMessage, safe } from "./util";
import { editStarted, selectionTurn, watchView } from "./view";

const ROLLBACK_MARKER_KEY = "mcpBridgeRollback";
const DEFAULT_TIMEOUT_MS = 30000;

interface EditOptions {
  skipUndo?: boolean;
  preview?: { cleanup?: () => void };
  componentIds?: string[];
  viewOnly?: boolean;
  usesSelection?: boolean;
  usesPage?: boolean;
  /** A script that cannot change the document. Its failure must not undo anything. */
  readsOnly?: boolean;
}

// Figma can include the previous committed step in triggerUndo(). Commit
// our own marker first and never step back a second time. Its disappearance
// tells us nothing about ownership or completeness of the affected changes.
function attemptUndo(): boolean {
  const marker = `${Date.now()}-${Math.random()}`;
  figma.root.setPluginData(ROLLBACK_MARKER_KEY, marker);
  figma.commitUndo();
  if (figma.root.getPluginData(ROLLBACK_MARKER_KEY) !== marker) return false;
  figma.triggerUndo();
  return figma.root.getPluginData(ROLLBACK_MARKER_KEY) !== marker;
}

let queue: Promise<unknown> = Promise.resolve();
// show_in_figma does not queue behind edits. Still, it must not move the page
// or selection under a script that may use them, or the other way round.
const showing = new Set<Promise<void>>();
const usingView = new Set<Promise<void>>();
/** The same scripts from receipt on. show_in_figma lets those sent before it go first. */
const viewScripts = new Set<Promise<void>>();

type Outcome = "not started" | "cancelling" | "unconfirmed" | "committed" | "preview complete";
interface Status {
  id: string;
  command: string;
  client?: string;
  cancelledAt?: string;
  undo?: "not attempted" | "marker removed" | "unverified";
  setters?: "pending" | "settled";
  settersSettledAt?: string;
  outcome: Outcome;
  hint: string;
}
const active = new Map<string, Status>();
const recent = new Map<string, Status>();
const cancelled: Status[] = [];
const stops = new Map<string, () => void>();
const permits = new Map<string, (budgetMs: number) => void>();
/** Edits that got as far as changing the document. */
const wrote = new WeakSet<Status>();
/** The edit at the head of the queue. */
let working: Status | undefined;
let writeLock: { id: string; command: string; hint: string } | undefined;

/** Only the agent's own: it cannot do anything with the ids of another. The lock concerns all of them. */
export function cancellationStatus(client: string | undefined) {
  const own = cancelled.filter((state) => state.client === client);
  return { lastCancellation: own[0], recentCancellations: own, writeLock };
}

/** After a failure, for the plugin window: what became of the changes made until then. */
export function whatIsLeft(id: string): "nothing" | "undone" | "unsure" {
  const state = active.get(id);
  if (!state || !wrote.has(state)) return "nothing";
  return state.undo === "marker removed" ? "undone" : "unsure";
}

export function commandFinished(id: string): void {
  const state = active.get(id);
  if (!state) return;
  active.delete(id);
  // The reply and a cancel can cross in transit. Keep a bounded tail of
  // completed edits, independent of the active screenshot/rendering phase.
  recent.set(id, state);
  if (recent.size > 32) recent.delete(recent.keys().next().value!);
}

function recordCancellation(state: Status): void {
  // Keep the same object so rollback can update this exact entry in place.
  if (state.cancelledAt) return;
  state.cancelledAt = new Date(Date.now()).toISOString();
  cancelled.unshift(state);
  if (cancelled.length > 10) cancelled.pop();
}

export function cancelMutation(id: string): void {
  const state = active.get(id) || recent.get(id);
  if (state) recordCancellation(state);
  stops.get(id)?.();
}

export function permitStart(id: string, budgetMs: number): void {
  permits.get(id)?.(Number.isSafeInteger(budgetMs) && budgetMs > 0 ? budgetMs : 0);
  permits.delete(id);
}

async function waitForWrites(run: Run, state: Status): Promise<void> {
  if (!run.pendingWrites) return;
  state.setters = "pending";
  writeLock = {
    id: state.id, command: state.command,
    hint: "Edits are blocked until all pending Figma setters resolve or reject. Reads remain available. " +
      "Check get_status again and inspect the document before retrying. There is no safe forced unlock. " +
      "Restarting the plugin clears this session's lock and history. It cannot guarantee that old writes have stopped.",
  };
  let timer!: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([
      run.drainWrites().then(() => {
        writeLock = undefined;
        state.setters = "settled";
        state.settersSettledAt = new Date(Date.now()).toISOString();
        if (state.undo) state.hint += " The tracked setters settled after the command ended. Their effects are unknown. Inspect the affected layers.";
      }),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Serialize document edits. View changes can still run alongside an edit. */
export function runMutation<T>(
  message: CommandMessage,
  work: (beginWrite: () => void) => Promise<T>,
  timeoutMs: number | undefined,
  options: EditOptions = {},
): Promise<T> {
  const { id, command } = message;
  // A waiting build follows bridge selections too, but only uses the
  // revision to decide whether to show its result (see build_design).
  const view = command === "execute_code" || command === "build_design" ? watchView(command) : undefined;
  const state: Status = { id, command, client: message.client, outcome: "not started", hint: "The command did not start." };
  active.set(id, state);
  const local = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const limit = Math.min(local, message.budgetMs ?? 0);
  let deadline = Date.now() + limit;
  const previous = options.viewOnly ? Promise.all(viewScripts) : queue;
  let started = false;
  const expired = () => {
    recordCancellation(state);
    return new Error(
      started ? `Did not finish within ${limit} ms (including queue time).`
        : "The command expired in the queue and did not start. No changes were made." +
          (working && working.client !== state.client ? ` ${clientName(working.client)} was still running ${working.command}. Edits of several agents take turns.` : "") +
          (pageSwitches.size ? " Figma is still switching the page for an earlier show_in_figma. It does not finish while its window is hidden." : ""),
    );
  };
  let cancellation: Error | undefined;
  let finished!: () => void;
  const running = new Promise<void>((resolve) => { finished = resolve; });
  const turns = options.viewOnly ? showing : options.usesPage ? usingView : undefined;
  if (options.usesPage) viewScripts.add(running);
  let timer!: ReturnType<typeof setTimeout>;
  let armTimer!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    armTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(expired()), Math.max(0, deadline - Date.now()));
    };
    armTimer();
    stops.set(id, () => {
      cancellation = new Error(started ? "Command cancelled." : "Cancelled in the queue. The command did not start.");
      reject(cancellation);
    });
  });
  const checkDeadline = () => {
    if (cancellation) throw cancellation;
    if (Date.now() >= deadline) throw expired();
  };
  const run = (async () => {
    try {
      await Promise.race([previous, stopped]);
      checkDeadline();
      if (writeLock && !options.viewOnly) {
        throw new Error(`A previous Figma setter has not settled (${writeLock.command}, ${writeLock.id}). This edit did not start. ${writeLock.hint}`);
      }

      const reported = options.viewOnly ? undefined : othersReported(message.client);
      if (reported) {
        await Promise.race([reported, stopped]);
        checkDeadline();
      }
      const ready = options.viewOnly ? undefined : beforeEdit(id, options.readsOnly);
      if (ready) {
        await Promise.race([ready, stopped]);
        checkDeadline();
      }

      // The plugin thread may only have received the command AFTER the
      // server timed out. Require a live round trip at the head of the queue.
      // Start counting the returned budget before asking, so a delayed
      // permit cannot extend it. No clocks are compared across machines.
      const asked = Date.now();
      const permit = new Promise<number>((resolve) => {
        permits.set(id, resolve);
        figma.ui.postMessage({ type: "to-server", payload: { type: "ready", id } });
      });
      const remaining = await Promise.race([permit, stopped]);
      if (remaining <= 0) throw expired();
      deadline = Math.min(deadline, asked + remaining);
      checkDeadline();
      armTimer();
      // Let a cancel already queued behind the permit run before any setter.
      await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 0)), stopped]);
      const others = () => [
        ...Array.from(options.viewOnly ? usingView : command === "execute_code" ? showing : []),
        ...Array.from(options.viewOnly || options.usesPage ? pageSwitches : []),
      ].map((other) => other.catch(() => undefined));
      for (let left = others(); left.length; left = others()) await Promise.race([Promise.all(left), stopped]);
      checkDeadline();
      // Before the check, which may put an earlier selection back.
      editStarted(id);
      if (command === "execute_code") view?.check(message.overlaps ?? [], options.usesSelection === true);
      view?.release();

      started = true;
      turns?.add(running);
      state.hint = "Check the document before retrying. Native Figma calls may still finish.";
      if (options.viewOnly) {
        state.outcome = "unconfirmed";
        storyOf(id)?.start();
        const viewRun = new Run(false);
        try {
          return await Promise.race([viewRun.within(() => work(() => {})), stopped]);
        } finally {
          viewRun.stop();
        }
      }
      working = state;
      agentEditStarted(message.client);
      editRuns(id);
      const result = await mutate(work, stopped, checkDeadline, options, state);
      storyOf(id)?.finish(result);
      return result;
    } finally {
      view?.release();
      turns?.delete(running);
      viewScripts.delete(running);
      finished();
      if (started && !options.viewOnly) agentEditEnded();
      if (working === state) working = undefined;
      clearTimeout(timer);
      stops.delete(id);
      permits.delete(id);
    }
  })();
  // An expired waiter must not let the next job overtake an earlier mutation.
  if (!options.viewOnly) queue = Promise.all([previous, run.catch(() => undefined)]).then(() => undefined);
  return run;
}

async function mutate<T>(
  work: (beginWrite: () => void) => Promise<T>,
  stopped: Promise<never>,
  checkDeadline: () => void,
  { preview, skipUndo, componentIds, readsOnly }: EditOptions,
  state: Status,
): Promise<T> {
  const run = new Run(true);
  const identities = () => componentIds?.length
    ? " Inspect component IDs before retrying (source -> result): " + componentIds.join(", ") + "."
    : "";
  // A failed commit provides no safe boundary for an automatic undo.
  const closeStep = () => {
    state.outcome = "unconfirmed";
    try {
      figma.commitUndo();
    } catch (err) {
      state.undo = "not attempted";
      state.hint = "Could not close the undo step. Inspect the document before retrying." + identities();
      throw new Error(`${errorMessage(err)}\n\n${state.hint}`);
    }
  };
  // These handlers explicitly separate preflight from writes. A failed
  // lookup must not commit or undo a manual edit made during the lookup.
  let writing = false;
  const beginWrite = () => {
    if (writing) return;
    checkDeadline();
    closeStep();
    // Until the work ends, a cancellation is still being handled.
    state.outcome = "cancelling";
    wrote.add(state);
    writing = true;
    safe(() => storyOf(state.id)?.begin());
  };
  const deferred = ["update_nodes", "edit_layers", "create_component_set", "build_design", "link_prototype", "fill_from_data", "fix_design",
    "place_image", "replace_usages", "define_tokens", "apply_copy"];
  if (!readsOnly && !deferred.includes(state.command)) beginWrite();
  state.outcome = "cancelling";
  let result: T;
  try {
    result = await Promise.race([run.within(() => work(beginWrite)), stopped]);
    // Synchronous code can block the timeout callback until after it returns.
    checkDeadline();
    if (run.pendingWrites) throw new Error("Await all pending Figma setters before returning.");
  } catch (err) {
    run.stop();
    await waitForWrites(run, state);
    state.outcome = "unconfirmed";
    state.undo = "not attempted";
    const message = errorMessage(err);
    if (!writing) {
      state.hint = readsOnly ? "Skipped automatic undo. The script contains nothing that changes the document."
        : "Skipped automatic undo. The layer write phase did not start.";
    } else if (preview || skipUndo) {
      state.hint = "Skipped automatic undo because the history may include other edits. Partial changes may remain.";
      if (preview) {
        // Stopping the run also stops its async finally blocks. Remove just
        // the outstanding clone here, outside the stopped continuation.
        try {
          if (preview.cleanup) selectionTurn(preview.cleanup);
          state.hint = "No pending preview copy. Undo history may contain preview steps.";
        } catch (cleanupError) {
          state.hint = "A temporary preview copy may remain. " + errorMessage(cleanupError);
        }
      } else if (state.command === "prepare_handoff") {
        state.hint += " Check notes and status. Dev Mode links are outside undo history and may still appear.";
      } else if (state.command === "save_checkpoint") {
        state.hint = "Check version history before retrying. A version save already in progress cannot be cancelled.";
      }
      try {
        figma.commitUndo();
      } catch (_) {
        state.hint += " Could not close the undo step.";
      }
    } else {
      state.undo = "unverified";
      try {
        if (selectionTurn(attemptUndo)) state.undo = "marker removed";
      } catch (_) {
        // Preserve the original error and the uncertain status. Never retry undo.
      }
      state.hint = (state.undo === "marker removed"
        ? "The undo marker disappeared. Earlier changes may remain. Concurrent edits may also have been undone."
        : "Could not verify undo. Partial changes may remain or concurrent edits may have been undone.");
    }
    state.hint += identities() + " Figma API calls already in progress may still finish. Inspect the document before retrying.";
    throw new Error(`${message}\n\n${state.hint}`);
  }
  run.stop();
  if (writing) {
    safe(() => storyOf(state.id)?.end(result));
    closeStep();
  }
  if (preview) {
    state.outcome = "preview complete";
    state.undo = "not attempted";
    state.hint = "Temporary copies were removed explicitly. Undo history may contain preview steps.";
  } else {
    state.outcome = "committed";
    state.hint = readsOnly ? "The script finished before cancellation. It contains nothing that changes the document."
      : "The edit committed before cancellation. Inspect the document before retrying to avoid duplicates." + identities();
  }
  return result;
}
