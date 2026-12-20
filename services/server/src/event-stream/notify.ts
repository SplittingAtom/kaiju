import { z } from "zod";
import { sql, type KaijuDb } from "@kaiju/db";

/**
 * Fan-out hint channel (spec D16, CLAUDE.md "No Redis"). A NOTIFY on this channel says only "run X
 * has events up to seq N"; readers always re-read `run_events` from Postgres under their own team's
 * RLS, so the hint is never trusted for content and a lost or forged hint costs at most one extra
 * read. Payloads carry ids only: any session on the database can LISTEN on any channel, so no team
 * content, titles or text ever go into a notification.
 */
export const RUN_EVENTS_CHANNEL = "kobe_run_events";

export interface RunEventsHint {
  readonly runId: string;
  /** Highest seq committed by the notifying transaction. */
  readonly seq: number;
}

const uuid = z.uuid();

export function encodeHint(hint: RunEventsHint): string {
  return `${hint.runId}:${hint.seq}`;
}

/**
 * NOTIFYs run hints in one statement and transaction of their own (KOBE-979). Payloads are
 * `<uuid>:<seq>` (no comma), so one text parameter carries the whole batch.
 */
export async function notifyRunHints(db: KaijuDb, payloads: readonly string[]): Promise<void> {
  if (payloads.length === 0) return;
  await db.execute(
    sql`SELECT pg_notify(${RUN_EVENTS_CHANNEL}, h) FROM unnest(string_to_array(${payloads.join(",")}, ',')) AS h`,
  );
}

/** Parses a notification payload; undefined for anything malformed (never throws). */
export function decodeHint(payload: string | undefined): RunEventsHint | undefined {
  if (payload === undefined || payload.length > 64) return undefined;
  const sep = payload.indexOf(":");
  if (sep < 0) return undefined;
  const runId = payload.slice(0, sep);
  const raw = payload.slice(sep + 1);
  if (!uuid.safeParse(runId).success || !/^[1-9][0-9]{0,15}$/.test(raw)) return undefined;
  const seq = Number(raw);
  return Number.isSafeInteger(seq) ? { runId: runId.toLowerCase(), seq } : undefined;
}

/**
 * Access hint (KOBE-221), on the same channel: "who may watch run X changed" (a share was revoked
 * or narrowed, the thread went to Trash or moved). Ids only, like {@link encodeHint}; the hub has
 * every open stream of that run recheck its viewer at once instead of at the next periodic
 * revalidation. A forged one costs one recheck.
 */
const ACCESS_PREFIX = "access:";

export function encodeAccessHint(runId: string): string {
  return `${ACCESS_PREFIX}${runId}`;
}

/** The run id of an access hint; undefined for anything else (never throws). */
export function decodeAccessHint(payload: string | undefined): string | undefined {
  if (payload === undefined || payload.length > 64 || !payload.startsWith(ACCESS_PREFIX)) {
    return undefined;
  }
  const runId = payload.slice(ACCESS_PREFIX.length);
  return uuid.safeParse(runId).success ? runId.toLowerCase() : undefined;
}

/**
 * Workspace hint (KOBE-496), on the same channel: "the manifest of this user's workspace (in some
 * team) has a new revision". Ids only: the user id, never the team, a path or a version. The hub
 * wakes that user's open change streams, which re-read under their own session's team (RLS), so
 * a hint from another team, or a forged one, costs one indexed read and sends nothing.
 */
export const WORKSPACE_HINT_PREFIX = "ws:";
const WORKSPACE_PREFIX = WORKSPACE_HINT_PREFIX;

export function encodeWorkspaceHint(userId: string): string {
  return `${WORKSPACE_PREFIX}${userId}`;
}

/** The user id of a workspace hint; undefined for anything else (never throws). */
export function decodeWorkspaceHint(payload: string | undefined): string | undefined {
  if (payload === undefined || payload.length > 64 || !payload.startsWith(WORKSPACE_PREFIX)) {
    return undefined;
  }
  const userId = payload.slice(WORKSPACE_PREFIX.length);
  return uuid.safeParse(userId).success ? userId.toLowerCase() : undefined;
}

/**
 * Workspace access hint (KOBE-496): "this user lost access somewhere" (removed from a team,
 * deactivated). The hub has that user's open change streams recheck the viewer at once instead of
 * at the next periodic revalidation. Ids only; a forged one costs one recheck.
 */
const WORKSPACE_ACCESS_PREFIX = "wsa:";

export function encodeWorkspaceAccessHint(userId: string): string {
  return `${WORKSPACE_ACCESS_PREFIX}${userId}`;
}

/** The user id of a workspace access hint; undefined for anything else (never throws). */
export function decodeWorkspaceAccessHint(payload: string | undefined): string | undefined {
  if (
    payload === undefined ||
    payload.length > 64 ||
    !payload.startsWith(WORKSPACE_ACCESS_PREFIX)
  ) {
    return undefined;
  }
  const userId = payload.slice(WORKSPACE_ACCESS_PREFIX.length);
  return uuid.safeParse(userId).success ? userId.toLowerCase() : undefined;
}

/**
 * Skill draft hint (KOBE-961): "this draft has a new revision, or its queued edits changed". Ids
 * only: the draft id, never its team, name or content. The hub wakes the draft's open change
 * streams, which re-read under their own session's team and the viewer's draft rights, so a hint
 * from another team, or a forged one, costs one indexed read and sends nothing.
 */
const SKILL_DRAFT_PREFIX = "sd:";

export function encodeSkillDraftHint(draftId: string): string {
  return `${SKILL_DRAFT_PREFIX}${draftId}`;
}

/** The draft id of a skill draft hint; undefined for anything else (never throws). */
export function decodeSkillDraftHint(payload: string | undefined): string | undefined {
  if (payload === undefined || payload.length > 64 || !payload.startsWith(SKILL_DRAFT_PREFIX)) {
    return undefined;
  }
  const draftId = payload.slice(SKILL_DRAFT_PREFIX.length);
  return uuid.safeParse(draftId).success ? draftId.toLowerCase() : undefined;
}

/**
 * Agent draft hint (KOBE-1030, Agent builder 5.2): "this agent's draft has a new revision, or its
 * held changes or agent turn changed". Ids only: the agent id, never its team, name or content.
 * The hub wakes the draft's open change streams, which re-read under their own session's rights,
 * so a hint from another team, or a forged one, costs one indexed read and sends nothing.
 */
const AGENT_DRAFT_PREFIX = "ad:";

export function encodeAgentDraftHint(agentId: string): string {
  return `${AGENT_DRAFT_PREFIX}${agentId}`;
}

/** The agent id of an agent draft hint; undefined for anything else (never throws). */
export function decodeAgentDraftHint(payload: string | undefined): string | undefined {
  if (payload === undefined || payload.length > 64 || !payload.startsWith(AGENT_DRAFT_PREFIX)) {
    return undefined;
  }
  const agentId = payload.slice(AGENT_DRAFT_PREFIX.length);
  return uuid.safeParse(agentId).success ? agentId.toLowerCase() : undefined;
}
