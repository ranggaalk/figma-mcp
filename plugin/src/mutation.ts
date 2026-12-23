// Running commands that change the document: one undo step per command,
// automatic rollback on failure, and one command at a time.

import { agentEditEnded, agentEditStarted } from "./changes";
import { Run } from "./run";
import { errorMessage, withTimeout } from "./util";

const ROLLBACK_MARKER_KEY = "mcpBridgeRollback";
const START_MARKER_KEY = "mcpBridgeStart";
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_STEPS = 50;

/**
 * Found in Figma: setting a Dev Mode status, and adding, editing or deleting a
 * component property. Work that does so must say it with `endsUndoStep`.
 */
export const ENDS_UNDO_STEP = /devStatus|(add|edit|delete)ComponentProperty/;

/** Thrown when work failed and its changes were rolled back. */
export class RolledBackError extends Error {}

/**
 * Undo, as observed in Figma: `triggerUndo()` reverts the uncommitted changes
 * AND the last committed step, even when there are no uncommitted changes.
 * Calling it directly after a failed command would therefore also undo the
 * step before it (possibly the user's own edit).
 *
 * So on failure we add one change of our own, commit, and only then undo:
 * the committed step is exactly this command's changes plus the marker, and
 * nothing else is touched. On success we only commit, so commands that change
 * nothing leave no empty step in the user's undo history.
 *
 * Some changes make Figma close the undo step by itself (see ENDS_UNDO_STEP), so
 * such work ends up in several steps. It starts with a marker of its own
 * (`start`), and is undone step by step until that marker is gone too.
 */
function rollback(start: string | undefined): boolean {
  try {
    figma.root.setPluginData(ROLLBACK_MARKER_KEY, String(Date.now()));
  } catch (_) {
    // Without our own change the undo could reach an earlier step; better to
    // leave the partial changes in place and say so.
    figma.commitUndo();
    return false;
  }
  figma.commitUndo();
  figma.triggerUndo();
  if (start === undefined) return true;
  for (let i = 0; i < MAX_STEPS && figma.root.getPluginData(START_MARKER_KEY) === start; i++) figma.triggerUndo();
  return figma.root.getPluginData(START_MARKER_KEY) !== start;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs `work` after any mutation already in progress. Read-only commands do
 * not go through here, so they stay responsive while a mutation runs.
 */
export function runMutation<T>(work: () => Promise<T>, timeoutMs: number | undefined, options: { endsUndoStep?: boolean } = {}): Promise<T> {
  return enqueue(work, timeoutMs, true, options.endsUndoStep === true);
}

/**
 * Like runMutation, but undoes everything when `work` is done and only keeps what it
 * returned. For trying something out: test copies never stay in the user's file.
 */
export function runDiscarded<T>(work: () => Promise<T>, timeoutMs: number): Promise<T> {
  return enqueue(work, timeoutMs, false, true);
}

function enqueue<T>(work: () => Promise<T>, timeoutMs: number | undefined, keep: boolean, marked: boolean): Promise<T> {
  // Older servers do not send a time limit; without this default every
  // mutation would time out at once.
  const limit = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const run = queue.then(async () => {
    agentEditStarted();
    try {
      return await mutate(work, limit, keep, marked);
    } finally {
      agentEditEnded();
    }
  });
  // A failed or timed-out mutation must not block the ones behind it.
  queue = run.catch(() => undefined);
  return run;
}

async function mutate<T>(work: () => Promise<T>, timeoutMs: number, keep: boolean, marked: boolean): Promise<T> {
  // Close whatever came before, so it is never part of this command's step.
  figma.commitUndo();
  const start = marked ? `${Date.now()}-${Math.random()}` : undefined;
  if (start !== undefined) figma.root.setPluginData(START_MARKER_KEY, start);
  const run = new Run();
  try {
    const result = await withTimeout(
      run.within(work),
      timeoutMs,
      () => new Error(`Did not finish within ${timeoutMs} ms (for example an await that never resolves).`),
    );
    if (keep) figma.commitUndo();
    else if (!rollback(start)) throw new Error("The test copies could not be removed.");
    return result;
  } catch (err) {
    // Before the rollback: work that is still waiting must not change the file after it.
    run.stop();
    const message = errorMessage(err);
    if (rollback(start)) {
      throw new RolledBackError(`${message}\n\nAll changes made by this call were undone; the file is as it was before the call.`);
    }
    throw new Error(
      `${message}\n\nThe changes made before the error could not be undone automatically and are still in the file. Inspect the document before retrying.`,
    );
  }
}
