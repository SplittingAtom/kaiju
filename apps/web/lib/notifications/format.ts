/**
 * Words for a notification. Schedules have no name (KOBE-179), so a notification names its
 * schedule by when it runs ("Every day at 09:00 (Europe/Berlin)"); a schedule deleted since has
 * nothing to show and is called that.
 */
import type { ScheduleRecurrence } from "@kaiju/protocol";
import type { KaijuNotification } from "./api";
import { describeRecurrence } from "../schedules/format";
import { visibleLine } from "../security/visible";
import { pausedByLabel } from "../schedules/paused-by";
import { roleLabel } from "../teams";
import { memoryNotificationLabel, memoryNotificationTitle } from "./memory";

export interface ScheduleWhen {
  readonly recurrence: ScheduleRecurrence;
  readonly tz: string;
}

function skipped(count: number): string {
  return count === 1 ? "1 action was skipped" : `${count} actions were skipped`;
}

const skillVersion = (n: KaijuNotification) =>
  `${n.skillName ?? "A catalog skill"}${n.skillSemver ? ` ${n.skillSemver}` : ""}`;

const siteAdmin = (n: KaijuNotification) => `${n.actorName ?? "A site admin"} (site admin)`;
const member = (n: KaijuNotification) => n.subjectName ?? "a member";
const asRole = (n: KaijuNotification) => (n.teamRole ? ` as ${roleLabel(n.teamRole)}` : "");

/** The day of an instant (UTC), as the expiry email says it. */
const day = (iso: string) => iso.slice(0, 10);

/** The day a Workspace pending deletion will be deleted (KOBE-790). */
const deletionDay = (n: KaijuNotification) => (n.deleteAfter ? day(n.deleteAfter) : "a date soon");

/**
 * Git notices (KOBE-819), in the Files panel's words (KOBE-768): a conversion names its project,
 * an expiry its connection and the day the credential expires (or expired, when it had already
 * lapsed as the notice was written).
 */
function gitTitle(n: KaijuNotification): string | null {
  const named = n.projectName === undefined ? undefined : visibleLine(n.projectName);
  const project = named ?? "A project";
  switch (n.kind) {
    case "git.conversion.completed":
      return `${project} is now a Repo`;
    case "git.conversion.failed":
      return `Converting ${named ?? "a project"} to a Repo failed`;
    case "git.connection.token_expiring": {
      const which = n.gitConnectionName
        ? `the git connection ${n.gitConnectionName}`
        : "a git connection";
      if (!n.gitExpiresAt) return `The credential of ${which} expires soon`;
      const lapsed = Date.parse(n.gitExpiresAt) <= Date.parse(n.createdAt);
      return `The credential of ${which} ${lapsed ? "expired" : "expires"} on ${day(n.gitExpiresAt)}`;
    }
    default:
      return null;
  }
}

/** Why a task failed, in short words (KOBE-1024): the connector's own, else from the code. */
function taskReason(n: KaijuNotification): string {
  if (n.taskMessage) return n.taskMessage;
  switch (n.taskFailure) {
    case "not_connected":
      return "the connection to the connector is gone";
    case "resume_failed":
      return "its result could not be posted";
    case "upstream_failed":
      return "Kaiju could not reach the connector";
    default:
      return "the connector reported a failure";
  }
}

/** Connector task notices (KOBE-1024, TK-2): "<Connector> task failed: <reason>" or "expired". */
function taskTitle(n: KaijuNotification): string | null {
  const who = n.connectorName ?? "A connector";
  switch (n.kind) {
    case "mcp.task.failed":
      return `${who} task failed: ${taskReason(n)}`;
    case "mcp.task.expired":
      return `${who} task expired`;
    default:
      return null;
  }
}

/** The Workspace console's Git section, where an admin replaces a credential (KOBE-761). */
export const GIT_SECTION_HREF = "/admin/team/git";

/** Where a git notice sends its reader (KOBE-819): an expiry to the Git section; else none. */
export function gitNotificationLink(
  n: KaijuNotification,
): { readonly href: string; readonly label: string } | null {
  return n.kind === "git.connection.token_expiring"
    ? { href: GIT_SECTION_HREF, label: "Open the Git section" }
    : null;
}

/** The agents roster a notice is about, in words (KOBE-1146, KOBE-1148). */
function rosterWords(n: KaijuNotification): string {
  return n.agentRoster === "site" ? "the Site roster" : "this Workspace's roster";
}

/** An agents roster notice's headline (KOBE-1146, KOBE-1148); null for every other kind. */
function agentRosterTitle(n: KaijuNotification): string | null {
  const who = n.actorName ?? "An admin";
  const agent = n.agentName ?? "an agent";
  const roster = rosterWords(n);
  switch (n.kind) {
    case "agent.roster.proposal_received":
      return `${n.actorName ?? "A member"} proposed ${agent} for ${roster}`;
    case "agent.roster.proposal_approved":
      return `${who} approved your proposal: ${agent} is on ${roster}`;
    case "agent.roster.proposal_declined":
      return `${who} declined your proposal of ${agent} for ${roster}`;
    case "agent.roster.assigned":
      return `${n.actorName ?? "A member"} added your agent ${agent} to ${roster}`;
    case "agent.roster.pinned_behind":
      return `${who} pinned your agent ${agent} to v${n.agentVersion ?? "?"} on ${roster}; your newer versions don't run there`;
    case "agent.roster.suspended":
      return `${who} suspended your agent ${agent} on ${roster}`;
    case "agent.roster.removed":
      return `${who} removed your agent ${agent} from ${roster}`;
    default:
      return null;
  }
}

/**
 * Where an agents roster notice sends its reader: a proposal to the roster's tab of the Agents
 * page (where admins decide it), everything else to the Personal tab (the agent's Reach).
 */
export function agentNotificationLink(
  n: KaijuNotification,
): { readonly href: string; readonly label: string } | null {
  if (!n.kind.startsWith("agent.roster.")) return null;
  const tab =
    n.kind === "agent.roster.proposal_received"
      ? n.agentRoster === "site"
        ? "site"
        : "team"
      : "personal";
  return { href: `/agents?tab=${tab}`, label: "Open Agents" };
}

/**
 * A line under the headline, when the notice has one: why a conversion failed, in the same
 * member-safe words the Convert to repo dialog shows (KOBE-819).
 */
export function notificationDetail(n: KaijuNotification): string | null {
  return n.kind === "git.conversion.failed" ? (n.gitFailureMessage ?? null) : null;
}

/**
 * A connector's input request Kaiju or a rule answered without the member (KOBE-986, EL-1/EL-1b/
 * EL-3): who asked, why nobody was asked, and the answer.
 */
function connectorInputTitle(n: KaijuNotification): string {
  const c = n.connectorName ?? "A connector";
  const done = n.inputAction === "accept" ? "accepted" : "declined";
  switch (n.inputReason) {
    case "unattended":
      return `${c} asked for your input during an unattended run; Kaiju declined it.`;
    case "remembered_approval":
      return `${c} asked you to confirm during an unattended run; your remembered approval accepted it.`;
    case "allow_rule":
      return `${c} asked you to confirm during an unattended run; a team allow rule accepted it.`;
    case "secret_fields":
      return `${c} asked for a password or other secret; Kaiju declined it. Connectors should use their own sign-in, or ask on a page of their own.`;
    case "url_not_allowed":
      return `${c} asked you to open a page Kaiju does not allow; Kaiju declined it.`;
    case "unsupported_request":
      return `${c} asked for input in a form Kaiju cannot show; Kaiju declined it.`;
    case "not_shown":
      return `${c} asked for your input, but Kaiju could not show the request; Kaiju declined it.`;
    case undefined:
      return `${c} asked for your input; Kaiju ${done} it.`;
  }
}

/** The headline: what happened to the run (or the schedule), or to a catalog skill. */
export function notificationTitle(n: KaijuNotification): string {
  const memory = memoryNotificationTitle(n);
  if (memory !== null) return memory;
  const git = gitTitle(n);
  if (git !== null) return git;
  const task = taskTitle(n);
  if (task !== null) return task;
  const agent = agentRosterTitle(n);
  if (agent !== null) return agent;
  switch (n.kind) {
    case "schedule.run.succeeded":
      return "Scheduled run finished";
    case "schedule.run.failed":
      return "Scheduled run failed";
    case "schedule.run.interrupted":
      return "Scheduled run was interrupted";
    case "schedule.run.skipped_actions":
      return `Scheduled run finished; ${skipped(n.skippedCount ?? 0)}`;
    case "schedule.paused":
      // A paused notification always names why (the owner pausing sends none).
      return pausedByLabel(n.pausedBy ?? "deactivation");
    case "skill.deprecated":
      return `${n.skillName ?? "A catalog skill"} was deprecated`;
    case "skill.version.deprecated":
      return `${skillVersion(n)} was deprecated`;
    case "skill.version.withdrawn":
      return `${skillVersion(n)} was withdrawn — choose a version`;
    case "skill.version.revoked":
      return `${skillVersion(n)} was revoked — choose a version`;
    case "skill.version.unrevoked":
      return `${skillVersion(n)} is available again`;
    case "skill.version.site_published":
      return `${n.actorName ?? "A Site admin"} published ${skillVersion(n)} for the Site`;
    case "team.member.added":
      return `${n.actorName ?? "A Site admin"} added you to this team`;
    case "team.site_admin.member_added":
      return `${siteAdmin(n)} added ${member(n)} to this team${asRole(n)}`;
    case "team.site_admin.member_role_changed":
      return `${siteAdmin(n)} changed ${member(n)}'s team role${n.teamRole ? ` to ${roleLabel(n.teamRole)}` : ""}`;
    case "team.site_admin.member_removed":
      return `${siteAdmin(n)} removed ${member(n)} from this team`;
    case "team.site_admin.member_taken_over":
      return `${siteAdmin(n)} took over ${member(n)}'s membership from the identity provider`;
    case "team.deletion.scheduled":
      return `${siteAdmin(n)} scheduled this workspace for deletion on ${deletionDay(n)}. Download your export before then.`;
    case "team.deletion.reminder_week":
      return `This workspace will be deleted in 7 days, on ${deletionDay(n)}. Download your export before then.`;
    case "team.deletion.reminder_day":
      return `This workspace will be deleted tomorrow, ${deletionDay(n)}. Download your export now.`;
    case "team.deletion_cancelled":
      return `${siteAdmin(n)} cancelled the deletion of this workspace; it is active again.`;
    case "connector.input.answered":
      return connectorInputTitle(n);
    case "skill.member_add.blocked":
      return `A Team admin blocked ${n.skillName ?? "a catalog skill"} in this team; your Add for me was removed`;
    default:
      return "Notification";
  }
}

/** What the notification is about: its schedule, or the catalog skill (KOBE-338). */
export function notificationLabel(
  n: KaijuNotification,
  known: ReadonlyMap<string, ScheduleWhen> | null,
): string {
  if (n.kind.startsWith("skill.")) return `Catalog skill ${n.skillName ?? ""}`.trim();
  if (n.kind.startsWith("team.deletion")) return "Workspace deletion";
  if (n.kind.startsWith("team.")) return "Team membership";
  if (n.kind.startsWith("memory.")) return memoryNotificationLabel(n);
  if (n.kind.startsWith("mcp.task.")) return `Connector ${n.connectorName ?? ""}`.trim();
  if (n.kind.startsWith("agent.roster.")) return `Agent ${n.agentName ?? ""}`.trim();
  if (n.kind.startsWith("git.conversion.")) return `Repo ${n.gitRepository ?? ""}`.trim();
  if (n.kind === "connector.input.answered") {
    return `Connector ${n.connectorName ?? ""}`.trim();
  }
  if (n.kind.startsWith("git.")) return `Git connection ${n.gitConnectionName ?? ""}`.trim();
  return n.scheduleId === null
    ? "A schedule that no longer exists"
    : scheduleLabel(n.scheduleId, known);
}

/**
 * Which schedule: its recurrence and zone, or a placeholder when it is not among `known` (null:
 * the caller's schedules could not be loaded, so nothing is known about it either way).
 */
export function scheduleLabel(
  scheduleId: string,
  known: ReadonlyMap<string, ScheduleWhen> | null,
): string {
  if (known === null) return "One of your schedules";
  const s = known.get(scheduleId);
  return s ? `${describeRecurrence(s.recurrence)} (${s.tz})` : "A schedule that no longer exists";
}
