"use client";

import type { AgentRosterRow, AgentRosterStatus, AgentRosterTab } from "@kaiju/protocol";
import { useState } from "react";
import {
  narrowed,
  rememberedRosterView,
  rememberRosterView,
  ROSTER_SORT_LABELS,
  rosterSorts,
  statusFilterOptions,
  type RosterSort,
  type RosterView,
} from "../../lib/agents/roster-view";
import { Button, Checkbox, Field, FormRow, Select, TextInput } from "../ui/console";

/** The tab's search, filters and sort (KOBE-1147), starting from what this browser remembers. */
export function useRosterView(tab: AgentRosterTab) {
  const [view, setView] = useState<RosterView>(() => rememberedRosterView(tab));
  const change = (next: RosterView) => {
    setView(next);
    rememberRosterView(tab, next);
  };
  return { view, change };
}

/**
 * Search, filter and sort over the tab's loaded rows (spec agents-roster §7.8): a labelled search
 * landmark, the filters and the sort, all native controls (keyboard and screen readers as usual),
 * and a live count of the agents shown.
 */
export function RosterToolbar({
  tab,
  rows,
  total,
  shown,
  view,
  onChange,
  morePages,
}: {
  readonly tab: AgentRosterTab;
  /** The tab's loaded rows, before the view. */
  readonly rows: readonly AgentRosterRow[];
  /** How many rows the list holds before the search and filters (Proposed on: the proposals). */
  readonly total: number;
  /** How many rows the table shows. */
  readonly shown: number;
  readonly view: RosterView;
  readonly onChange: (view: RosterView) => void;
  /** More pages wait to be loaded: the search covers the loaded ones only. */
  readonly morePages: boolean;
}) {
  return (
    <form
      role="search"
      aria-label="Search and sort agents"
      onSubmit={(e) => e.preventDefault()}
      className="my-3"
    >
      <FormRow className="my-0">
        <Field label="Search">
          <TextInput
            type="search"
            maxLength={200}
            spellCheck={false}
            placeholder="Name, description or owner"
            value={view.query}
            onChange={(e) => onChange({ ...view, query: e.target.value })}
          />
        </Field>
        <Field label="Status">
          <Select
            value={view.status}
            onChange={(e) =>
              onChange({ ...view, status: e.target.value as AgentRosterStatus | "all" })
            }
          >
            <option value="all">Any status</option>
            {statusFilterOptions(rows, tab, view.status).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Sort by">
          <Select
            value={view.sort}
            onChange={(e) => onChange({ ...view, sort: e.target.value as RosterSort })}
          >
            {rosterSorts(tab).map((s) => (
              <option key={s} value={s}>
                {ROSTER_SORT_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
        <span className="flex flex-wrap items-center gap-3 pb-2">
          <Checkbox
            label="Dangerous only"
            checked={view.dangerous}
            onChange={(e) => onChange({ ...view, dangerous: e.target.checked })}
          />
          <Checkbox
            label="Update available only"
            checked={view.updateAvailable}
            onChange={(e) => onChange({ ...view, updateAvailable: e.target.checked })}
          />
        </span>
      </FormRow>
      <p className="mt-2 mb-0 flex flex-wrap items-center gap-2 text-sm text-console-muted">
        <span role="status">
          {shown === total ? `${total} agents` : `${shown} of ${total} agents`}
        </span>
        <ClearRosterView view={view} onChange={onChange} />
        {morePages && (
          <span>Searches the agents loaded so far; Load more to include the rest.</span>
        )}
      </p>
    </form>
  );
}

/**
 * Clears the search and the filters, keeping the sort; shown whenever they hide agents (remembered
 * filters may, on a later visit).
 */
function ClearRosterView({
  view,
  onChange,
}: {
  readonly view: RosterView;
  readonly onChange: (view: RosterView) => void;
}) {
  if (!narrowed(view)) return null;
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={() =>
        onChange({ ...view, query: "", status: "all", dangerous: false, updateAvailable: false })
      }
    >
      Clear search and filters
    </Button>
  );
}
