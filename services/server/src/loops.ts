/**
 * Background loops whose stop waits for the pass in flight (KOBE-1156): a process shutdown stops
 * its loops first and ends the database pools only after, so a pass must never outlive its stop
 * (it would fail with "Cannot use a pool after calling end on the pool") and a pass that ends
 * after the stop must not schedule another. Timers are unref'd: they never hold the process open.
 */

/** Stops a loop; resolves once the pass in flight (if any) has settled. Never rejects. */
export type StopLoop = () => Promise<void>;

const settle = (p: Promise<unknown>): Promise<void> =>
  p.then(
    () => undefined,
    () => undefined,
  );

/**
 * Runs `pass` after a jittered delay (`everyMs` × 0.5–1.5), then again the same way after each
 * pass ends, so passes never overlap and replicas drift apart. A failed pass goes to `onError`.
 */
export function startJitteredLoop(
  everyMs: number,
  pass: () => Promise<unknown>,
  onError: (err: unknown) => void,
): StopLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(
      () => {
        current = pass()
          .then(
            () => undefined,
            (err: unknown) => onError(err),
          )
          .finally(schedule);
      },
      everyMs * (0.5 + Math.random()),
    );
    timer.unref();
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    return settle(current);
  };
}

/**
 * Runs `pass` every `intervalMs` (0: no interval), and at once with `now`; a tick while a pass
 * is still running is skipped. `pass` handles its own errors (a rejection is only dropped).
 */
export function startPassInterval(
  intervalMs: number,
  pass: () => Promise<unknown>,
  options: { readonly now?: boolean } = {},
): StopLoop {
  let stopped = false;
  let current: Promise<void> | undefined;
  const run = () => {
    if (stopped || current) return;
    current = settle(pass()).finally(() => {
      current = undefined;
    });
  };
  if (options.now) run();
  const timer = intervalMs > 0 ? setInterval(run, intervalMs) : undefined;
  timer?.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
    return current ?? Promise.resolve();
  };
}
