"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  applyQuickSetup,
  getQuickSetupColumns,
  getQuickSetupStatus,
  getQuickSetupTeams,
  isSetupModeOff,
  previewQuickSetup,
  type ApplyResult,
  type Columns,
  type PreviewItem,
  type QuickSetupTeam,
} from "../../../lib/skills/quick-setup-api";
import {
  EMPTY_STAGING,
  blockers,
  describeChange,
  stagingReducer,
  toChanges,
  touchesTeam,
  type StagingAction,
} from "../../../lib/skills/quick-setup-staging";

export type Phase = "loading" | "ready" | "off" | "forbidden" | "error";

const PREVIEW_DELAY_MS = 250;

/** QuickSetup's state: access, Workspaces, columns, the staged changes and their preview. */
export function useQuickSetup() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<ApiError | null>(null);
  const [teams, setTeams] = useState<readonly QuickSetupTeam[]>([]);
  const [teamId, setTeamId] = useState("");
  const [columns, setColumns] = useState<Columns | null>(null);
  const [staging, rawDispatch] = useReducer(stagingReducer, EMPTY_STAGING);
  const [previews, setPreviews] = useState<readonly PreviewItem[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [results, setResults] = useState<readonly ApplyResult[] | null>(null);
  const [applying, setApplying] = useState(false);
  const stagingRef = useRef(staging);
  stagingRef.current = staging;

  const fail = useCallback((e: ApiError) => {
    if (isSetupModeOff(e)) setPhase("off");
    else if (e.status === 403) setPhase("forbidden");
    else {
      setError(e);
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    let current = true;
    (async () => {
      const status = await getQuickSetupStatus();
      if (!current) return;
      if (!status.ok) return fail(status.error);
      if (!status.data.on) return setPhase("off");
      const list = await getQuickSetupTeams();
      if (!current) return;
      if (!list.ok) return fail(list.error);
      setTeams(list.data.teams);
      setPhase("ready");
    })().catch(
      () =>
        current &&
        fail({
          status: 0,
          code: "client_error",
          message: "Something went wrong. Reload the page.",
        }),
    );
    return () => {
      current = false;
    };
  }, [fail]);

  const loadColumns = useCallback(async () => {
    const res = await getQuickSetupColumns(teamId || undefined);
    if (res.ok) setColumns(res.data);
    else fail(res.error);
  }, [teamId, fail]);

  useEffect(() => {
    if (phase === "ready") void loadColumns();
  }, [phase, loadColumns]);

  const dispatch = useCallback((action: StagingAction) => {
    const before = stagingRef.current;
    const next = stagingReducer(before, action);
    const changed = next.changes.find((c) => before.changes.find((o) => o.id === c.id) !== c);
    if (action.type === "discard") setAnnouncement("Discarded all staged changes.");
    else if (action.type === "drop") setAnnouncement("Staged change cancelled.");
    else if (changed && ["place", "relocate", "remove"].includes(action.type)) {
      setAnnouncement(describeChange(changed));
    }
    rawDispatch(action);
  }, []);

  // The preview follows the staged changes (not the acknowledgement ticks, which it doesn't need).
  const previewKey = JSON.stringify(
    staging.changes.map((c) => [c.id, c.op, c.ref, c.to, c.access, c.manifest]),
  );
  useEffect(() => {
    if (phase !== "ready" || staging.changes.length === 0) {
      setPreviews([]);
      setPreviewing(false);
      return;
    }
    setPreviewing(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const res = await previewQuickSetup(
        { ...(teamId ? { teamId } : {}), changes: toChanges(stagingRef.current.changes) },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreviewing(false);
      if (res.ok) setPreviews(res.data.changes);
      else fail(res.error);
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // previewKey stands for the staged fields the server needs.
  }, [previewKey, phase, teamId, fail]);

  const problems = useMemo(() => blockers(staging.changes, previews), [staging.changes, previews]);

  const apply = useCallback(async () => {
    setApplying(true);
    const res = await applyQuickSetup({
      ...(teamId ? { teamId } : {}),
      changes: toChanges(stagingRef.current.changes, previews),
    });
    setApplying(false);
    if (res.ok) setResults(res.data.results);
    else fail(res.error);
  }, [teamId, previews, fail]);

  /** After the results were read: drop what applied, keep the rest staged and show the columns as they are now. */
  const finish = useCallback(() => {
    const read = results;
    setResults(null);
    if (read) rawDispatch({ type: "settle", results: read });
    setAnnouncement("The columns are reloaded. Changes that did not apply stay staged.");
    void loadColumns();
  }, [loadColumns, results]);

  return {
    phase,
    error,
    teams,
    teamId,
    setTeamId,
    columns,
    staging,
    dispatch,
    previews,
    previewing,
    problems,
    announcement,
    results,
    applying,
    apply,
    finish,
    usesTeam: touchesTeam(staging.changes),
  };
}
