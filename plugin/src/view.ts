// Observe external page/selection changes while scripts or builds wait. Figma may
// batch events, so compare the actual ids at queue and callback boundaries.
const viewKey = () => JSON.stringify([figma.currentPage.id, ...figma.currentPage.selection.map((n) => n.id)]);
let observed = viewKey();
let revision = 0;
let observedPage = figma.currentPage.id;
let pageRevision = 0;
const waiting = new Set<{ script: boolean }>();
let turnPage: string | undefined;

// The view every edit started from. A command names the edits it overlapped
// with (CommandMessage.overlaps), so it can be compared with what its caller
// could have seen, whatever those edits did and however a script reads it.
interface Edit {
  command: string;
  client?: string;
  /** When its command was answered, on the clock below and in real time. */
  ended?: number;
  endedAt?: number;
  /** Set when the edit starts. Without it, the edit never touched anything. */
  start?: { order: number; view: string; page: string; revision: number };
}
const edits = new Map<string, Edit>();
const MAX_EDITS = 256;
/** After this, what Figma shows is what the user wants, whoever left it that way. */
const UNSEEN_MS = 60000;
let starts = 0;
/** Counts commands received and edits answered. Agents know the file as of their last answered command. */
let clock = 0;
const known = new Map<string | undefined, number>();

// Selections a build made on its own account. Nobody asked for those, so they
// can be taken back for a script, or looked past for another command, that was
// already on its way.
interface Selected {
  from: string;
  to: string;
  before: readonly SceneNode[];
}
const automatic: Selected[] = [];

export function viewRevision(): number {
  const key = viewKey();
  if (key !== observed) {
    revision++;
    observed = key;
    if (observedPage !== figma.currentPage.id) {
      pageRevision++;
      observedPage = figma.currentPage.id;
    }
  }
  return revision;
}

/** Called for every edit on receipt, in the order the server sent them. */
export function editReceived(id: string, command: string, client?: string): void {
  edits.set(id, { command, client });
  if (edits.size > MAX_EDITS) edits.delete(edits.keys().next().value!);
}

/** Notes that `client` sent a command. Call the result once that command is answered. */
export function commandReceived(id: string, client: string | undefined): () => void {
  const received = ++clock;
  if (!known.has(client)) known.set(client, received);
  return () => {
    known.set(client, Math.max(known.get(client)!, received));
    const edit = edits.get(id);
    if (!edit) return;
    edit.ended = ++clock;
    edit.endedAt = Date.now();
  };
}

/** Recent edits by other agents that `client` cannot know of. A server only knows the edits it sent itself. */
export function unseenEdits(client: string | undefined): string[] {
  const seen = known.get(client) ?? clock;
  const since = Date.now() - UNSEEN_MS;
  return Array.from(edits)
    .filter(([, edit]) => edit.client !== client && (edit.ended ?? Infinity) > seen && (edit.endedAt ?? Infinity) > since)
    .map(([id]) => id);
}

export function editStarted(id: string): void {
  const edit = edits.get(id);
  if (edit) edit.start = { order: ++starts, revision: viewRevision(), view: observed, page: figma.currentPage.id };
}

/** Selects what a build made, unless a script waits or the view changed since `view`. */
export function selectBuilt(root: SceneNode, view: number): boolean {
  if (root.parent !== figma.currentPage || view !== viewRevision() || scriptWaiting()) return false;
  const from = observed;
  const before = figma.currentPage.selection.slice();
  selectionTurn(() => { figma.currentPage.selection = [root]; }, true);
  automatic.push({ from, to: observed, before });
  if (automatic.length > 32) automatic.shift();
  return true;
}

type Start = NonNullable<Edit["start"]>;

/** Where the builds' selections begin that lead from `start` to the present one; -1 if anything else happened since. */
function automaticSince(start: Start): number {
  if (start.revision !== viewRevision()) return -1;
  let at = observed;
  let i = automatic.length;
  while (at !== start.view && i > 0 && automatic[i - 1].to === at) at = automatic[--i].from;
  return at === start.view ? i : -1;
}

/** Takes back the builds' selections since `start`, if nothing else happened. */
function restoreSelection(start: Start): boolean {
  const i = automaticSince(start);
  if (i < 0) return false;
  const { before } = automatic[i];
  if (before.some((node) => node.removed)) return false;
  selectionTurn(() => { figma.currentPage.selection = before; }, true);
  automatic.length = i;
  return observed === start.view;
}

/** What the first of the overlapping edits started from, if any did. Refuses another page than that. */
function firstOverlap(overlaps: string[], what: "script" | "command"): { start?: Start; refuse: (changed: string) => never } {
  viewRevision();
  const named = overlaps.map((id) => edits.get(id));
  const started = named.filter((edit) => edit?.start) as Array<Edit & { start: Start }>;
  const lost = named.some((edit) => !edit);
  const refuse = (changed: string): never => {
    const names = lost ? "edit" : started.map((edit) => edit.command).filter((name, i, all) => all.indexOf(name) === i).join(", ");
    throw new Error(`A concurrent ${names} may have changed the ${changed}. The ${what} did not start. Check get_status or use explicit node IDs.`);
  };
  if (lost) refuse("page or selection");
  if (!started.length) return { refuse };
  const { start } = started.reduce((a, b) => (a.start.order < b.start.order ? a : b));
  if (start.page !== figma.currentPage.id) refuse("page");
  return { start, refuse };
}

/**
 * Refuses a script about to start on another page than the one its caller could
 * know, or, if it may read the selection, with another selection. Returns
 * whether the overlapping edits settled the question.
 */
function checkOverlaps(overlaps: string[], usesSelection: boolean): boolean {
  const { start, refuse } = firstOverlap(overlaps, "script");
  if (!start) return false;
  if (usesSelection && start.view !== observed && !restoreSelection(start)) refuse("selection");
  return true;
}

/**
 * The page and first selected layer meant by a command that names no target.
 * It may arrive after edits that were sent before it, so a build's own selection
 * is looked past. Nobody can tell whether any other change was meant, so that
 * refuses the command, but only once it asks. Call this on receipt.
 */
export function callerView(overlaps: string[] = []): { page: () => string; selection: () => string | undefined } {
  const now = <T>(read: () => T): (() => T) => {
    try {
      const value = read();
      return () => value;
    } catch (error) {
      return () => { throw error; };
    }
  };
  return {
    page: now(() => {
      firstOverlap(overlaps, "command");
      return figma.currentPage.id;
    }),
    selection: now(() => {
      const { start, refuse } = firstOverlap(overlaps, "command");
      if (!start || start.view === observed) return figma.currentPage.selection[0]?.id;
      if (automaticSince(start) < 0) refuse("selection");
      return (JSON.parse(start.view) as string[])[1];
    }),
  };
}
figma.on("selectionchange", () => {
  // A setter can report its own change inline. Delayed events are compared
  // with the selection sampled on exit, just like other incoming events.
  if (turnPage !== figma.currentPage.id) viewRevision();
});
figma.on("currentpagechange", viewRevision);

function scriptWaiting(): boolean {
  return Array.from(waiting).some((watch) => watch.script);
}

export function watchView(command: "execute_code" | "build_design") {
  const initial = viewRevision();
  const initialPage = pageRevision;
  const target = observed;
  const watch = {
    script: command === "execute_code",
    check(overlaps: string[], usesSelection: boolean) {
      const now = viewRevision();
      if (initialPage !== pageRevision) throw new Error("The page changed while queued. The script did not start. Check get_status before retrying.");
      // Someone else's selection is no reason to stop a script that does not read it.
      if ((usesSelection && initial !== now) || (!checkOverlaps(overlaps, usesSelection) && usesSelection && target !== observed)) {
        throw new Error("The selection changed while queued, and this script may read it. It did not start. Check get_status, or use explicit node IDs.");
      }
    },
    release() { waiting.delete(watch); },
  };
  waiting.add(watch);
  return watch;
}

// Only acknowledge same-page selections made synchronously by the bridge.
// The check on entry catches user changes during the preceding await, even
// if this callback immediately changes the selection again.
export function selectionTurn<T>(work: () => T, automatic = false): T {
  if (!automatic && !waiting.size) return work();
  viewRevision();
  const page = figma.currentPage.id;
  const previous = turnPage;
  turnPage = page;
  try {
    return work();
  } finally {
    turnPage = previous;
    if (figma.currentPage.id === page) observed = viewKey();
    else viewRevision();
  }
}
