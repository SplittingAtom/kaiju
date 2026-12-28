/**
 * The reachability benchmark's records (KOBE-1155): one line per failed request or shown error,
 * classified, and the summary per kind. Pure functions, tested by record.test.ts.
 */

/** What went wrong, as the benchmark counts it. */
export type FailureKind =
  /** fetch rejected / the request failed without an HTTP answer (status 0), not by an abort. */
  | "network"
  /** The page (or the browser for the page) cancelled the request: ERR_ABORTED, AbortError. */
  | "aborted"
  /** An HTTP answer of 500 or more. */
  | "5xx"
  /** The "Kaiju is unreachable" text appeared on the page (what the member sees). */
  | "shown";

/** Where it was seen: the browser's network log, the page's own fetch, the API loop, the DOM. */
export type FailureSource = "browser" | "page-fetch" | "api" | "dom";

export interface FailureRecord {
  readonly at: string;
  readonly session: number;
  readonly kind: FailureKind;
  readonly source: FailureSource;
  readonly method?: string;
  /** The path with ids replaced by `:id` (never the query: it may carry search text). */
  readonly route?: string;
  readonly status?: number;
  readonly detail?: string;
  /** Milliseconds from the request's start to the failure, when known. */
  readonly ms?: number;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The path of a URL with UUIDs and long numbers replaced, so failures group by route. */
export function routeOf(url: string): string {
  let path: string;
  try {
    path = new URL(url, "http://x").pathname;
  } catch {
    return "?";
  }
  return path
    .replace(UUID, ":id")
    .replace(/\/\d{3,}(?=\/|$)/g, "/:n")
    .replace(/\/_next\/static\/.*/, "/_next/static/*");
}

/** A browser network failure text (`net::ERR_…`, Playwright's `requestfailed`) as a kind. */
export function kindOfFailureText(text: string): "network" | "aborted" {
  return /ERR_ABORTED|NS_BINDING_ABORTED|cancelled|canceled/i.test(text) ? "aborted" : "network";
}

/** A rejected fetch inside the page: aborted when its signal was, or the error says so. */
export function kindOfRejection(name: string, aborted: boolean): "network" | "aborted" {
  return aborted || name === "AbortError" || name === "TimeoutError" ? "aborted" : "network";
}

export interface Summary {
  readonly counts: Readonly<Record<string, number>>;
  readonly byRoute: readonly (readonly [string, number])[];
}

/** Counts per `<source>/<kind>`, and the routes of everything but browser aborts, most first. */
export function summarize(records: readonly FailureRecord[]): Summary {
  const counts: Record<string, number> = {};
  const routes = new Map<string, number>();
  for (const r of records) {
    const key = `${r.source}/${r.kind}`;
    counts[key] = (counts[key] ?? 0) + 1;
    if (r.kind === "aborted" && r.source === "browser") continue;
    const rk = `${r.kind} ${r.method ?? ""} ${r.route ?? r.detail ?? ""}`.replace(/\s+/g, " ");
    routes.set(rk, (routes.get(rk) ?? 0) + 1);
  }
  const byRoute = [...routes.entries()].sort((a, b) => b[1] - a[1]);
  return { counts, byRoute };
}

/** The summary as lines for the log (one `REACH-SUMMARY` block per condition). */
export function summaryLines(condition: string, records: readonly FailureRecord[]): string[] {
  const { counts, byRoute } = summarize(records);
  const lines = [`REACH-SUMMARY ${condition} total=${records.length}`];
  for (const [k, v] of Object.entries(counts).sort()) lines.push(`REACH-SUMMARY   ${k}: ${v}`);
  for (const [k, v] of byRoute.slice(0, 30)) lines.push(`REACH-SUMMARY   ${v} x ${k}`);
  return lines;
}
