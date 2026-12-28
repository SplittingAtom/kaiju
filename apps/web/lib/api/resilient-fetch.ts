/**
 * One request to Kaiju with one retry (KOBE-1155). A request that gets no HTTP answer (the
 * connection was reset or refused: a pod restarting, a proxy closing a pooled connection, a
 * network blip) is tried once more after a short pause when it is safe to repeat: a GET, or a
 * create that carries an Idempotency-Key. Only then does the caller see a network failure. An
 * abort (the page cancelled the request) is told apart and never retried or reported.
 */
import { reportRequestFailure } from "./request-failures";

/** Pause before the one retry: long enough for a rolling restart's endpoint change. */
export const RETRY_DELAY_MS = 750;

export type FetchOutcome =
  | { readonly ok: true; readonly res: Response; readonly text?: string }
  | { readonly ok: false; readonly aborted: boolean };

export interface ResilientOptions {
  /** Safe to send again: GET/HEAD, or a request with an Idempotency-Key. */
  readonly replayable: boolean;
  /** Read the body as text inside the attempt, so a reset mid-body is retried, not thrown. */
  readonly readText?: boolean;
  /** The pause before the retry (tests pass a no-op). */
  readonly wait?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

function defaultWait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function isAbort(err: unknown, signal: AbortSignal | null | undefined): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return signal?.aborted === true || name === "AbortError";
}

type Attempt =
  | { readonly ok: true; readonly res: Response; readonly text?: string }
  | { readonly ok: false; readonly aborted: boolean };

async function attempt(
  fetchFn: typeof fetch,
  path: string,
  init: RequestInit,
  readText: boolean,
): Promise<Attempt> {
  try {
    const res = await fetchFn(path, init);
    if (!readText) return { ok: true, res };
    const text = await res.text();
    return { ok: true, res, text };
  } catch (err) {
    return { ok: false, aborted: isAbort(err, init.signal) };
  }
}

/** Never throws for network failures: the outcome says what happened. */
export async function fetchResilient(
  fetchFn: typeof fetch,
  path: string,
  init: RequestInit,
  options: ResilientOptions,
): Promise<FetchOutcome> {
  const { replayable, readText = false, wait = defaultWait } = options;
  const method = init.method ?? "GET";
  const started = Date.now();
  const first = await attempt(fetchFn, path, init, readText);
  if (first.ok || first.aborted) return first;
  // keepalive requests outlive the page: a retry could run after it is gone, so none.
  if (!replayable || init.keepalive) {
    reportRequestFailure({ kind: "network", method, path, ms: Date.now() - started });
    return first;
  }
  await wait(RETRY_DELAY_MS, init.signal ?? undefined);
  if (init.signal?.aborted) return { ok: false, aborted: true };
  const second = await attempt(fetchFn, path, init, readText);
  if (second.ok) {
    reportRequestFailure({ kind: "recovered", method, path, ms: Date.now() - started });
    return second;
  }
  if (!second.aborted) {
    reportRequestFailure({ kind: "network", method, path, ms: Date.now() - started });
  }
  return second;
}
