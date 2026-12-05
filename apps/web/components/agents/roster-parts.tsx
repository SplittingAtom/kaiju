"use client";

import type { AgentRosterRow, AgentRosterTab } from "@kaiju/protocol";
import Link from "next/link";
import { editHref, versionHistoryHref, viewHref } from "../../lib/agents/roster-labels";
import type { BadgeTone } from "../ui/console";

/** Pieces shared by the Agents page's rows and the Site tab's tiles (KOBE-569, KOBE-891). */

export const STATUS_TONE: Readonly<Record<AgentRosterRow["status"], BadgeTone>> = {
  active: "done",
  proposed: "attention",
  not_published: "neutral",
  suspended_here: "attention",
  suspended_site: "attention",
  archived: "neutral",
  unavailable: "failed",
};

export function ownerLabel(row: AgentRosterRow): string {
  if (row.kind === "gallery") return "Kaiju gallery";
  if (row.kind === "team_owned") return row.ownerName ? `${row.ownerName} (team)` : "The team";
  return row.ownerName ?? "—";
}

/**
 * Edit for the owner (or, for team-owned and gallery agents, today's editors), View for anyone
 * else who may read the definition (AR14): read-only definition and versions.
 */
export function OpenLink({
  row,
  tab,
}: {
  readonly row: AgentRosterRow;
  readonly tab: AgentRosterTab;
}) {
  const kind = row.actions.edit ? "Edit" : row.actions.viewDefinition ? "View" : null;
  if (kind === null) return null;
  return (
    <Link href={kind === "Edit" ? editHref(row) : viewHref(row, tab)}>
      {kind}
      <span className="sr-only"> {row.name}</span>
    </Link>
  );
}

/**
 * The version in effect (§6.6), opening the version history: read-only in the View, or the
 * owner's editor for the owner.
 */
export function VersionLink({
  row,
  tab,
  label,
}: {
  readonly row: AgentRosterRow;
  readonly tab: AgentRosterTab;
  readonly label: string;
}) {
  const href = versionHistoryHref(row, tab);
  if (href === null) return <>{label}</>;
  return (
    <Link href={href}>
      {label}
      <span className="sr-only">{` (version history of ${row.name})`}</span>
    </Link>
  );
}
