// Stopping outstanding work when a call finishes, fails or times out.

import { selectionTurn } from "./view";

type Callback = (...args: any[]) => unknown;

const nativeThen = Promise.prototype.then;

/** Calls back once a promise resolves or rejects, also when the run that made it has been stopped. */
export function whenSettled(promise: Promise<unknown>, callback: () => void): void {
  nativeThen.call(promise, callback, callback);
}

/**
 * JavaScript cannot be interrupted from outside: after a call is rolled back,
 * code that was waiting (an await in a script that timed out, the other
 * branches of a failed Promise.all, a timer) would wake up later and change the
 * document anyway, outside any undo step of ours.
 *
 * Waiting code can only wake up through a callback, so a Run wraps every
 * promise and timer callback its work registers, and drops them once stopped.
 * To see those registrations it replaces `then`, `setTimeout` and `setInterval`
 * while the work is executing, never across a wait, so nothing else is affected.
 *
 * A native `await` does not go through `then`. That is why both the plugin
 * bundle and agent code (src/compile.ts) are built for ES2016, where `await`
 * becomes a `then` call.
 *
 * Not covered: a Figma call already in progress when the run stops cannot be
 * taken back, and listeners added with `figma.on` stay registered.
 */
export class Run {
  constructor(private readonly documentEdit: boolean) {}

  private stopped = false;
  private static current?: Run;
  private writes = new Set<Promise<void>>();

  // Track the original native promise. Helpers in parallel script branches
  // can start more than one setter before the first one settles.
  static async write(promise: Promise<void>): Promise<void> {
    const run = Run.current;
    run?.writes.add(promise);
    try {
      await promise;
    } finally {
      run?.writes.delete(promise);
    }
  }

  get pendingWrites(): number {
    return this.writes.size;
  }

  // Register these handlers outside within(), so stopping JS continuations
  // cannot suppress the release of the lock on fulfilment or rejection.
  async drainWrites(): Promise<void> {
    await Promise.all(Array.from(this.writes, (write) => write.catch(() => undefined)));
  }

  stop(): void {
    this.stopped = true;
  }

  /** Runs `work` now; whatever it waits for belongs to this run. */
  within<T>(work: () => T): T {
    const previous = Run.current;
    Run.current = this;
    const { then } = Promise.prototype;
    const { setTimeout, setInterval } = globalThis;
    const guard = (callback: unknown) => this.guard(callback);

    Promise.prototype.then = function (this: Promise<unknown>, onResolve: unknown, onReject: unknown) {
      return then.call(this, guard(onResolve) as Callback, guard(onReject) as Callback);
    } as typeof then;
    globalThis.setTimeout = ((callback: Callback, ...rest: [number]) => setTimeout(guard(callback) as Callback, ...rest)) as typeof setTimeout;
    globalThis.setInterval = ((callback: Callback, ...rest: [number]) => {
      const guarded = guard(callback) as Callback;
      const id = setInterval((...args: unknown[]) => (this.stopped ? clearInterval(id) : guarded(...args)), ...rest);
      return id;
    }) as typeof setInterval;
    try {
      return this.documentEdit ? selectionTurn(work) : work();
    } finally {
      Run.current = previous;
      Promise.prototype.then = then;
      globalThis.setTimeout = setTimeout;
      globalThis.setInterval = setInterval;
    }
  }

  private guard(callback: unknown): unknown {
    if (typeof callback !== "function") return callback;
    return (...args: unknown[]) => {
      // Never settles, so code waiting on this callback stays asleep too. Throwing
      // instead would run its catch and finally blocks after the rollback.
      if (this.stopped) return new Promise(() => {});
      return this.within(() => (callback as Callback)(...args));
    };
  }
}
