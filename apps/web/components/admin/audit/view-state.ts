/**
 * The audit log viewer's state as it lives in the page URL (KOBE-972): filters, time range and the
 * open event, so a view can be shared and bookmarked. The search stays in the page only. Everything read from the URL is
 * checked here; a value that does not fit is dropped, never sent to the server as it was.
 */
import {
  AUDIT_ACTION_PATTERN,
  AUDIT_CATEGORIES,
  AUDIT_SEARCH_MAX,
  type AuditCategory,
  type AuditFilters,
} from "../../../lib/admin/api/site/audit";

/** Time presets; `custom` uses From and To, `all` sets no bound. */
export const TIME_RANGES = ["all", "15m", "1h", "24h", "7d", "custom"] as const;
export type TimeRange = (typeof TIME_RANGES)[number];

export const TIME_RANGE_LABELS: Readonly<Record<TimeRange, string>> = {
  all: "Any time",
  "15m": "Last 15 minutes",
  "1h": "Last hour",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  custom: "Custom range",
};

const RANGE_MS: Readonly<Record<"15m" | "1h" | "24h" | "7d", number>> = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "24h": 24 * 3_600_000,
  "7d": 7 * 24 * 3_600_000,
};

export interface ViewState {
  readonly q?: string;
  readonly action?: string;
  readonly category?: AuditCategory;
  readonly actorId?: string;
  readonly teamId?: string;
  readonly range: TimeRange;
  /** ISO date-times; only with `range: "custom"`. */
  readonly since?: string;
  readonly until?: string;
}

export const EMPTY_VIEW: ViewState = { range: "all" };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATEGORIES: ReadonlySet<string> = new Set(AUDIT_CATEGORIES);

/** The shortest search the server takes (its trigram index needs three characters). */
export const AUDIT_SEARCH_MIN = 3;

/** A search as the server takes it: trimmed, 3-200 characters, no control characters. */
export function cleanSearch(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length < AUDIT_SEARCH_MIN || trimmed.length > AUDIT_SEARCH_MAX) return undefined;
  for (const ch of trimmed) if (ch.charCodeAt(0) < 0x20 || ch === "\u007f") return undefined;
  return trimmed;
}

const isoOrUndefined = (value: string | null): string | undefined => {
  if (value === null || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

/**
 * The view a URL's query names (`?category=git&range=24h&event=…`); unknown or bad values are
 * dropped. The search is never read from (or written to) the URL: it may name people.
 */
export function readViewState(
  search: string,
  { teamFilter }: { readonly teamFilter: boolean },
): { readonly view: ViewState; readonly eventId: string | undefined } {
  const params = new URLSearchParams(search);
  const get = (key: string) => params.get(key);
  const action = get("action") ?? "";
  const category = get("category") ?? "";
  const actorId = get("actorId") ?? "";
  const teamId = get("teamId") ?? "";
  const rangeParam = get("range") ?? "";
  const since = isoOrUndefined(get("since"));
  const until = isoOrUndefined(get("until"));
  // A link with only since/until (or an unknown range) is a custom range when it has a bound.
  const range: TimeRange = (TIME_RANGES as readonly string[]).includes(rangeParam)
    ? (rangeParam as TimeRange)
    : since || until
      ? "custom"
      : "all";
  const eventId = get("event") ?? "";
  return {
    view: {
      range,
      ...(AUDIT_ACTION_PATTERN.test(action) ? { action } : {}),
      ...(CATEGORIES.has(category) ? { category: category as AuditCategory } : {}),
      ...(ID.test(actorId) ? { actorId: actorId.toLowerCase() } : {}),
      ...(teamFilter && ID.test(teamId) ? { teamId: teamId.toLowerCase() } : {}),
      ...(range === "custom" && since ? { since } : {}),
      ...(range === "custom" && until ? { until } : {}),
    },
    eventId: ID.test(eventId) ? eventId.toLowerCase() : undefined,
  };
}

/**
 * The URL query for a view and its open event (`""` for the plain log), in a fixed order. Leaves
 * the search out (coordinator decision, KOBE-972 review): search text may hold names.
 */
export function writeViewState(view: ViewState, eventId?: string): string {
  const params = new URLSearchParams();
  if (view.action) params.set("action", view.action);
  if (view.category) params.set("category", view.category);
  if (view.actorId) params.set("actorId", view.actorId);
  if (view.teamId) params.set("teamId", view.teamId);
  if (view.range !== "all") params.set("range", view.range);
  if (view.range === "custom" && view.since) params.set("since", view.since);
  if (view.range === "custom" && view.until) params.set("until", view.until);
  if (eventId) params.set("event", eventId);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** The server filters for a view at `now`: a preset becomes `since` = now minus its length. */
export function filtersOf(view: ViewState, now: number): AuditFilters {
  const since =
    view.range === "custom"
      ? view.since
      : view.range === "all"
        ? undefined
        : new Date(now - RANGE_MS[view.range]).toISOString();
  const until = view.range === "custom" ? view.until : undefined;
  return {
    ...(view.q ? { q: view.q } : {}),
    ...(view.action ? { action: view.action } : {}),
    ...(view.category ? { category: view.category } : {}),
    ...(view.actorId ? { actorId: view.actorId } : {}),
    ...(view.teamId ? { teamId: view.teamId } : {}),
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
  };
}

/** A chip per active filter: what it says and the view without it. */
export interface FilterChip {
  readonly key: "q" | "action" | "category" | "actorId" | "teamId" | "range";
  readonly label: string;
  readonly without: ViewState;
}

export function filterChips(
  view: ViewState,
  names: {
    readonly actor: (id: string) => string;
    readonly team: (id: string) => string;
    readonly date: (iso: string) => string;
  },
): readonly FilterChip[] {
  const chips: FilterChip[] = [];
  const drop = (...keys: (keyof ViewState)[]): ViewState =>
    ({
      range: "all",
      ...Object.fromEntries(
        Object.entries(view).filter(([key]) => !keys.includes(key as keyof ViewState)),
      ),
    }) as ViewState;
  if (view.q) chips.push({ key: "q", label: `Search: ${view.q}`, without: drop("q") });
  if (view.action)
    chips.push({ key: "action", label: `Action: ${view.action}`, without: drop("action") });
  if (view.category)
    chips.push({ key: "category", label: `Category: ${view.category}`, without: drop("category") });
  if (view.actorId)
    chips.push({
      key: "actorId",
      label: `Actor: ${names.actor(view.actorId)}`,
      without: drop("actorId"),
    });
  if (view.teamId)
    chips.push({
      key: "teamId",
      label: `Workspace: ${names.team(view.teamId)}`,
      without: drop("teamId"),
    });
  if (view.range !== "all") {
    const label =
      view.range === "custom"
        ? `Time: ${view.since ? names.date(view.since) : "start"} to ${
            view.until ? names.date(view.until) : "now"
          }`
        : `Time: ${TIME_RANGE_LABELS[view.range].toLowerCase()}`;
    chips.push({
      key: "range",
      label,
      without: { ...drop("since", "until"), range: "all" },
    });
  }
  return chips;
}
