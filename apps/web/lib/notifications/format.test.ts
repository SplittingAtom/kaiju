import { describe, expect, it } from "vitest";
import type { KaijuNotification } from "./api";
import {
  agentNotificationLink,
  notificationDetail,
  notificationLabel,
  notificationTitle,
  scheduleLabel,
} from "./format";

const base: KaijuNotification = {
  notificationId: "n",
  kind: "schedule.run.succeeded",
  scheduleId: "s1",
  threadId: "t",
  runId: "r",
  readAt: null,
  createdAt: "2026-10-11T08:00:00Z",
};

describe("notification words (KOBE-181)", () => {
  it.each([
    ["schedule.run.succeeded", {}, "Scheduled run finished"],
    ["schedule.run.failed", {}, "Scheduled run failed"],
    ["schedule.run.interrupted", {}, "Scheduled run was interrupted"],
    [
      "schedule.run.skipped_actions",
      { skippedCount: 1 },
      "Scheduled run finished; 1 action was skipped",
    ],
    [
      "schedule.run.skipped_actions",
      { skippedCount: 3 },
      "Scheduled run finished; 3 actions were skipped",
    ],
    ["schedule.paused", { pausedBy: "team_admin" }, "Paused by a team admin"],
    ["schedule.paused", { pausedBy: "deactivation" }, "Paused: owner deactivated or removed"],
  ] as const)("%s %o → %s", (kind, extra, words) => {
    expect(notificationTitle({ ...base, kind, ...extra })).toBe(words);
  });

  it("says a Team admin's block removed the member's add (KOBE-338)", () => {
    const blocked = {
      ...base,
      kind: "skill.member_add.blocked",
      scheduleId: null,
      threadId: null,
      runId: null,
      skillId: "k1",
      skillName: "sales-report",
    } as const;
    expect(notificationTitle(blocked)).toBe(
      "A Team admin blocked sales-report in this team; your Add for me was removed",
    );
    expect(notificationLabel(blocked, null)).toBe("Catalog skill sales-report");
    expect(notificationLabel(base, null)).toBe("One of your schedules");
  });

  it("says which Site admin added the user to the team (KOBE-638)", () => {
    const added = {
      ...base,
      kind: "team.member.added",
      scheduleId: null,
      threadId: null,
      runId: null,
      actorName: "Ada Admin",
    } as const;
    expect(notificationTitle(added)).toBe("Ada Admin added you to this team");
    expect(notificationLabel(added, null)).toBe("Team membership");
  });

  it("tells members when their workspace will be deleted (KOBE-790)", () => {
    const notice = {
      ...base,
      scheduleId: null,
      threadId: null,
      runId: null,
      actorName: "Ada",
      deleteAfter: "2026-12-29T10:00:00.000Z",
    } as const;
    expect(notificationTitle({ ...notice, kind: "team.deletion.scheduled" })).toBe(
      "Ada (site admin) scheduled this workspace for deletion on 2026-12-29. Download your export before then.",
    );
    expect(notificationTitle({ ...notice, kind: "team.deletion.reminder_week" })).toBe(
      "This workspace will be deleted in 7 days, on 2026-12-29. Download your export before then.",
    );
    expect(notificationTitle({ ...notice, kind: "team.deletion.reminder_day" })).toBe(
      "This workspace will be deleted tomorrow, 2026-12-29. Download your export now.",
    );
    expect(notificationLabel({ ...notice, kind: "team.deletion.reminder_day" }, null)).toBe(
      "Workspace deletion",
    );
  });

  it("tells members when a site admin cancelled the deletion (KOBE-862)", () => {
    const notice = {
      ...base,
      scheduleId: null,
      threadId: null,
      runId: null,
      actorName: "Ada",
      kind: "team.deletion_cancelled",
    } as const;
    expect(notificationTitle(notice)).toBe(
      "Ada (site admin) cancelled the deletion of this workspace; it is active again.",
    );
    expect(notificationLabel(notice, null)).toBe("Workspace deletion");
  });

  it("tells team admins what a site admin changed (KOBE-638 review M1)", () => {
    const told = {
      ...base,
      scheduleId: null,
      threadId: null,
      runId: null,
      actorName: "Ada",
      subjectName: "Bob",
    } as const;
    expect(
      notificationTitle({ ...told, kind: "team.site_admin.member_added", teamRole: "member" }),
    ).toBe("Ada (site admin) added Bob to this team as Member");
    expect(
      notificationTitle({
        ...told,
        kind: "team.site_admin.member_role_changed",
        teamRole: "team_admin",
      }),
    ).toBe("Ada (site admin) changed Bob's team role to Team admin");
    expect(notificationTitle({ ...told, kind: "team.site_admin.member_removed" })).toBe(
      "Ada (site admin) removed Bob from this team",
    );
    expect(notificationLabel({ ...told, kind: "team.site_admin.member_removed" }, null)).toBe(
      "Team membership",
    );
  });

  it("names a schedule by its recurrence and zone, or says it is gone", () => {
    const known = new Map([
      ["s1", { recurrence: { kind: "daily", at: "09:00" }, tz: "Europe/Berlin" }],
    ] as const);
    expect(scheduleLabel("s1", known)).toBe("Every day at 09:00 (Europe/Berlin)");
    expect(scheduleLabel("s2", known)).toBe("A schedule that no longer exists");
    expect(scheduleLabel("s1", null)).toBe("One of your schedules");
  });

  describe("git notifications (KOBE-819)", () => {
    const git = { ...base, scheduleId: null, threadId: null, runId: null } as const;
    const conversion = {
      ...git,
      gitConversionId: "c1",
      projectId: "p1",
      projectName: "Sales analysis",
      gitRepository: "acme/sales-analysis",
    } as const;
    it("says a conversion finished or failed, naming the project and the Repo", () => {
      const done = { ...conversion, kind: "git.conversion.completed" } as const;
      expect(notificationTitle(done)).toBe("Sales analysis is now a Repo");
      expect(notificationLabel(done, null)).toBe("Repo acme/sales-analysis");
      expect(notificationDetail(done)).toBeNull();
      const failed = {
        ...conversion,
        kind: "git.conversion.failed",
        gitFailure: "repository_exists",
        gitFailureMessage: "A repository with that name already exists in the organization.",
      } as const;
      expect(notificationTitle(failed)).toBe("Converting Sales analysis to a Repo failed");
      expect(notificationDetail(failed)).toBe(
        "A repository with that name already exists in the organization.",
      );
      expect(notificationTitle({ ...done, projectName: undefined })).toBe(
        "A project is now a Repo",
      );
    });
    it("says when a connection's credential expires, or that it expired", () => {
      const soon = {
        ...git,
        kind: "git.connection.token_expiring",
        gitConnectionId: "g1",
        gitConnectionName: "Acme on GitHub",
        gitExpiresAt: "2026-10-20T00:00:00Z",
        createdAt: "2026-10-11T08:00:00Z",
      } as const;
      expect(notificationTitle(soon)).toBe(
        "The credential of the git connection Acme on GitHub expires on 2026-10-20",
      );
      expect(notificationLabel(soon, null)).toBe("Git connection Acme on GitHub");
      expect(notificationTitle({ ...soon, gitExpiresAt: "2026-10-10T00:00:00Z" })).toBe(
        "The credential of the git connection Acme on GitHub expired on 2026-10-10",
      );
      expect(notificationTitle({ ...soon, gitConnectionName: undefined })).toBe(
        "The credential of a git connection expires on 2026-10-20",
      );
    });
  });
});

describe("connector input requests (KOBE-986)", () => {
  const input = (extra: Partial<KaijuNotification>): KaijuNotification => ({
    ...base,
    kind: "connector.input.answered",
    scheduleId: null,
    connectorName: "jira",
    tool: "mcp__jira__create_issue",
    inputMode: "form",
    inputAction: "decline",
    ...extra,
  });

  it.each([
    [
      { inputReason: "unattended" },
      "jira asked for your input during an unattended run; Kaiju declined it.",
    ],
    [
      { inputMode: "confirm", inputAction: "accept", inputReason: "remembered_approval" },
      "jira asked you to confirm during an unattended run; your remembered approval accepted it.",
    ],
    [
      { inputMode: "confirm", inputAction: "accept", inputReason: "allow_rule" },
      "jira asked you to confirm during an unattended run; a team allow rule accepted it.",
    ],
    [
      { inputReason: "secret_fields" },
      "jira asked for a password or other secret; Kaiju declined it. Connectors should use their own sign-in, or ask on a page of their own.",
    ],
  ] as const)("%o → %s", (extra, words) => {
    expect(notificationTitle(input(extra))).toBe(words);
  });

  it("names the connector and links to its conversation", () => {
    const n = input({ inputReason: "unattended" });
    expect(notificationLabel(n, null)).toBe("Connector jira");
    expect(n.threadId).toBe("t");
  });
});

describe("connector task notices (KOBE-1024)", () => {
  const task: KaijuNotification = {
    ...base,
    kind: "mcp.task.failed",
    scheduleId: null,
    runId: null,
    connectorTaskId: "ct",
    connectorName: "Jira",
  };

  it("says a failed task failed, with the connector's words or a plain reason", () => {
    expect(
      notificationTitle({ ...task, taskFailure: "task_failed", taskMessage: "Quota hit" }),
    ).toBe("Jira task failed: Quota hit");
    expect(notificationTitle({ ...task, taskFailure: "not_connected" })).toBe(
      "Jira task failed: the connection to the connector is gone",
    );
    expect(notificationTitle({ ...task, taskFailure: "upstream_failed" })).toBe(
      "Jira task failed: Kaiju could not reach the connector",
    );
  });

  it("says an expired task expired, and names the connector in the label", () => {
    const expired = { ...task, kind: "mcp.task.expired", taskFailure: "expired" } as const;
    expect(notificationTitle(expired)).toBe("Jira task expired");
    expect(notificationLabel(expired, null)).toBe("Connector Jira");
  });
});

describe("agents roster notices (KOBE-1146, KOBE-1148)", () => {
  const roster: KaijuNotification = {
    ...base,
    kind: "agent.roster.removed",
    scheduleId: null,
    threadId: null,
    runId: null,
    agentId: "a1",
    agentName: "Ledger",
    agentRoster: "team",
    actorName: "Ada",
  };

  it.each([
    ["agent.roster.proposal_received", {}, "Ada proposed Ledger for this Workspace's roster"],
    [
      "agent.roster.proposal_approved",
      { agentRoster: "site" },
      "Ada approved your proposal: Ledger is on the Site roster",
    ],
    [
      "agent.roster.proposal_declined",
      {},
      "Ada declined your proposal of Ledger for this Workspace's roster",
    ],
    ["agent.roster.assigned", {}, "Ada added your agent Ledger to this Workspace's roster"],
    [
      "agent.roster.pinned_behind",
      { agentVersion: 2 },
      "Ada pinned your agent Ledger to v2 on this Workspace's roster; your newer versions don't run there",
    ],
    [
      "agent.roster.suspended",
      { agentRoster: "site" },
      "Ada suspended your agent Ledger on the Site roster",
    ],
    ["agent.roster.removed", {}, "Ada removed your agent Ledger from this Workspace's roster"],
  ] as const)("%s %o → %s", (kind, extra, words) => {
    expect(notificationTitle({ ...roster, kind, ...extra })).toBe(words);
  });

  it("names the agent in the label and links to the Agents page", () => {
    expect(notificationLabel(roster, null)).toBe("Agent Ledger");
    expect(agentNotificationLink(roster)).toEqual({
      href: "/agents?tab=personal",
      label: "Open Agents",
    });
    const proposal = { ...roster, kind: "agent.roster.proposal_received" } as const;
    expect(agentNotificationLink(proposal)?.href).toBe("/agents?tab=team");
    expect(agentNotificationLink({ ...proposal, agentRoster: "site" })?.href).toBe(
      "/agents?tab=site",
    );
    expect(agentNotificationLink(base)).toBeNull();
  });
});
