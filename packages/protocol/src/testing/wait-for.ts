/**
 * KOBE-1104: the one way tests wait. Polls `condition` until it returns a value that is not
 * `undefined`, `null` or `false`, and returns that value; fails after `timeout` ms with an error
 * naming what it waited for and the last value or error seen. Use it for the effect a test
 * expects (a row written, an event seen, an audit entry), never a fixed sleep
 * (`kaiju/no-test-sleep`, docs/development.md "Waiting in tests").
 */
export interface WaitForOptions {
  /** Total time to wait, ms (default 5000). */
  timeout?: number;
  /** Time between checks, ms (default 20). */
  interval?: number;
  /** What is awaited, for the failure message ("the audit row", "run 1 to finish"). */
  description?: string;
}

export type WaitForCondition<T> = () =>
  T | undefined | null | false | Promise<T | undefined | null | false>;

const DEFAULT_TIMEOUT = 5000;
const DEFAULT_INTERVAL = 20;

export class WaitForTimeoutError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WaitForTimeoutError";
  }
}

function describeLast(value: unknown): string {
  if (value instanceof Error) return `last error: ${value.message}`;
  try {
    const text = JSON.stringify(value);
    return `last value: ${text === undefined ? String(value) : text.slice(0, 200)}`;
  } catch {
    return `last value: ${String(value)}`;
  }
}

const pass = <T>(value: T | undefined | null | false): value is T =>
  value !== undefined && value !== null && value !== false;

/**
 * Waits until `condition` returns a truthy-ish value (anything but undefined, null or false) and
 * returns it. A condition that throws is retried (an assertion or a not-yet-visible row); the
 * last error is the timeout's cause. The condition is always checked once more at the deadline.
 */
export async function waitFor<T>(
  condition: WaitForCondition<T>,
  options: WaitForOptions | string = {},
): Promise<T> {
  const opts = typeof options === "string" ? { description: options } : options;
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT;
  const interval = opts.interval ?? DEFAULT_INTERVAL;
  const deadline = Date.now() + timeout;
  let last: unknown;
  for (;;) {
    const expired = Date.now() >= deadline;
    try {
      const value = await condition();
      if (pass(value)) return value;
      last = value;
    } catch (err) {
      last = err;
    }
    if (expired) {
      const what = opts.description ?? "the condition";
      throw new WaitForTimeoutError(
        `waitFor: timed out after ${timeout} ms waiting for ${what} (${describeLast(last)})`,
        last instanceof Error ? { cause: last } : undefined,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(interval, deadline - Date.now())));
  }
}
