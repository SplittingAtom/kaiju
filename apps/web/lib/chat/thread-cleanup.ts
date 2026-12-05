/**
 * Clean up dormant threads (KOBE-902): the member's own threads idle for a period in one place of
 * the Threads panel, and the bulk move to Trash of the ones they ticked.
 *
 * - `GET /v1/threads/idle?idle_days=&place=&include_pinned=` pages (500 each, oldest first);
 * - `POST /v1/threads/trash {thread_ids}` takes at most 500 ids, so more go in several calls.
 *
 * The move is Delete's: restorable from Trash for 30 days, remembered approvals end.
 */
import { apiRequest, type ApiError, type ApiResult } from "../api/client";
import type { PanelNode } from "./folder-tree";

/** Most ids one bulk call takes (the server's cap). */
export const BULK_TRASH_MAX = 500;
/** Most matches the panel reads (10 pages); the count says when there are more. */
export const IDLE_READ_MAX = 5000;
export const IDLE_DAYS_MAX = 3650;

export interface IdlePreset {
  readonly key: string;
  readonly label: string;
  readonly days: number;
}

export const IDLE_PRESETS: readonly IdlePreset[] = [
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "6m", label: "6 months", days: 182 },
  { key: "1y", label: "1 year", days: 365 },
];

export const DEFAULT_PRESET = "90d";

/** One idle thread (camelized `IdleThread`). */
export interface IdleThread {
  readonly threadId: string;
  readonly title: string | null;
  readonly lastActivityAt: string;
  readonly pinned: boolean;
  readonly projectId: string | null;
  readonly folderId: string | null;
}

interface IdlePage {
  readonly threads: readonly IdleThread[];
  readonly nextCursor: string | null;
}

export interface BulkTrashSkip {
  readonly threadId: string;
  readonly reason: "thread_not_found" | "read_only" | "thread_busy" | "test_thread";
}

export interface BulkTrashOutcome {
  readonly trashed: readonly string[];
  readonly skipped: readonly BulkTrashSkip[];
}

/** Where the panel's Clean up looks: its chosen node; Trash is never cleaned up. */
export type IdlePlace = "current" | "archived" | string;

export function placeOfNode(node: PanelNode): IdlePlace | null {
  if (node.kind === "deleted") return null;
  return node.kind === "folder" ? node.id : node.kind;
}

export interface ThreadCleanupApi {
  /** Every idle thread in `place` (up to {@link IDLE_READ_MAX}); `more`: there were more. */
  listIdleThreads(input: {
    readonly days: number;
    readonly place: IdlePlace;
    readonly includePinned: boolean;
  }): Promise<ApiResult<{ readonly threads: readonly IdleThread[]; readonly more: boolean }>>;
  /** Moves the threads to Trash, 500 per call; a failed call stops and reports what was done. */
  bulkTrashThreads(
    threadIds: readonly string[],
  ): Promise<{ readonly outcome: BulkTrashOutcome; readonly error: ApiError | null }>;
}

const qs = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, v);
  return `?${s.toString()}`;
};

export function createThreadCleanupApi(teamId: string, fetchFn?: typeof fetch): ThreadCleanupApi {
  return {
    async listIdleThreads({ days, place, includePinned }) {
      const threads: IdleThread[] = [];
      let cursor: string | undefined;
      for (;;) {
        const res = await apiRequest<IdlePage>(
          `/v1/threads/idle${qs({
            idle_days: String(days),
            place,
            include_pinned: includePinned ? "true" : undefined,
            cursor,
          })}`,
          { teamId, fetchFn },
        );
        if (!res.ok) return res;
        threads.push(...res.data.threads);
        if (res.data.nextCursor === null) {
          return { ok: true, status: 200, data: { threads, more: false } };
        }
        if (threads.length >= IDLE_READ_MAX) {
          return { ok: true, status: 200, data: { threads, more: true } };
        }
        cursor = res.data.nextCursor;
      }
    },
    async bulkTrashThreads(threadIds) {
      const trashed: string[] = [];
      const skipped: BulkTrashSkip[] = [];
      for (let at = 0; at < threadIds.length; at += BULK_TRASH_MAX) {
        const res = await apiRequest<BulkTrashOutcome>("/v1/threads/trash", {
          method: "POST",
          json: { thread_ids: threadIds.slice(at, at + BULK_TRASH_MAX) },
          teamId,
          fetchFn,
        });
        if (!res.ok) return { outcome: { trashed, skipped }, error: res.error };
        trashed.push(...res.data.trashed);
        skipped.push(...res.data.skipped);
      }
      return { outcome: { trashed, skipped }, error: null };
    },
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The idle period in words: a preset's label, or "N days". */
export function periodLabel(days: number): string {
  return IDLE_PRESETS.find((p) => p.days === days)?.label ?? plural(days, "day", "days");
}

/** "42 threads idle for 90 days" (with "more than" when the read stopped at the cap). */
export function matchCount(n: number, days: number, more = false): string {
  return `${more ? "More than " : ""}${plural(n, "thread", "threads")} idle for ${periodLabel(days)}`;
}

export function confirmText(n: number): string {
  return `Move ${plural(n, "conversation", "conversations")} to Trash? You can restore them for 30 days.`;
}

/** What the screen reader hears once the move is done. */
export function outcomeText(outcome: BulkTrashOutcome, error: ApiError | null): string {
  const parts = [
    `Moved ${plural(outcome.trashed.length, "conversation", "conversations")} to Trash.`,
  ];
  const busy = outcome.skipped.filter((s) => s.reason === "thread_busy").length;
  const other = outcome.skipped.length - busy;
  if (busy > 0) parts.push(`${plural(busy, "was", "were")} skipped: a run is going.`);
  if (other > 0) parts.push(`${plural(other, "was", "were")} skipped: no longer yours to move.`);
  if (error) parts.push(`The rest could not be moved: ${error.message}`);
  return parts.join(" ");
}

/** A custom period in days, or null when it is not a whole number from 1 to 3650. */
export function parseDays(raw: string): number | null {
  if (!/^\d{1,4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= IDLE_DAYS_MAX ? n : null;
}
