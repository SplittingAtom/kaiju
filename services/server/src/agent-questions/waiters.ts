/**
 * KOBE-1169 (AU-2): the polls this replica holds on agent questions, woken by the bus hint
 * `ask:<id>` (any replica resolved the question) or a resync (hints may have been missed). A hint
 * only says "read the row again"; every held poll also re-reads on its own every few seconds, so
 * a lost hint costs at most that delay.
 */
export class QuestionWaiters {
  readonly #waiting = new Map<string, Set<() => void>>();

  /** Held polls (tests, metrics). */
  get size(): number {
    let n = 0;
    for (const set of this.#waiting.values()) n += set.size;
    return n;
  }

  /** Resolves after `ms`, on a hint for `questionId`, a resync, or `signal` aborting. */
  wait(questionId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted === true || ms <= 0) {
        resolve();
        return;
      }
      const set = this.#waiting.get(questionId) ?? new Set<() => void>();
      this.#waiting.set(questionId, set);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        set.delete(done);
        if (set.size === 0 && this.#waiting.get(questionId) === set) {
          this.#waiting.delete(questionId);
        }
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref();
      signal?.addEventListener("abort", done, { once: true });
      set.add(done);
    });
  }

  onHint(questionId: string): void {
    for (const wake of [...(this.#waiting.get(questionId) ?? [])]) wake();
  }

  onResync(): void {
    for (const set of [...this.#waiting.values()]) for (const wake of [...set]) wake();
  }
}
