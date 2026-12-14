"use client";

import { useState, type FormEvent, type RefObject } from "react";
import {
  AUDIT_ACTION_PATTERN,
  AUDIT_CATEGORIES,
  AUDIT_SEARCH_MAX,
  type AuditCategory,
} from "../../../lib/admin/api/site/audit";
import { Button, Field, FormRow, Select, TextInput } from "../../ui/console";
import { isoToLocal, localToIso, viewerTimeZone } from "./local-time";
import {
  cleanSearch,
  TIME_RANGE_LABELS,
  TIME_RANGES,
  type TimeRange,
  type ViewState,
} from "./view-state";

export interface FilterOption {
  readonly id: string;
  readonly label: string;
}

interface Draft {
  readonly q: string;
  readonly action: string;
  readonly category: string;
  readonly actorId: string;
  readonly teamId: string;
  readonly range: TimeRange;
  readonly since: string;
  readonly until: string;
}

const draftOf = (view: ViewState): Draft => ({
  q: view.q ?? "",
  action: view.action ?? "",
  category: view.category ?? "",
  actorId: view.actorId ?? "",
  teamId: view.teamId ?? "",
  range: view.range,
  since: isoToLocal(view.since),
  until: isoToLocal(view.until),
});

type Errors = Partial<Record<"q" | "action" | "until", string>>;

function validate(draft: Draft): Errors {
  const errors: Errors = {};
  if (draft.q.trim() !== "" && cleanSearch(draft.q) === undefined) {
    errors.q = `Search for at most ${AUDIT_SEARCH_MAX} characters, on one line.`;
  }
  const action = draft.action.trim();
  if (action !== "" && !AUDIT_ACTION_PATTERN.test(action)) {
    errors.action = "Enter an action name such as sandbox.runtime_tampered.";
  }
  if (draft.range === "custom") {
    const since = localToIso(draft.since);
    const until = localToIso(draft.until, { endOfMinute: true });
    if (since && until && since > until) errors.until = "Choose a time after the start.";
  }
  return errors;
}

function viewOf(draft: Draft, teamFilter: boolean): ViewState {
  const q = cleanSearch(draft.q);
  const action = draft.action.trim();
  const since = draft.range === "custom" ? localToIso(draft.since) : undefined;
  const until =
    draft.range === "custom" ? localToIso(draft.until, { endOfMinute: true }) : undefined;
  return {
    range: draft.range === "custom" && !since && !until ? "all" : draft.range,
    ...(q ? { q } : {}),
    ...(action ? { action } : {}),
    ...(draft.category ? { category: draft.category as AuditCategory } : {}),
    ...(draft.actorId ? { actorId: draft.actorId } : {}),
    ...(teamFilter && draft.teamId ? { teamId: draft.teamId } : {}),
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
  };
}

/**
 * The viewer's filter bar (KOBE-972): search, a time preset (or a custom From and To), category,
 * exact action, actor and, on the Site log, Workspace. Applied together (Enter or Apply); the
 * server filters, nothing is filtered in the browser. The page remounts it (keyed by the view)
 * when a chip or a click-to-filter changes the view, so the fields always show what is applied.
 */
export function LogFilters({
  view,
  actors,
  teams,
  busy,
  searchRef,
  onApply,
}: {
  readonly view: ViewState;
  readonly actors: readonly FilterOption[];
  /** Workspaces for the Site log's Workspace filter; null hides it (a Workspace's own view). */
  readonly teams: readonly FilterOption[] | null;
  readonly busy: boolean;
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly onApply: (view: ViewState) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(view));
  const [errors, setErrors] = useState<Errors>({});
  const set = (key: keyof Draft) => (e: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = validate(draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onApply(viewOf(draft, teams !== null));
  }

  // An actor named in the view but not in the list (deactivated, or from a link) stays choosable.
  const actorOptions =
    draft.actorId && !actors.some((a) => a.id === draft.actorId)
      ? [...actors, { id: draft.actorId, label: draft.actorId }]
      : actors;
  const teamOptions =
    teams && draft.teamId && !teams.some((t) => t.id === draft.teamId)
      ? [...teams, { id: draft.teamId, label: draft.teamId }]
      : teams;

  return (
    <form aria-label="Filter the audit log" onSubmit={submit} noValidate role="search">
      <FormRow>
        <Field label="Search" error={errors.q} className="w-64">
          <TextInput
            ref={searchRef}
            type="search"
            name="q"
            value={draft.q}
            onChange={set("q")}
            maxLength={AUDIT_SEARCH_MAX}
            placeholder="Actions and details  ( / )"
            aria-keyshortcuts="/"
          />
        </Field>
        <Field label="Time" className="w-44">
          <Select name="range" value={draft.range} onChange={set("range")}>
            {TIME_RANGES.map((r) => (
              <option key={r} value={r}>
                {TIME_RANGE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Category" className="w-40">
          <Select name="category" value={draft.category} onChange={set("category")}>
            <option value="">Any category</option>
            {AUDIT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Action" error={errors.action} className="w-56">
          <TextInput
            name="action"
            value={draft.action}
            onChange={set("action")}
            placeholder="sandbox.runtime_tampered"
          />
        </Field>
        <Field label="Actor" className="w-48">
          <Select name="actorId" value={draft.actorId} onChange={set("actorId")}>
            <option value="">Anyone</option>
            {actorOptions.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </Select>
        </Field>
        {teamOptions && (
          <Field label="Workspace" className="w-44">
            <Select name="teamId" value={draft.teamId} onChange={set("teamId")}>
              <option value="">Any, or the Site</option>
              {teamOptions.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy}>
            Apply
          </Button>
          <Button
            onClick={() => {
              setErrors({});
              onApply({ range: "all" });
            }}
            disabled={busy}
          >
            Clear
          </Button>
        </div>
      </FormRow>
      {draft.range === "custom" && (
        <FormRow>
          <Field label="From" hint={`In ${viewerTimeZone()}.`} className="w-56">
            <TextInput
              type="datetime-local"
              name="since"
              value={draft.since}
              onChange={set("since")}
            />
          </Field>
          <Field label="To" hint="Includes the whole minute." error={errors.until} className="w-56">
            <TextInput
              type="datetime-local"
              name="until"
              value={draft.until}
              onChange={set("until")}
            />
          </Field>
        </FormRow>
      )}
    </form>
  );
}
