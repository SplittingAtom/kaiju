/**
 * Search, filter and sort on the Agents page's tabs (KOBE-1147, spec agents-roster §7.8): over
 * the rows the tab has loaded (a roster holds at most 200 assigned entries, one page). Sort and
 * filters are remembered per tab in this browser (localStorage, like the tab itself); the search
 * text is not, so a later visit never opens on a list a forgotten word hides.
 */
import {
  agentRosterStatusSchema,
  type AgentRosterRow,
  type AgentRosterStatus,
  type AgentRosterTab,
} from "@kaiju/protocol";
import { ownerLabel, rosterStatusLabel } from "./roster-labels";

export const ROSTER_SORTS = ["name", "updated", "owner", "status"] as const;
export type RosterSort = (typeof ROSTER_SORTS)[number];

export const ROSTER_SORT_LABELS: Readonly<Record<RosterSort, string>> = {
  name: "Name",
  updated: "Recently updated",
  owner: "Owner",
  status: "Status",
};

export interface RosterView {
  readonly query: string;
  readonly status: AgentRosterStatus | "all";
  readonly dangerous: boolean;
  readonly updateAvailable: boolean;
  readonly sort: RosterSort;
}

export const DEFAULT_ROSTER_VIEW: RosterView = {
  query: "",
  status: "all",
  dangerous: false,
  updateAvailable: false,
  sort: "name",
};

const STATUSES = agentRosterStatusSchema.options;
const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** The sorts a tab offers: no Owner on Personal, where every agent is the viewer's. */
export function rosterSorts(tab: AgentRosterTab): readonly RosterSort[] {
  return tab === "personal" ? ROSTER_SORTS.filter((s) => s !== "owner") : ROSTER_SORTS;
}

/** The toolbar's count, pluralised on the total: "1 agent", "0 of 1 agent", "2 of 5 agents". */
export function rosterCountLabel(shown: number, total: number): string {
  const noun = total === 1 ? "agent" : "agents";
  return shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`;
}

/** Whether the view hides rows (a search or a filter; a sort only reorders). */
export function narrowed(view: RosterView): boolean {
  return (
    view.query.trim() !== "" || view.status !== "all" || view.dangerous || view.updateAvailable
  );
}

function matches(row: AgentRosterRow, view: RosterView, needle: string): boolean {
  if (view.status !== "all" && row.status !== view.status) return false;
  if (view.dangerous && !row.dangerous) return false;
  if (view.updateAvailable && !row.updateAvailable) return false;
  if (needle === "") return true;
  return [row.name, row.slug, row.description, ownerLabel(row)].some(
    (s) => s?.toLowerCase().includes(needle) === true,
  );
}

function compare(sort: RosterSort): (a: AgentRosterRow, b: AgentRosterRow) => number {
  const tie = (a: AgentRosterRow, b: AgentRosterRow) =>
    byName.compare(a.name, b.name) || a.agentId.localeCompare(b.agentId);
  switch (sort) {
    case "name":
      return tie;
    case "updated":
      return (a, b) => b.updatedAt.localeCompare(a.updatedAt) || tie(a, b);
    case "owner":
      return (a, b) => byName.compare(ownerLabel(a), ownerLabel(b)) || tie(a, b);
    case "status":
      return (a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || tie(a, b);
  }
}

/** The rows the view shows, in its order; a new array, the input is left as it was. */
export function applyRosterView(
  rows: readonly AgentRosterRow[],
  view: RosterView,
): readonly AgentRosterRow[] {
  const needle = view.query.trim().toLowerCase();
  return rows.filter((r) => matches(r, view, needle)).toSorted(compare(view.sort));
}

/** The Status filter's choices: the statuses among the rows, and the chosen one, in enum order. */
export function statusFilterOptions(
  rows: readonly AgentRosterRow[],
  tab: AgentRosterTab,
  chosen: RosterView["status"],
): readonly { readonly value: AgentRosterStatus; readonly label: string }[] {
  const present = new Set<string>(rows.map((r) => r.status));
  if (chosen !== "all") present.add(chosen);
  return STATUSES.filter((s) => present.has(s)).map((s) => ({
    value: s,
    // The label without a row's reason ("Unavailable", not "Unavailable: its owner left …").
    label: rosterStatusLabel({ status: s } as AgentRosterRow, tab),
  }));
}

const viewKey = (tab: AgentRosterTab) => `kaiju.agents.view.${tab}`;

function parsed(raw: string | null, tab: AgentRosterTab): RosterView {
  if (raw === null) return DEFAULT_ROSTER_VIEW;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return DEFAULT_ROSTER_VIEW;
  }
  if (typeof stored !== "object" || stored === null) return DEFAULT_ROSTER_VIEW;
  const v = stored as Record<string, unknown>;
  const sort = rosterSorts(tab).find((s) => s === v.sort) ?? DEFAULT_ROSTER_VIEW.sort;
  const status = STATUSES.find((s) => s === v.status) ?? "all";
  return {
    query: "",
    status,
    dangerous: v.dangerous === true,
    updateAvailable: v.updateAvailable === true,
    sort,
  };
}

/** The tab's remembered sort and filters, or the default; never a search text. */
export function rememberedRosterView(tab: AgentRosterTab): RosterView {
  try {
    return parsed(localStorage.getItem(viewKey(tab)), tab);
  } catch {
    return DEFAULT_ROSTER_VIEW;
  }
}

/** Remembers the tab's sort and filters; storage that refuses only loses the memory. */
export function rememberRosterView(tab: AgentRosterTab, view: RosterView): void {
  const { query: _query, ...kept } = view;
  try {
    localStorage.setItem(viewKey(tab), JSON.stringify(kept));
  } catch {
    // Private mode or blocked site data: the tab still works, it just won't remember.
  }
}
