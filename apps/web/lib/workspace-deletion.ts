/**
 * Workspace deletion in the web (KOBE-791, spec delete-workspace §5.3, §5.4, §5.15): the Site
 * console's state labels, filter and blocker texts, and the event that tells the chat and the
 * Team console that their Workspace turned read-only. The server decides everything.
 */
import type { DeletionBlocker, WorkspaceState } from "./admin/api/site/team-deletion";

/** Fired when the server answered 409 `workspace_pending_deletion`: the active team is re-read. */
export const WORKSPACE_STATE_EVENT = "kaiju:workspace-state";

/** The refusal's code (one code for every state that is not active). */
export const WORKSPACE_PENDING_DELETION = "workspace_pending_deletion";

export function announceWorkspaceState(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WORKSPACE_STATE_EVENT));
}

/** A deletion date as people read it ("29 Dec 2026"). */
export function deletionDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** A deletion date and time, where the hour matters (a shortened grace on a test site). */
export function deletionDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

interface TeamStateFields {
  readonly state?: WorkspaceState | undefined;
  readonly deletionRequested?: boolean | undefined;
  readonly deleteAfter?: string | null | undefined;
  readonly deletionStep?: string | null | undefined;
}

/** The Teams state column: Active, Deletion requested, Pending deletion until <date>, … */
export function teamStateLabel(team: TeamStateFields): string {
  switch (team.state ?? "active") {
    case "active":
      return team.deletionRequested ? "Deletion requested" : "Active";
    case "pending_deletion":
      return team.deleteAfter
        ? `Pending deletion until ${deletionDate(team.deleteAfter)}`
        : "Pending deletion";
    case "deleting":
      return team.deletionStep ? `Deleting (${team.deletionStep})` : "Deleting";
    case "deleted":
      return "Deleted";
  }
}

export type TeamFilter = "current" | "pending" | "deleted";

export const TEAM_FILTER_LABELS: Readonly<Record<TeamFilter, string>> = {
  current: "Current",
  pending: "Deletion requested or pending",
  deleted: "Deleted",
};

/** Deleted Workspaces are listed only under the Deleted filter (§5.14). */
export function matchesTeamFilter(team: TeamStateFields, filter: TeamFilter): boolean {
  const state = team.state ?? "active";
  switch (filter) {
    case "current":
      return state !== "deleted";
    case "pending":
      return (
        state === "pending_deletion" || (state === "active" && team.deletionRequested === true)
      );
    case "deleted":
      return state === "deleted";
  }
}

/** What stands in the way, and where it is resolved (§5.3: each blocker with a link). */
export const BLOCKERS: Readonly<
  Record<DeletionBlocker, { readonly text: string; readonly href: string; readonly link: string }>
> = {
  legal_hold: {
    text: "A legal hold covers this workspace (on the workspace, a member in it, or the whole site). It must be released first.",
    href: "/admin/site/legal-hold",
    link: "Open Legal hold",
  },
  last_workspace: {
    text: "This is the last workspace of the site. The last workspace cannot be deleted.",
    href: "/admin/site/teams",
    link: "See all teams",
  },
  registry_team: {
    text: "This is the Registry team, which reviews skills for the site. It cannot be deleted.",
    href: "/admin/site/skill-registry",
    link: "Open Skill registry",
  },
};

export const RULE_LABELS = {
  two_admins: "Two site admins",
  owner_only: "Site owner only",
} as const;
