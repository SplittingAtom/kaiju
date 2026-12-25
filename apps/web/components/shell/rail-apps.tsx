"use client";

import { useCallback, useContext, useEffect, useState } from "react";
import {
  MY_CONNECTOR_KEYS,
  listRailApps,
  type RailApp,
  type RailApps,
} from "../../lib/apps/app-cards";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { InlineLink } from "./text-links";
import styles from "./workspace-rail.module.css";

/**
 * The member's apps for the Workspace Rail (KOBE-1129, WR-4; KOBE-440 and KOBE-460 before): the
 * apps a Site admin placed in the rail each get a section (`rail-pickers.tsx`); other apps have
 * no manual launcher (KOBE-975): they open when the agent calls their tool. An app missing only
 * the member's own key still shows "Add your key", linking to My connectors.
 */
/** The member's apps as read, and whether that read failed (it then shows none). */
export interface RailAppsState extends RailApps {
  readonly failed: boolean;
  /** Reads the list again (a picker found its app no longer live, KOBE-460). */
  refresh(): void;
}

/** The member's apps, read when the rail mounts, when the team changes and on `refresh`. */
export function useRailApps(): RailAppsState | null {
  const session = useContext(ChatSessionContext);
  const teamId = session?.teamId;
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  const [apps, setApps] = useState<{ teamId: string; value: RailAppsState } | null>(null);
  useEffect(() => {
    if (teamId === undefined) return undefined;
    let alive = true;
    void listRailApps(teamId).then(
      (res) => {
        // Apps are a nicety: a failed read shows none (and settles, so the rail never waits).
        if (alive) setApps({ teamId, value: normalized(res.ok ? res.data : null, refresh) });
      },
      () => {
        if (alive) setApps({ teamId, value: normalized(null, refresh) });
      },
    );
    return () => {
      alive = false;
    };
  }, [teamId, reads, refresh]);
  return apps !== null && apps.teamId === teamId ? apps.value : null;
}

function normalized(data: Partial<RailApps> | null, refresh: () => void): RailAppsState {
  return {
    apps: Array.isArray(data?.apps) ? data.apps : [],
    needsKey: Array.isArray(data?.needsKey) ? data.needsKey : [],
    failed: data === null,
    refresh,
  };
}

export function hasRailApps(apps: RailApps | null): apps is RailApps {
  return apps !== null && (apps.apps.length > 0 || apps.needsKey.length > 0);
}

/** The apps placed in the rail (KOBE-531): one Workspace Rail section each, in order. */
export function railPickers(apps: RailApps | null): readonly RailApp[] {
  return apps?.apps.filter((a) => a.placement === "rail") ?? [];
}

/** "Add your key" for each app that misses only the member's own key (unchanged, WR-4). */
export function RailKeyHints({ apps }: { readonly apps: RailApps | null }) {
  if (apps === null || apps.needsKey.length === 0) return null;
  return (
    <ul className={styles.appsList} data-kaiju-rail-key-hints>
      {apps.needsKey.map((hint) => (
        <li key={`${hint.connectorId}:${hint.title}`} className={styles.appHint}>
          <span>
            <InlineLink href={MY_CONNECTOR_KEYS}>Add your key</InlineLink> to use {hint.title} from{" "}
            {hint.connectorName}.
          </span>
        </li>
      ))}
    </ul>
  );
}
