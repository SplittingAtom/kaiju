/**
 * The caller's notifications: scheduled runs, skill, team, memory, git and agents roster notices (`/v1/notifications`, KOBE-179; contract KOBE-176).
 * Responses arrive camelized; request bodies use the route's snake_case. Every call sends
 * `X-Kaiju-Team`: notifications belong to the active team.
 */
import type {
  ConnectorTaskFailure,
  ElicitationReason,
  NotificationKind,
  SchedulePausedBy,
} from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";

export interface KaijuNotification {
  readonly notificationId: string;
  readonly kind: NotificationKind;
  /** Null for `skill.member_add.blocked`, which names a catalog skill instead (KOBE-338). */
  readonly scheduleId: string | null;
  /** Null for `schedule.paused` and `skill.member_add.blocked`. */
  readonly threadId: string | null;
  readonly runId: string | null;
  readonly skippedCount?: number | undefined;
  readonly pausedBy?: SchedulePausedBy | undefined;
  readonly skillId?: string | undefined;
  readonly skillName?: string | undefined;
  /** The retired version (`skill.version.*`, KOBE-340). */
  readonly skillSemver?: string | undefined;
  /** `skill.version.site_published`: the Site admin who published it (KOBE-495). */
  readonly actorName?: string | undefined;
  /** `team.site_admin.*`: the member and their team role (KOBE-638 review M1). */
  readonly subjectName?: string | undefined;
  readonly teamRole?: "team_admin" | "contributor" | "member" | undefined;
  /** Memory kinds (KOBE-645): see `memoryNotificationFields` in @kaiju/protocol. */
  readonly memoryScope?: "team" | "site" | undefined;
  readonly memoryObjectId?: string | undefined;
  readonly relatedKind?: NotificationKind | undefined;
  readonly itemCount?: number | undefined;
  readonly projectId?: string | undefined;
  /** `git.conversion.*` (KOBE-819): the attempt, its project's name and the repository. */
  readonly gitConversionId?: string | undefined;
  readonly projectName?: string | undefined;
  readonly gitRepository?: string | undefined;
  /** `git.conversion.failed`: the failure code and the member-safe reason the dialog shows. */
  readonly gitFailure?: string | undefined;
  readonly gitFailureMessage?: string | undefined;
  /** `git.connection.token_expiring` (KOBE-819): the connection and when its credential expires. */
  readonly gitConnectionId?: string | undefined;
  readonly gitConnectionName?: string | undefined;
  readonly gitExpiresAt?: string | undefined;
  /**
   * `connector.input.answered` (KOBE-986): the connector (`connectorName`, below), Pi's tool name, the kind of request
   * (`confirm` = a form without fields), how Kaiju or a rule answered it and why.
   */
  readonly tool?: string | undefined;
  readonly inputMode?: "form" | "confirm" | "url" | undefined;
  readonly inputAction?: "accept" | "decline" | undefined;
  readonly inputReason?: ElicitationReason | undefined;
  /** `mcp.task.*` (KOBE-1024): the connector, the stored failure code and its short words. */
  readonly connectorTaskId?: string | undefined;
  readonly connectorName?: string | undefined;
  readonly taskFailure?: ConnectorTaskFailure | undefined;
  readonly taskMessage?: string | undefined;
  /** `team.deletion.*` (KOBE-790): when the Workspace will be deleted. */
  readonly deleteAfter?: string | undefined;
  /**
   * `agent.roster.*` (KOBE-1146, KOBE-1148): the agent, its name, the roster (`team`: this
   * Workspace's) and, on `pinned_behind`, the version it is pinned to.
   */
  readonly agentId?: string | undefined;
  readonly agentName?: string | undefined;
  readonly agentRoster?: "team" | "site" | undefined;
  readonly agentVersion?: number | undefined;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export interface NotificationPage {
  readonly notifications: readonly KaijuNotification[];
  /** All the caller's unread notifications in the team, not just this page. */
  readonly unreadCount: number;
  readonly nextCursor: string | null;
}

export interface MarkReadResult {
  readonly updated: number;
  readonly unreadCount: number;
}

export interface ListOptions {
  readonly unread?: boolean;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface NotificationsApi {
  list(options?: ListOptions): Promise<ApiResult<NotificationPage>>;
  markRead(ids: readonly string[]): Promise<ApiResult<MarkReadResult>>;
  markAllRead(): Promise<ApiResult<MarkReadResult>>;
}

export function createNotificationsApi(teamId: string, fetchFn?: typeof fetch): NotificationsApi {
  const base = { teamId, fetchFn };
  const read = (json: unknown) =>
    apiRequest<MarkReadResult>("/v1/notifications/read", { ...base, method: "POST", json });
  return {
    list: ({ unread = false, limit, cursor } = {}) => {
      const q = new URLSearchParams({ unread: String(unread) });
      if (limit !== undefined) q.set("limit", String(limit));
      if (cursor) q.set("cursor", cursor);
      return apiRequest(`/v1/notifications?${q.toString()}`, base);
    },
    markRead: (ids) => read({ notification_ids: ids }),
    markAllRead: () => read({ all: true }),
  };
}
