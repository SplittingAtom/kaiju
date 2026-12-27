"use client";

import { Popover } from "radix-ui";
import { PencilIcon, ShieldIcon, UserIcon, type LucideIcon } from "lucide-react";
import type { TeamRole } from "@kaiju/protocol";
import { TeamList, teamInitials, type MyTeamsState } from "../../app/team-switcher";
import { roleLabel } from "../../lib/teams";
import { chatPortalContainer } from "../ui/chat-portal";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import styles from "./workspace-rail.module.css";

/** The role icons (KOBE-1129, WR-5): one for every role, named by its tooltip. */
export const ROLE_ICONS: Readonly<Record<TeamRole, LucideIcon>> = {
  team_admin: ShieldIcon,
  contributor: PencilIcon,
  member: UserIcon,
};

/**
 * The member's role after the Workspace name (WR-5): an icon for every role, the role's name as
 * its tooltip and accessible name (it replaced the "· Team admin" text).
 */
export function RoleIcon({ role }: { readonly role: TeamRole }) {
  const Icon = ROLE_ICONS[role];
  const name = `Your role: ${roleLabel(role)}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={name} className={styles.roleIcon} data-kaiju-role={role}>
          <Icon aria-hidden className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{roleLabel(role)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The Workspace Rail's Workspace switcher (KOBE-419; Workspaces WS5, KOBE-581): the active workspace's name
 * and the member's role icon (KOBE-1129, WR-5); before WS5 the "team selector" (the bar's top-left switcher): the active team's name,
 * a menu of the member's teams with their roles when they are in more than one (switching sets the
 * active team and reloads), its plain name otherwise. The name truncates, with all of it as the
 * tooltip, so the line's buttons never wrap or clip. The slot clips (KOBE-419 review S1), so the
 * list opens in a popover in the chat portal, like the collapsed rail's (KOBE-538); Escape closes
 * it and returns focus to the name.
 */
export function RailTeam({
  teams,
  teamName,
}: {
  readonly teams: MyTeamsState;
  /** The active team's name from the chat's own read: shown until the teams are listed. */
  readonly teamName: string;
}) {
  const { my, switchTo } = teams;
  if (my !== null && my.teams.length > 1) {
    const active = my.teams.find((t) => t.id === my.activeTeamId);
    return (
      <div className={styles.teamSlot}>
        <nav aria-label="Workspace" className={styles.teamMenu}>
          <Popover.Root>
            <Popover.Trigger
              className={styles.teamSummary}
              title={active?.name}
              aria-label={
                active
                  ? `Workspace: ${active.name}, ${roleLabel(active.role)}. Switch Workspace`
                  : undefined
              }
            >
              <span className={styles.team}>{active ? active.name : "Choose a workspace"}</span>
            </Popover.Trigger>
            <Popover.Portal container={chatPortalContainer()}>
              <Popover.Content
                side="bottom"
                align="start"
                sideOffset={4}
                className={styles.teamPopover}
              >
                <TeamList my={my} switchTo={switchTo} label="Your workspaces" />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </nav>
        {active && <RoleIcon role={active.role} />}
      </div>
    );
  }
  const only = my?.teams.find((t) => t.id === my.activeTeamId);
  return (
    <div className={styles.teamSlot}>
      <div className={styles.teamStatic}>
        <h2 className={styles.team} title={teamName}>
          {teamName}
        </h2>
        {only && <RoleIcon role={only.role} />}
      </div>
    </div>
  );
}

/**
 * The collapsed Workspace Rail's team (KOBE-419 review S2): the team's initials at the top of the icon
 * strip, its name and role as the tooltip and accessible name. With several teams it opens the
 * same list as the selector, in a popover beside the 48 px rail; with one, the tooltip only.
 */
export function RailTeamIcon({
  teams,
  teamName,
}: {
  readonly teams: MyTeamsState;
  readonly teamName: string;
}) {
  const { my, switchTo } = teams;
  const active = my?.teams.find((t) => t.id === my.activeTeamId);
  const name = active?.name ?? teamName;
  if (name === "") return null;
  const label = active ? `Workspace: ${name}, ${roleLabel(active.role)}` : `Workspace: ${name}`;
  const face = teamInitials(name);
  if (my === null || my.teams.length < 2) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span role="img" aria-label={label} tabIndex={0} className={styles.teamIcon}>
            {face}
          </span>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Popover.Root>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger aria-label={label} className={styles.teamIcon}>
            {face}
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
      <Popover.Portal container={chatPortalContainer()}>
        <Popover.Content side="right" align="start" sideOffset={6} className={styles.teamPopover}>
          <TeamList my={my} switchTo={switchTo} label="Your workspaces" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
