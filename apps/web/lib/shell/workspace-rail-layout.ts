/**
 * The member's Workspace Rail layout per Workspace (KOBE-1129, WR-3), kept on the server
 * (`GET/PUT /v1/team/workspace-rail`) so it follows them across devices. Loaded once per
 * Workspace; the member's changes are debounced into one PUT of the whole layout, and what is
 * still queued goes out when the page is hidden or the rail unmounts. A failure is logged and
 * never blocks the rail: it keeps the first-visit default and whatever the member does on screen.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api/client";
import { readLayout, sameLayout, type RailLayout } from "./workspace-rail-sections";

export const WORKSPACE_RAIL_PATH = "/v1/team/workspace-rail";
export const LAYOUT_SAVE_DELAY_MS = 600;

type Log = (message: string, detail?: unknown) => void;
const warn: Log = (message, detail) => console.warn(`[kaiju] ${message}`, detail ?? "");

/** The stored layout: null when the member never saved one here, "failed" when unreadable. */
export async function loadRailLayout(
  teamId: string,
  fetchFn?: typeof fetch,
  log: Log = warn,
): Promise<RailLayout | null | "failed"> {
  const res = await apiRequest<{ layout?: unknown }>(WORKSPACE_RAIL_PATH, { teamId, fetchFn });
  if (!res.ok) {
    log("the Workspace Rail layout could not be loaded; using the default", res.error);
    return "failed";
  }
  return readLayout(res.data.layout);
}

export function saveRailLayout(
  teamId: string,
  layout: RailLayout,
  options: { readonly keepalive?: boolean; readonly fetchFn?: typeof fetch | undefined } = {},
  log: Log = warn,
): void {
  void apiRequest<unknown>(WORKSPACE_RAIL_PATH, {
    method: "PUT",
    teamId,
    json: { open: [...layout.open], sizes: { ...layout.sizes } },
    keepalive: options.keepalive,
    fetchFn: options.fetchFn,
  }).then((res) => {
    if (!res.ok) log("the Workspace Rail layout could not be saved", res.error);
  });
}

export interface RailLayoutState {
  /** The member's layout here; null until it has loaded (or failed to: then null too, `stored` false). */
  readonly stored: RailLayout | null;
  /** True once the read answered (or failed). */
  readonly loaded: boolean;
  /** The member changed the layout: shown at once, saved debounced. */
  commit(next: RailLayout): void;
}

/**
 * The layout of `teamId` (undefined: no Workspace yet, nothing loads). Reloads when the
 * Workspace changes; a change made before the read answered wins over the stored one.
 */
export function useRailLayout(teamId: string | undefined, fetchFn?: typeof fetch): RailLayoutState {
  const [state, setState] = useState<{
    readonly teamId: string | undefined;
    readonly stored: RailLayout | null;
    readonly loaded: boolean;
    readonly touched: boolean;
  }>({ teamId, stored: null, loaded: false, touched: false });
  if (state.teamId !== teamId) setState({ teamId, stored: null, loaded: false, touched: false });
  const fetchRef = useRef(fetchFn);
  const pending = useRef<{ teamId: string; layout: RailLayout } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback((keepalive = false) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const queued = pending.current;
    pending.current = null;
    if (queued)
      saveRailLayout(queued.teamId, queued.layout, { keepalive, fetchFn: fetchRef.current });
  }, []);

  useEffect(() => {
    if (teamId === undefined) return undefined;
    let live = true;
    void loadRailLayout(teamId, fetchRef.current).then((got) => {
      if (!live) return;
      setState((s) =>
        s.teamId !== teamId || s.touched
          ? { ...s, loaded: true }
          : { ...s, stored: got === "failed" ? null : got, loaded: true },
      );
    });
    const leave = () => flush(true);
    const hidden = () => {
      if (document.visibilityState === "hidden") leave();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      live = false;
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      flush(true);
    };
  }, [teamId, flush]);

  const commit = useCallback(
    (next: RailLayout) => {
      if (teamId === undefined) return;
      setState((s) =>
        s.stored !== null && sameLayout(s.stored, next) ? s : { ...s, stored: next, touched: true },
      );
      pending.current = { teamId, layout: next };
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => flush(false), LAYOUT_SAVE_DELAY_MS);
    },
    [teamId, flush],
  );

  const current = state.teamId === teamId ? state : { stored: null, loaded: false };
  return { stored: current.stored, loaded: current.loaded, commit };
}
