/**
 * Opens aimed at a pane whose share of the artifact column is not there yet (KOBE-947 review: just
 * after a reload with `thread2`, the second pane registers a render after the first): held, then
 * applied once it is, in the order they came. Nothing is dropped silently.
 */
export class PendingOpens<T> {
  #queue: readonly ((target: T) => void)[] = [];

  /** Applies `open` to `target` now, or holds it until `flush` when there is none yet. */
  run(target: T | null | undefined, open: (target: T) => void): void {
    if (target !== null && target !== undefined) open(target);
    else this.#queue = [...this.#queue, open];
  }

  /** The pane is there: every held open applies to it. */
  flush(target: T): void {
    const held = this.#queue;
    this.#queue = [];
    for (const open of held) open(target);
  }

  /** The pane went away before it registered: its held opens go with it. */
  clear(): void {
    this.#queue = [];
  }

  get size(): number {
    return this.#queue.length;
  }
}
