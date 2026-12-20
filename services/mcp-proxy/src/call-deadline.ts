/**
 * KOBE-986: a connector call's deadline. Each upstream round gets `legMs` (the upstream timeout,
 * under Pi's own patience), and the whole call at most `totalMs`. While the member is being asked
 * for input the round's clock is paused; the next round starts a fresh one. `signal` aborts when
 * either runs out.
 */
export class CallDeadline {
  readonly #controller = new AbortController();
  readonly #started = Date.now();
  readonly #total: ReturnType<typeof setTimeout>;
  #leg: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly legMs: number,
    private readonly totalMs: number,
  ) {
    this.#total = setTimeout(() => this.#controller.abort(), totalMs);
    this.resume();
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Stops the round's clock (the call waits for the member). */
  pause(): void {
    if (this.#leg !== undefined) clearTimeout(this.#leg);
    this.#leg = undefined;
  }

  /** Starts a fresh round. */
  resume(): void {
    this.pause();
    this.#leg = setTimeout(() => this.#controller.abort(), this.legMs);
  }

  /** What is left of the whole call. */
  remainingMs(): number {
    return Math.max(0, this.totalMs - (Date.now() - this.#started));
  }

  dispose(): void {
    this.pause();
    clearTimeout(this.#total);
  }
}
