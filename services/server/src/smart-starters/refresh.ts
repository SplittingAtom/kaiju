import { randomBytes } from "node:crypto";
import {
  loadTeamBudgetLines,
  sql,
  SYSTEM_ACTOR,
  thresholdReached,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { SERVER_CALL_LIMITS } from "@kaiju/protocol";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { ServerCallError, type ServerCallClient } from "../models/gateway-client.js";
import { resolveRunModel } from "../runs/models.js";
import {
  readMemberNames,
  readResourceCounts,
  readTopicSources,
  SMART_STARTER_WINDOW_DAYS,
  type ResourceCount,
} from "./gather.js";
import { privacyContext, privacyReject, type PrivacyMember } from "./privacy.js";
import { parseStartersReply, startersMessages } from "./prompt.js";
import { lastRefreshOf, recordLastRefresh } from "./last-refresh.js";
import { readWorkspaceSmartStarters } from "./settings.js";
import { replaceGeneratedStarters, replaceResources, type NewStarter } from "./store.js";
import { clusterTopics, type Topic, type TopicSource } from "./topics.js";

/**
 * One Smart Starters refresh of one Workspace (KOBE-894, spec docs/specs/smart-starters.md SS1,
 * SS3, SSD1, SSD2, SSD6), nightly ({@link SmartStartersJob}) or on demand (the admin's **Refresh
 * now**, SS-D). Runs only while the Workspace switch is on and the Site allows the feature.
 *
 * 1. Reads, in one `withTeam()` transaction: the titles of counted conversations of the last 30
 *    days (`gather.ts`: opted-out members, Trash, test, eval, scheduled and copied conversations
 *    never read), the members' names, the resource counts, the model and the Workspace's budget.
 * 2. Clusters the titles into topics; keeps those >= 3 distinct members asked about (at most
 *    `SMART_STARTER_MAX_TOPICS`, a few short titles each: the per-run input cap).
 * 3. One model call (purpose `smart_starters`, run-less) on the Workspace's default model (the
 *    one titles and follow-ups fall back to: there is no separate small-model setting), billed to
 *    the Workspace alone (`serverCallWorkspaceBilled`: Site and Workspace lines judged and
 *    reserved, spend booked on the Workspace's own row, never a member's), output capped by the
 *    purpose, skipped at 80 % of the Site or Workspace lines (the gateway enforces both again).
 *    The token names an active member only as its carrier (virtual key, liveness; see
 *    {@link carrierOf}). No topic: no call.
 * 4. Every starter passes the privacy screen (`privacy.ts`); a failing one is dropped and counted.
 * 5. Writes, in one transaction, only if the switch is still on: starters (hides and pins kept),
 *    resources, and the audit event `team.smart_starters_refreshed` with counts only.
 *
 * Any failure before step 5 writes nothing: the previous starters stay. Logs carry codes and
 * counts, never wording.
 */

export type RefreshTrigger = "nightly" | "on_demand";

export type RefreshFailure =
  | "inactive"
  | "busy"
  | "no_carrier"
  | "no_model"
  | "budget"
  | "unavailable"
  | "call_failed"
  | "unreadable_reply";

export interface RefreshCounts {
  readonly topics: number;
  readonly starters: number;
  readonly dropped: number;
  readonly hidden: number;
  readonly removed: number;
  readonly resources: number;
}

export type RefreshOutcome =
  | ({ readonly ok: true } & RefreshCounts)
  | { readonly ok: false; readonly reason: RefreshFailure; readonly detail?: string };

export interface RefreshRequest {
  readonly trigger: RefreshTrigger;
  /**
   * The admin who asked (on demand; the caller checks `team.models.manage`, SS-D): the call's
   * carrier. Never billed: the Workspace pays (SSD2).
   */
  readonly requestedBy?: string;
}

export interface SmartStarters {
  refresh(teamId: string, request: RefreshRequest): Promise<RefreshOutcome>;
}

export interface SmartStartersOptions {
  readonly db: KaijuDb;
  /** Server calls through the model gateway; undefined when not configured. */
  readonly client: ServerCallClient | undefined;
  readonly log: Pick<Logger, "info" | "warn">;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
  /** Seam for tests: the per-call marker nonce. */
  readonly nonce?: () => string;
  /** A refresh started less than this ago blocks another, on every replica (default 5 min). */
  readonly leaseMs?: number;
}

/** Longer than a refresh can take (reads, one call of at most 60 s, the write). */
export const SMART_STARTERS_LEASE_MS = 5 * 60_000;

/** `teams.settings` key: when the last refresh started (ISO time); the nightly job's due check. */
export const TEAM_SMART_STARTERS_RUN_AT = "smart_starters_run_at";

const SETTINGS_OBJECT = sql`CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END`;

interface Model {
  readonly gatewayModel: string;
  readonly reasoning: boolean;
}

interface Gathered {
  readonly sources: readonly TopicSource[];
  readonly members: readonly PrivacyMember[];
  readonly resources: readonly ResourceCount[];
  readonly carrierId: string | undefined;
  readonly model: Model | undefined;
  readonly budgetBlocked: boolean;
}

/**
 * The member who carries the call: the gateway needs an active member's virtual key, and the usage
 * row a user, but neither their budget lines nor their spend are touched (the purpose is billed to
 * the Workspace alone, `serverCallWorkspaceBilled`). The admin who asked while an active member;
 * nightly, any active Workspace admin (the earliest, for a stable choice).
 */
async function carrierOf(
  tx: KaijuTx,
  teamId: string,
  asked: string | undefined,
): Promise<string | undefined> {
  const res = await tx.execute<{ user_id: string }>(sql`
    SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id
     WHERE m.team_id = ${teamId} AND u.deactivated_at IS NULL
       AND ${asked === undefined ? sql`m.role = 'team_admin'` : sql`m.user_id = ${asked}`}
     ORDER BY m.created_at, m.user_id
     LIMIT 1`);
  return res.rows[0]?.user_id;
}

/** Whether a Site or Workspace budget line is at the purpose's soft limit (member lines never). */
async function workspaceBudgetBlocked(tx: KaijuTx, teamId: string): Promise<boolean> {
  const { lines } = await loadTeamBudgetLines(tx, teamId);
  const skipAt = SERVER_CALL_LIMITS.smart_starters.skip_at_percent;
  return lines.some((line) => line.scope !== "user" && thresholdReached(line, skipAt));
}

async function modelOf(tx: KaijuTx, teamId: string): Promise<Model | undefined> {
  const resolved = await resolveRunModel(tx, teamId, undefined);
  if (!resolved.ok || resolved.model === undefined) return undefined;
  return {
    gatewayModel: resolved.model.gateway_model,
    reasoning: resolved.limits?.reasoning === true,
  };
}

/**
 * Claims the Workspace's refresh across replicas: under the `teams` row lock, refuses while a
 * refresh started less than `leaseMs` ago (one is running, or just ran), else stamps the start.
 */
async function claimRun(tx: KaijuTx, teamId: string, now: Date, leaseMs: number): Promise<boolean> {
  const res = await tx.execute<{ at: string | null }>(sql`
    SELECT CASE WHEN jsonb_typeof(settings) = 'object'
                THEN settings ->> ${TEAM_SMART_STARTERS_RUN_AT} END AS at
      FROM teams WHERE id = ${teamId} FOR NO KEY UPDATE`);
  const last = res.rows[0]?.at ? Date.parse(res.rows[0].at) : Number.NaN;
  if (Number.isFinite(last) && now.getTime() - last < leaseMs && last <= now.getTime()) {
    return false;
  }
  await markRun(tx, teamId, now);
  return true;
}

async function markRun(tx: KaijuTx, teamId: string, now: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE teams
       SET settings = jsonb_set(${SETTINGS_OBJECT}, ${`{${TEAM_SMART_STARTERS_RUN_AT}}`}::text[],
                                to_jsonb(${now.toISOString()}::text))
     WHERE id = ${teamId}`);
}

const errorCode = (err: unknown): string =>
  err instanceof ServerCallError ? err.code : err instanceof Error ? err.name : "unknown";

export function createSmartStarters(options: SmartStartersOptions): SmartStarters {
  const { db, client, log } = options;
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? SERVER_CALL_LIMITS.smart_starters.timeout_ms;
  const nonce = options.nonce ?? (() => randomBytes(16).toString("hex"));
  const leaseMs = options.leaseMs ?? SMART_STARTERS_LEASE_MS;
  // One refresh per Workspace at a time on this replica (the nightly job runs on one replica).
  const inFlight = new Set<string>();

  return {
    async refresh(teamId, request) {
      if (inFlight.has(teamId)) return { ok: false, reason: "busy" };
      inFlight.add(teamId);
      try {
        const startedAt = now();
        const outcome = await refreshOnce(teamId, request);
        if (outcome.ok || (outcome.reason !== "busy" && outcome.reason !== "inactive")) {
          // The admin's "last refreshed" line (KOBE-896); never fails the refresh itself.
          await recordLastRefresh(
            db,
            teamId,
            lastRefreshOf(outcome, request.trigger, startedAt, now()),
          ).catch((err: unknown) =>
            log.warn(
              { team_id: teamId, err: errorCode(err) },
              "smart starters last refresh not recorded",
            ),
          );
        }
        log.info(
          { team_id: teamId, trigger: request.trigger, ...outcome },
          outcome.ok ? "smart starters refreshed" : "smart starters refresh skipped",
        );
        return outcome;
      } finally {
        inFlight.delete(teamId);
      }
    },
  };

  async function gather(
    teamId: string,
    request: RefreshRequest,
    at: Date,
  ): Promise<Gathered | "inactive" | "busy"> {
    return withTeam(db, teamId, async (tx) => {
      if (!(await readWorkspaceSmartStarters(tx, teamId)).active) return "inactive";
      if (!(await claimRun(tx, teamId, at, leaseMs))) return "busy";
      const since = new Date(at.getTime() - SMART_STARTER_WINDOW_DAYS * 86_400_000);
      return {
        sources: await readTopicSources(tx, teamId, since),
        members: await readMemberNames(tx, teamId),
        resources: await readResourceCounts(tx, teamId, since),
        carrierId: await carrierOf(tx, teamId, request.requestedBy),
        model: await modelOf(tx, teamId),
        budgetBlocked: await workspaceBudgetBlocked(tx, teamId),
      };
    });
  }

  async function reword(
    teamId: string,
    topics: readonly Topic[],
    g: Gathered,
  ): Promise<{ starters: NewStarter[]; dropped: number } | Exclude<RefreshOutcome, { ok: true }>> {
    if (topics.length === 0) return { starters: [], dropped: 0 };
    if (!client) return { ok: false, reason: "unavailable" };
    if (!g.carrierId) return { ok: false, reason: "no_carrier" };
    if (!g.model) return { ok: false, reason: "no_model" };
    if (g.budgetBlocked) return { ok: false, reason: "budget" };
    let reply: string;
    try {
      reply = await client.complete({
        purpose: "smart_starters",
        teamId,
        userId: g.carrierId,
        model: g.model.gatewayModel,
        reasoning: g.model.reasoning,
        messages: startersMessages(topics, nonce()),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return { ok: false, reason: "call_failed", detail: errorCode(err) };
    }
    const candidates = parseStartersReply(reply, topics.length);
    if (!candidates) return { ok: false, reason: "unreadable_reply" };
    const ctx = privacyContext(g.sources, g.members);
    const starters: NewStarter[] = [];
    for (const c of candidates) {
      if (privacyReject(c.label, ctx) || privacyReject(c.prompt, ctx)) continue;
      starters.push({
        label: c.label,
        prompt: c.prompt,
        memberCount: topics[c.topic]?.memberCount ?? 0,
      });
    }
    return { starters, dropped: candidates.length - starters.length };
  }

  async function refreshOnce(teamId: string, request: RefreshRequest): Promise<RefreshOutcome> {
    const g = await gather(teamId, request, now());
    if (g === "inactive" || g === "busy") return { ok: false, reason: g };
    const topics = clusterTopics(g.sources);
    const reworded = await reword(teamId, topics, g);
    if ("ok" in reworded) return reworded;
    return withTeam(db, teamId, async (tx) => {
      // Turned off (or forbidden) while the model was writing: nothing is derived (rule 6). The
      // row lock orders this write after a concurrent switch-off (which locks it too), so a
      // switch-off's delete is never followed by this refresh's rows.
      await tx.execute(sql`SELECT 1 FROM teams WHERE id = ${teamId} FOR NO KEY UPDATE`);
      if (!(await readWorkspaceSmartStarters(tx, teamId)).active) {
        return { ok: false, reason: "inactive" } as const;
      }
      const stored = await replaceGeneratedStarters(tx, teamId, reworded.starters);
      const resources = await replaceResources(tx, teamId, g.resources);
      const counts: RefreshCounts = {
        topics: topics.length,
        starters: reworded.starters.length,
        dropped: reworded.dropped,
        hidden: stored.hidden,
        removed: stored.deleted,
        resources,
      };
      await recordAudit(tx, {
        action: "team.smart_starters_refreshed",
        ...(request.trigger === "nightly" ? { actor: SYSTEM_ACTOR } : {}),
        teamId,
        target: { trigger: request.trigger, ...counts },
      });
      return { ok: true, ...counts } as const;
    });
  }
}
