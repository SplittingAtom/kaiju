"use client";

import { useEffect, useId, useMemo, useState } from "react";
import {
  createNotificationsApi,
  type KaijuNotification,
  type NotificationsApi,
} from "../../lib/notifications/api";
import {
  agentNotificationLink,
  gitNotificationLink,
  notificationDetail,
  notificationLabel,
  notificationTitle,
  type ScheduleWhen,
} from "../../lib/notifications/format";
import { memoryNotificationLink } from "../../lib/notifications/memory";
import {
  UNKNOWN_VIEWER,
  fetchMemoryViewer,
  needsViewer,
  type MemoryViewer,
} from "../../lib/notifications/memory-viewer";
import { catalogHref } from "../skills/catalog-tab";
import { createSchedulesApi } from "../../lib/schedules/api";
import { ErrorNotice } from "../admin/error-notice";
import { DateTime } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { IconAction } from "../shell/icon-action";
import shellStyles from "../shell/shell.module.css";
import { useNotificationList } from "./use-notification-list";
import styles from "./chat.module.css";

/** How often the badge asks for the unread count while the page is open. */
const POLL_MS = 60_000;

/** The unread count for the badge: on mount, every `pollMs`, and when the window regains focus. */
function useUnreadCount(api: NotificationsApi, pollMs: number) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      api.list({ unread: true, limit: 1 }).then(
        (res) => {
          if (current && res.ok) setUnread(res.data.unreadCount);
        },
        () => undefined, // the badge keeps its last count; the list shows errors when opened
      );
    };
    refresh();
    const timer = setInterval(refresh, pollMs);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api, pollMs]);
  return [unread, setUnread] as const;
}

/**
 * Who reads the bell, asked once when a Site proposal notice is listed (its link depends on it,
 * KOBE-404); unknown until then.
 */
function useMemoryViewer(fetchFn: typeof fetch | undefined, wanted: boolean): MemoryViewer {
  const [viewer, setViewer] = useState<MemoryViewer | null>(null);
  const asked = viewer !== null;
  useEffect(() => {
    if (!wanted || asked) return;
    let current = true;
    void fetchMemoryViewer(fetchFn).then((v) => {
      if (current) setViewer(v);
    });
    return () => {
      current = false;
    };
  }, [wanted, asked, fetchFn]);
  return viewer ?? UNKNOWN_VIEWER;
}

function NotificationItem({
  note: n,
  label,
  viewer,
  onOpen,
  onOpenSkill,
  onOpenLink,
  onOpenFiles,
  onMarkRead,
}: {
  readonly note: KaijuNotification;
  readonly label: string;
  readonly viewer: MemoryViewer;
  readonly onOpen: (() => void) | null;
  readonly onOpenSkill: ((href: string) => void) | null;
  readonly onOpenLink: (href: string) => void;
  /** A conversion notice's project in the Files panel (KOBE-819); none without a rail. */
  readonly onOpenFiles: (() => void) | null;
  readonly onMarkRead: () => void;
}) {
  const skillHref = n.skillId ? catalogHref(n.skillId) : null;
  const memoryLink =
    memoryNotificationLink(n, viewer) ?? gitNotificationLink(n) ?? agentNotificationLink(n);
  const title = notificationTitle(n);
  const detail = notificationDetail(n);
  const unread = n.readAt === null;
  return (
    <li className={unread ? styles.noteUnread : styles.note}>
      <p className={styles.noteTitle}>
        {title}
        {unread && <span className={styles.visuallyHidden}> (unread)</span>}
      </p>
      {detail && <p className={styles.hint}>{detail}</p>}
      <p className={styles.hint}>
        {label} · <DateTime value={n.createdAt} />
      </p>
      <p className={styles.noteActions}>
        {onOpenFiles && (
          <button type="button" onClick={onOpenFiles}>
            Show in Files<span className={styles.visuallyHidden}> for {title}</span>
          </button>
        )}
        {skillHref && onOpenSkill && (
          <button type="button" onClick={() => onOpenSkill(skillHref)}>
            Open in the catalog<span className={styles.visuallyHidden}> for {title}</span>
          </button>
        )}
        {memoryLink && (
          <button type="button" onClick={() => onOpenLink(memoryLink.href)}>
            {memoryLink.label}
            <span className={styles.visuallyHidden}> for {title}</span>
          </button>
        )}
        {onOpen && (
          <button type="button" onClick={onOpen}>
            Open conversation<span className={styles.visuallyHidden}> for {title}</span>
          </button>
        )}
        {unread && (
          <button type="button" onClick={onMarkRead}>
            Mark read<span className={styles.visuallyHidden}>: {title}</span>
          </button>
        )}
      </p>
    </li>
  );
}

function NotificationPanel({
  id,
  open,
  refresh,
  api,
  teamId,
  fetchFn,
  onUnread,
  onOpenThread,
  onOpenSkill,
  onOpenLink,
  onOpenFiles,
}: {
  readonly id: string;
  readonly open: boolean;
  /** Bumped on every open: the list is read again, the schedules are not. */
  readonly refresh: number;
  readonly api: NotificationsApi;
  readonly teamId: string;
  readonly fetchFn: typeof fetch | undefined;
  readonly onUnread: (count: number) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenSkill: (href: string) => void;
  readonly onOpenLink: (href: string) => void;
  readonly onOpenFiles: ((projectId: string) => void) | undefined;
}) {
  const schedules = useResource(() => createSchedulesApi(teamId, fetchFn).list());
  // Until the caller's schedules are known (or if they fail), labels stay neutral.
  const known = useMemo<ReadonlyMap<string, ScheduleWhen> | null>(
    () =>
      schedules.state.status === "ready"
        ? new Map(schedules.state.data.schedules.map((s) => [s.scheduleId, s] as const))
        : null,
    [schedules.state],
  );
  const list = useNotificationList(api, onUnread, refresh);
  const { state } = list;
  const viewer = useMemoryViewer(
    fetchFn,
    state.status === "ready" && state.items.some(needsViewer),
  );
  const openThread = async (n: KaijuNotification, threadId: string) => {
    if (n.readAt === null) await list.markRead([n.notificationId]);
    onOpenThread(threadId);
  };
  const openSkill = async (n: KaijuNotification, href: string) => {
    if (n.readAt === null) await list.markRead([n.notificationId]);
    onOpenSkill(href);
  };
  const openLink = async (n: KaijuNotification, href: string) => {
    if (n.readAt === null) await list.markRead([n.notificationId]);
    onOpenLink(href);
  };
  const openFiles = async (n: KaijuNotification, projectId: string, open: (id: string) => void) => {
    if (n.readAt === null) await list.markRead([n.notificationId]);
    open(projectId);
  };
  const filesOf = (n: KaijuNotification): (() => void) | null =>
    onOpenFiles && n.kind.startsWith("git.conversion.") && n.projectId
      ? () => void openFiles(n, n.projectId as string, onOpenFiles)
      : null;
  return (
    <section
      id={id}
      className={`${styles.notePanel} kaiju-panel`}
      aria-label="Notifications"
      hidden={!open}
    >
      <p className={styles.noteToolbar}>
        <label>
          <input
            type="checkbox"
            checked={list.unreadOnly}
            onChange={(e) => list.setUnreadOnly(e.target.checked)}
          />{" "}
          Unread only
        </label>
        <button type="button" onClick={() => void list.markRead(null)}>
          Mark all read
        </button>
      </p>
      {list.actionError && <ErrorNotice error={list.actionError} />}
      {state.status === "loading" && <p role="status">Loading notifications…</p>}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {state.status === "ready" && state.items.length === 0 && (
        <p className={styles.hint}>
          {list.unreadOnly ? "No unread notifications." : "No notifications yet."} Scheduled runs
          and Repo conversions report here when they end, and memory reviews when they need you.
        </p>
      )}
      {state.status === "ready" && state.items.length > 0 && (
        <ul className={styles.noteList}>
          {state.items.map((n) => (
            <NotificationItem
              key={n.notificationId}
              note={n}
              label={notificationLabel(n, known)}
              viewer={viewer}
              onOpen={n.threadId === null ? null : () => void openThread(n, n.threadId as string)}
              onOpenSkill={(href) => void openSkill(n, href)}
              onOpenLink={(href) => void openLink(n, href)}
              onOpenFiles={filesOf(n)}
              onMarkRead={() => void list.markRead([n.notificationId])}
            />
          ))}
        </ul>
      )}
      {state.status === "ready" && state.next !== null && (
        <p>
          <button type="button" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
            {list.loadingMore ? "Loading…" : "Load more"}
          </button>
        </p>
      )}
    </section>
  );
}

/**
 * The notification bell in the app header (spec D32, KOBE-181): unread badge, and a list of the
 * caller's notifications in the active team, each linking to its Scheduled thread, catalog skill
 * or, for memory (KOBE-645), where the person decides; a Repo conversion shows the Files panel
 * and a git token expiry opens the Git section (KOBE-819).
 * Notifications carry ids and outcomes only (KOBE-176), never prompt or message text.
 */
export function NotificationBell({
  teamId,
  fetchFn,
  onOpenThread,
  onOpenSkill = (href) => window.location.assign(href),
  onOpenLink = (href) => window.location.assign(href),
  onOpenFiles,
  pollMs = POLL_MS,
}: {
  readonly teamId: string;
  readonly fetchFn?: typeof fetch | undefined;
  readonly onOpenThread: (threadId: string) => void;
  /** A skill notification's catalog page (KOBE-338); a full navigation by default. */
  readonly onOpenSkill?: (href: string) => void;
  /** A memory notification's deep link (KOBE-645); a full navigation by default. */
  readonly onOpenLink?: (href: string) => void;
  /**
   * A Repo conversion notice's project (KOBE-819): shows the Files panel, where its Repo row and
   * Convert to repo… are. Without it (no workspace rail) the notice has no such button.
   */
  readonly onOpenFiles?: ((projectId: string) => void) | undefined;
  readonly pollMs?: number;
}) {
  const api = useMemo(() => createNotificationsApi(teamId, fetchFn), [teamId, fetchFn]);
  const [unread, setUnread] = useUnreadCount(api, pollMs);
  const [open, setOpen] = useState(false);
  // Opened at least once: the panel then stays mounted (hidden when closed) and keeps what it
  // loaded once (the caller's schedules); each open reads the list again.
  const [opens, setOpens] = useState(0);
  const panelId = useId();
  const badge = unread > 0 ? `${unread} unread` : undefined;
  return (
    <div className={styles.bell}>
      <IconAction
        command="notifications"
        badge={badge}
        count={unread}
        className={shellStyles.iconLink}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) setOpens((n) => n + 1);
          setOpen(!open);
        }}
      />
      {opens > 0 && (
        <NotificationPanel
          key={teamId}
          id={panelId}
          open={open}
          refresh={opens}
          api={api}
          teamId={teamId}
          fetchFn={fetchFn}
          onUnread={setUnread}
          onOpenThread={(threadId) => {
            setOpen(false);
            onOpenThread(threadId);
          }}
          onOpenSkill={(href) => {
            setOpen(false);
            onOpenSkill(href);
          }}
          onOpenLink={(href) => {
            setOpen(false);
            onOpenLink(href);
          }}
          onOpenFiles={
            onOpenFiles
              ? (projectId) => {
                  setOpen(false);
                  onOpenFiles(projectId);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
