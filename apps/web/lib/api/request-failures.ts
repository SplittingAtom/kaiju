/**
 * Request failure reports (KOBE-1155): when a request to Kaiju gets no HTTP answer (status 0:
 * connection reset or refused, no response), the browser tells the server, so the next "Kaiju is
 * unreachable" can be diagnosed from the server's metrics and logs. Metadata only: the API route
 * with ids folded, the method, the page's route template, whether the browser was online and the
 * page visible, and how long the attempt took; never a query, a body or an id. Aborts are not
 * failures and are never reported.
 */

export const REQUEST_FAILURES_PATH = "/v1/telemetry/request-failures";

/** `network`: no answer after the retry (the member saw an error); `recovered`: the retry answered. */
export type RequestFailureKind = "network" | "recovered";

export interface RequestFailureReport {
  readonly kind: RequestFailureKind;
  readonly method: string;
  readonly route: string;
  readonly page: string;
  readonly online: boolean;
  readonly visible: boolean;
  readonly ms: number;
}

const WORD = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_SEGMENTS = 8;

/** A path as a route template: segments that are not plain lowercase words become `[id]`. */
function template(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const segments = bare
    .split("/")
    .filter((s) => s !== "")
    .slice(0, MAX_SEGMENTS);
  return `/${segments.map((s) => (WORD.test(s) && !/\d{3,}/.test(s) ? s : "[id]")).join("/")}`;
}

export const apiRouteOf = template;
export const pageRouteOf = template;

/** Reports per request (the server takes up to 20). */
const BATCH = 20;
/** A failure is sent within this long, or when the page is hidden. */
const FLUSH_MS = 5_000;

export interface FailureQueue {
  add(report: RequestFailureReport): void;
  flush(): void;
}

export function createFailureQueue(
  send: (reports: readonly RequestFailureReport[]) => void,
): FailureQueue {
  let queued: RequestFailureReport[] = [];
  const flush = () => {
    while (queued.length > 0) {
      const batch = queued.slice(0, BATCH);
      queued = queued.slice(BATCH);
      try {
        send(batch);
      } catch {
        // Telemetry never breaks the page.
      }
    }
  };
  return {
    add(report) {
      queued = [...queued, report];
      if (queued.length >= BATCH) {
        const batch = queued.slice(0, BATCH);
        queued = queued.slice(BATCH);
        try {
          send(batch);
        } catch {
          // Telemetry never breaks the page.
        }
      }
    },
    flush,
  };
}

/** The browser's send: a keepalive POST (it may outlive the page), plain fetch (never retried). */
function postFailures(reports: readonly RequestFailureReport[]): void {
  void fetch(REQUEST_FAILURES_PATH, {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reports }),
  }).catch(() => undefined);
}

let browserQueue: FailureQueue | undefined;

function browserSink(): ((r: RequestFailureReport) => void) | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;
  if (!browserQueue) {
    const queue = createFailureQueue(postFailures);
    browserQueue = queue;
    setInterval(() => queue.flush(), FLUSH_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") queue.flush();
    });
  }
  const queue = browserQueue;
  return (r) => queue.add(r);
}

let sinkOverride: ((r: RequestFailureReport) => void) | undefined;

/** Tests: where reports go instead of the server (undefined: back to the browser's queue). */
export function setRequestFailureSink(sink: ((r: RequestFailureReport) => void) | undefined): void {
  sinkOverride = sink;
}

export interface RequestFailure {
  readonly kind: RequestFailureKind;
  readonly method: string;
  /** The request's same-origin path (folded to a route here). */
  readonly path: string;
  readonly ms: number;
}

/** Records one failure; never throws. */
export function reportRequestFailure(failure: RequestFailure): void {
  try {
    const sink = sinkOverride ?? browserSink();
    if (!sink) return;
    sink({
      kind: failure.kind,
      method: failure.method.toUpperCase(),
      route: apiRouteOf(failure.path),
      page: typeof location === "undefined" ? "/" : pageRouteOf(location.pathname),
      online: typeof navigator === "undefined" || navigator.onLine !== false,
      visible: typeof document === "undefined" ? true : document.visibilityState === "visible",
      ms: Math.max(0, Math.round(failure.ms)),
    });
  } catch {
    // Telemetry never breaks the page.
  }
}
