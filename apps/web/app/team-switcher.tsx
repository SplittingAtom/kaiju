"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ACTIVE_TEAM_EVENT,
  LAST_TEAM_KEY,
  fetchMyTeams,
  roleLabel,
  setActiveTeam,
  teamToActivate,
  type MyTeams,
} from "../lib/teams";
import { openWorkspace } from "../lib/shell/workspace-switch";
import { barMenuProps } from "../components/shell/bar-menu";

function remember(teamId: string): void {
  try {
    localStorage.setItem(LAST_TEAM_KEY, teamId);
  } catch {
    // Storage blocked: the server still holds the active team for this session.
  }
}

function remembered(): string | null {
  try {
    return localStorage.getItem(LAST_TEAM_KEY);
  } catch {
    return null;
  }
}

/**
 * The caller's teams, any load error, and the switch: sets the active team, then loads the page
 * again on that Workspace's latest conversation (KOBE-933, `lib/shell/workspace-switch.ts`).
 */
export interface MyTeamsState {
  readonly my: MyTeams | null;
  readonly error: string | null;
  readonly switchTo: (teamId: string) => Promise<void>;
}

/** The member's role in the active team, once their teams are read. */
export const activeRole = ({ my }: MyTeamsState) =>
  my?.teams.find((t) => t.id === my.activeTeamId)?.role ?? null;

/**
 * The caller's teams (spec D9). With `activate`, a session with no active team gets one on load
 * (the remembered team, else the first) and the views waiting for it are told (ACTIVE_TEAM_EVENT).
 * Switching reloads so every team-scoped view refetches under the new team. Activation on load
 * switches away from nothing: an address's `?thread=` stays, and one not in the activated
 * Workspace opens a new conversation with a notice (KOBE-933).
 */
export function useMyTeams(activate: boolean): MyTeamsState {
  const [my, setMy] = useState<MyTeams | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const teams = await fetchMyTeams();
      if (cancelled || teams === null) return;
      const pick = activate ? teamToActivate(teams, remembered()) : null;
      if (pick !== null) {
        await setActiveTeam(pick);
        remember(pick);
        if (!cancelled) setMy({ ...teams, activeTeamId: pick });
        // Views that asked for the active team before this one existed ask again.
        window.dispatchEvent(new Event(ACTIVE_TEAM_EVENT));
      } else if (!cancelled) {
        // Already active (activated by an earlier load, or another tab): remember it all the same,
        // so the last team is the one in use even when that load ended before it was stored.
        if (activate && teams.activeTeamId !== null) remember(teams.activeTeamId);
        setMy(teams);
      }
    })().catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : "Could not load your teams.");
    });
    return () => {
      cancelled = true;
    };
  }, [activate]);

  const switchTo = useCallback(async (teamId: string) => {
    try {
      await setActiveTeam(teamId);
      remember(teamId);
      // KOBE-933: the new Workspace's latest conversation (else a new one), never the old thread.
      await openWorkspace(teamId);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not switch teams.");
    }
  }, []);
  return { my, error, switchTo };
}

/** Class names for a placement of the menu (the rail's top line styles it, KOBE-419). */
export interface TeamMenuClasses {
  readonly nav?: string | undefined;
  readonly summary?: string | undefined;
  readonly name?: string | undefined;
  readonly list?: string | undefined;
}

/**
 * The teams as a disclosure menu: the active one named (with its role) on the summary, each team
 * with its role in the list, the active one marked and disabled.
 */
export function TeamMenu({
  my,
  switchTo,
  classes = {},
}: {
  readonly my: MyTeams;
  readonly switchTo: (teamId: string) => Promise<void>;
  readonly classes?: TeamMenuClasses;
}) {
  const active = my.teams.find((t) => t.id === my.activeTeamId);
  return (
    <nav aria-label="Workspace" className={classes.nav}>
      <details {...barMenuProps}>
        <summary className={classes.summary} title={active?.name}>
          <span className={classes.name}>{active ? active.name : "Choose a workspace"}</span>
          {active && <small> · {roleLabel(active.role)}</small>}
        </summary>
        <TeamList my={my} switchTo={switchTo} className={classes.list} />
      </details>
    </nav>
  );
}

/** Each team with its role; the active one marked and disabled. Picking one switches to it. */
export function TeamList({
  my,
  switchTo,
  className,
  label,
}: {
  readonly my: MyTeams;
  readonly switchTo: (teamId: string) => Promise<void>;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}) {
  return (
    <ul className={className} aria-label={label}>
      {my.teams.map((t) => (
        <li key={t.id}>
          <button
            type="button"
            aria-current={t.id === my.activeTeamId ? "true" : undefined}
            disabled={t.id === my.activeTeamId}
            onClick={() => void switchTo(t.id)}
          >
            {t.name} <small>{roleLabel(t.role)}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A team's initials (the collapsed rail's icon): the first letters of its first two words. */
export function teamInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : words[0]?.[0];
  return (letters ?? "?").toUpperCase();
}

/**
 * The consoles' team switcher (spec D9): lists the user's teams with their role and sets the
 * session's one active team. In the chat it sits on the rail's top line (KOBE-419,
 * `components/shell/rail-team.tsx`), and `TeamActivation` activates a team on load there.
 */
export function TeamSwitcher() {
  const { my, error, switchTo } = useMyTeams(true);
  if (error) return <p role="alert">{error}</p>;
  if (my === null) return null;
  if (my.teams.length === 0) {
    return <p>You are not in any team yet. Ask an admin to add you to one.</p>;
  }
  return <TeamMenu my={my} switchTo={switchTo} />;
}

/**
 * The chat's first load (KOBE-419): with no active team, activates one as the switcher did from
 * the bar, before the rail (which holds the selector now) can render. Shows only an error.
 */
export function TeamActivation() {
  const { error } = useMyTeams(true);
  return error ? <p role="alert">{error}</p> : null;
}
