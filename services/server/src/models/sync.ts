import { countBackgroundFailure } from "@kaiju/telemetry";
import {
  and,
  eq,
  isNull,
  modelCatalog,
  modelGatewayKeys,
  modelGatewayState,
  modelProviders,
  MODELS_BUDGETS_PREFIX,
  MODELS_CHANNEL,
  MODELS_KEYS_PREFIX,
  MODELS_SPEND_PREFIX,
  notifyModels,
  providerKeyContext,
  scanTeams,
  sql,
  teamMembers,
  teamModels,
  users,
  virtualKeyContext,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
  type SecretBox,
} from "@kaiju/db";
import type { Logger } from "pino";
import { createListenClient, type ListenClient, type ListenSession } from "../pg-listen.js";
import type { BifrostAdmin } from "./bifrost-admin.js";
import {
  buildDesiredState,
  virtualKeyName,
  type GovernanceLimitsSource,
  type ProviderInput,
  type TeamInput,
} from "./desired.js";
import type { LocalEmbeddingConfig } from "./config.js";
import { withLocalEmbedding } from "./local-embedding.js";
import { activeDictationModel } from "../dictation/settings.js";
import { readMemorySiteSettings } from "../memory/site-settings.js";
import { reconcile } from "./reconcile.js";
import { SessionLeaderLock } from "./leader-lock.js";

/** Session advisory lock held by the one replica that syncs the gateway ("kobe" + 40). */
export const MODELS_SYNC_LOCK_KEY = 0x6b6f_6265_0040;

export interface ModelGatewaySyncOptions {
  readonly db: KaijuDb;
  /**
   * The process's shared LISTEN connection (KOBE-704), which also holds the leader lock; never
   * closed here.
   */
  readonly listen?: ListenClient;
  /** Without `listen`: direct (or session-mode) URL of a LISTEN connection of the sync's own. */
  readonly connectionString?: string;
  readonly admin: BifrostAdmin;
  readonly providerKeys: SecretBox;
  readonly virtualKeys: SecretBox;
  /** HMAC secret for key fingerprints in Bifrost key names (server-only secret). */
  readonly fingerprintSecret: string;
  readonly logger: Logger;
  /** Full pass period (besides hints). */
  readonly intervalMs: number;
  /** Budgets/rate limits per level (KOBE-42). */
  readonly limits?: GovernanceLimitsSource;
  /** The chart's in-cluster embedding service, pushed as provider `kaiju-local` (KOBE-659). */
  readonly localEmbedding?: LocalEmbeddingConfig;
  readonly leaderRetryMs?: number;
  readonly debounceMs?: number;
  /**
   * Run after each successful pass, on the leader (KOBE-1144: the one-off image input backfill,
   * which needs Bifrost's model lists, so it waits for the providers to be synced). Its failure
   * is logged and never fails the pass.
   */
  readonly afterPass?: () => Promise<unknown>;
}

export interface PassResult {
  readonly ok: boolean;
  readonly version: number;
  readonly changes: number;
  readonly keysWritten: number;
  readonly errors: readonly string[];
}

interface CurrentKey {
  readonly vkId: string;
  readonly valueEnc: string;
}

interface TeamSnapshot extends TeamInput {
  readonly keys: ReadonlyMap<string, CurrentKey>;
}

/**
 * Keeps Bifrost in step with Kaiju (KOBE-40, spec D30; "No Redis"). Every replica LISTENs on
 * `kobe_models` (on its shared LISTEN connection, KOBE-704); the one holding
 * {@link MODELS_SYNC_LOCK_KEY} (a session lock on that connection, released if the connection or
 * the replica dies) runs the passes: on every change hint (debounced),
 * every `intervalMs`, and on becoming leader. A pass that fails retries with backoff. Each pass
 * records its progress in `model_gateway_state` (`synced_version` = the version it applied).
 */
export class ModelGatewaySync {
  private owned: ListenClient | undefined;
  private unlisten: (() => void) | undefined;
  /** The LISTEN session the leader lock is (to be) taken on; undefined while it is down. */
  private session: ListenSession | undefined;
  private leader = false;
  private lock: SessionLeaderLock | undefined;
  private closed = false;
  private running: Promise<void> | undefined;
  private dirty = false;
  private failures = 0;
  private timers = new Set<NodeJS.Timeout>();
  private periodic: NodeJS.Timeout | undefined;

  /** The reserved-id conflict (KOBE-659) is logged once, not on every pass. */
  private localConflictLogged = false;

  constructor(private readonly options: ModelGatewaySyncOptions) {}

  private get leaderLock(): SessionLeaderLock {
    this.lock ??= new SessionLeaderLock(MODELS_SYNC_LOCK_KEY, this.options.logger);
    return this.lock;
  }

  get isLeader(): boolean {
    return this.leader;
  }

  start(): void {
    this.listen();
    this.periodic = setInterval(() => this.request(), this.options.intervalMs);
    this.periodic.unref();
  }

  /** Asks for a pass (coalesced; only the leader runs it). */
  request(): void {
    if (!this.leader || this.closed) return;
    this.dirty = true;
    this.later(this.options.debounceMs ?? 250, () => void this.drain());
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    t.unref();
    this.timers.add(t);
  }

  private async drain(): Promise<void> {
    if (this.running || !this.leader || this.closed) return;
    this.running = (async () => {
      while (this.dirty && this.leader && !this.closed) {
        this.dirty = false;
        const result = await this.runOnce().catch((err: unknown) => {
          countBackgroundFailure("model-gateway-sync");
          this.options.logger.error({ err }, "model gateway sync pass failed");
          return undefined;
        });
        if (!result?.ok) {
          // Retry with backoff (2 s doubling to 30 s); hints in between still coalesce.
          const delay = Math.min(30_000, 2_000 * 2 ** this.failures++);
          this.later(delay, () => this.request());
          break;
        }
        this.failures = 0;
      }
    })();
    await this.running;
    this.running = undefined;
    if (this.dirty) void this.drain();
  }

  private listen(): void {
    if (this.closed || this.unlisten) return;
    let listen = this.options.listen;
    if (!listen) {
      if (!this.options.connectionString)
        throw new Error("model gateway sync: no LISTEN connection");
      listen = this.owned = createListenClient({
        connectionString: this.options.connectionString,
        applicationName: "kaiju-model-sync",
      });
    }
    this.unlisten = listen.subscribe(MODELS_CHANNEL, {
      notification: (payload) => {
        // `keys:<team>` is the sync's own output for the shims; spend and budget hints are for the
        // budget monitor and the shims' caches (a rate-limit change bumps the desired version).
        if (
          payload.startsWith(MODELS_KEYS_PREFIX) ||
          payload.startsWith(MODELS_SPEND_PREFIX) ||
          payload.startsWith(MODELS_BUDGETS_PREFIX)
        ) {
          return;
        }
        this.request();
      },
      // A new connection: try to lead (becoming leader runs a pass, covering missed hints).
      listening: (session) => {
        this.session = session;
        void this.tryLead(session);
      },
      // The lock went with the connection: another replica may take over.
      polling: () => {
        if (this.leader) this.options.logger.warn("model gateway sync: leader connection lost");
        this.session = undefined;
        this.leader = false;
        // The old backend may keep the lock a while (half-open socket): reclaimed on the next try.
        this.leaderLock.lost();
      },
    });
  }

  private async tryLead(session: ListenSession): Promise<void> {
    if (this.closed || this.session !== session || !session.active) return;
    try {
      const result = await this.leaderLock.tryAcquire(session);
      if (result === "reclaimed") {
        // Our own stale backend was ended; its lock frees as it exits.
        this.later(1_000, () => void this.tryLead(session));
        return;
      }
      if (result === "acquired") {
        if (this.closed || this.session !== session) {
          // Closed meanwhile on a connection that lives on: give the lock back.
          await this.unlock(session);
          return;
        }
        this.leader = true;
        this.options.logger.info("model gateway sync: leading");
        this.request();
        return;
      }
    } catch (err) {
      if (!session.active) return; // lost: the next connection tries again
      this.options.logger.warn({ err }, "model gateway sync could not take the leader lock");
    }
    // Another replica leads: check again later (it releases the lock when its connection ends).
    this.later(this.options.leaderRetryMs ?? 10_000, () => void this.tryLead(session));
  }

  private async unlock(session: ListenSession): Promise<void> {
    await this.leaderLock
      .release(session)
      .catch((err: unknown) =>
        this.options.logger.warn({ err }, "model gateway sync could not release the leader lock"),
      );
  }

  async close(): Promise<void> {
    this.closed = true;
    const wasLeader = this.leader;
    this.leader = false;
    if (this.periodic) clearInterval(this.periodic);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    await this.running;
    const session = this.session;
    this.session = undefined;
    this.unlisten?.();
    // The shared connection outlives this sync: release the lock so another replica leads now.
    if (wasLeader && session && !this.owned) await this.unlock(session);
    await this.owned?.close();
  }

  /** One full pass (also called directly by tests). */
  async runOnce(): Promise<PassResult> {
    const { db, logger } = this.options;
    const [state] = await db.select().from(modelGatewayState);
    const version = state?.desiredVersion ?? 0;
    const { providers, catalog, teams, unreadable, siteModels } = await this.loadInputs();
    const desired = buildDesiredState(
      { providers, catalog, teams, siteModels },
      this.options.fingerprintSecret,
      this.options.limits,
    );
    const result = await reconcile(desired, this.options.admin, logger);
    const keysWritten = await this.writeKeys(teams, result.virtualKeys);
    const errors = [...result.errors, ...(unreadable ? ["provider_key_unreadable"] : [])];
    const ok = errors.length === 0;
    await db
      .update(modelGatewayState)
      .set(
        ok
          ? {
              syncedVersion: sql`GREATEST(${modelGatewayState.syncedVersion}, ${version})`,
              lastSyncedAt: new Date(),
              lastAttemptAt: new Date(),
              lastError: null,
            }
          : { lastAttemptAt: new Date(), lastError: errors[0] ?? "sync_failed" },
      )
      .where(eq(modelGatewayState.id, 1));
    if (result.changes > 0 || keysWritten > 0 || !ok) {
      logger.info(
        { version, changes: result.changes, keysWritten, errors },
        ok ? "model gateway synced" : "model gateway sync incomplete",
      );
    }
    if (ok && this.options.afterPass) {
      await this.options.afterPass().catch((err: unknown) => {
        logger.error({ err }, "after-sync task failed");
      });
    }
    return { ok, version, changes: result.changes, keysWritten, errors };
  }

  private async loadInputs(): Promise<{
    providers: ProviderInput[];
    catalog: { alias: string; providerId: string; model: string }[];
    teams: TeamSnapshot[];
    unreadable: boolean;
    siteModels: string[];
  }> {
    const { db, logger, providerKeys } = this.options;
    const [providerRows, catalog] = await Promise.all([
      db.select().from(modelProviders),
      db
        .select({
          alias: modelCatalog.alias,
          providerId: modelCatalog.providerId,
          model: modelCatalog.model,
        })
        .from(modelCatalog),
    ]);
    let unreadable = false;
    const reseal: { id: string; revision: number; apiKey: string }[] = [];
    const stored = providerRows.map((p): ProviderInput => {
      let apiKey: string | undefined;
      if (p.apiKeyEnc !== null) {
        try {
          apiKey = providerKeys.open(p.apiKeyEnc, providerKeyContext(p.id, p.keyRevision));
          if (!providerKeys.isCurrent(p.apiKeyEnc))
            reseal.push({ id: p.id, revision: p.keyRevision, apiKey });
        } catch {
          // A rotated or wrong secret: the provider is pushed without its key (calls fail).
          unreadable = true;
          logger.error({ provider: p.id }, "provider API key could not be opened");
        }
      }
      return {
        id: p.id,
        kind: p.kind,
        baseUrl: p.baseUrl,
        allowPrivateNetwork: p.allowPrivateNetwork,
        apiKey,
        promptCacheAutoInject: p.promptCacheAutoInject,
      };
    });
    const { providers, conflict } = withLocalEmbedding(stored, this.options.localEmbedding);
    if (conflict && !this.localConflictLogged) {
      this.localConflictLogged = true;
      logger.error(
        { provider: "local" },
        "a Site provider uses the id reserved for the local embedding service; it is not registered",
      );
    }
    // Keys sealed with a previous secret (rotation): re-seal with the current one.
    for (const r of reseal) {
      await db
        .update(modelProviders)
        .set({ apiKeyEnc: providerKeys.seal(r.apiKey, providerKeyContext(r.id, r.revision)) })
        .where(and(eq(modelProviders.id, r.id), eq(modelProviders.keyRevision, r.revision)));
      logger.info({ provider: r.id }, "provider API key re-sealed with the current secret");
    }
    const teams = await scanTeams(
      db,
      "model gateway sync",
      WORKING_TEAM_STATES,
      async (tx, team) => {
        const members = await tx
          .select({ userId: teamMembers.userId })
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(and(eq(teamMembers.teamId, team.id), isNull(users.deactivatedAt)));
        const aliases = await tx
          .select({ alias: teamModels.alias })
          .from(teamModels)
          .where(eq(teamModels.teamId, team.id));
        // KOBE-42: the members' request rate (the site's, or the team's lower one).
        const rate = await tx.execute<{ rpm: number }>(sql`
        SELECT LEAST(l.user_requests_per_minute,
                     COALESCE(b.user_requests_per_minute, l.user_requests_per_minute)) AS rpm
          FROM site_model_limits l
          LEFT JOIN team_budgets b ON b.team_id = ${team.id}::uuid AND b.user_id IS NULL
         WHERE l.id = 1`);
        const keys = await tx
          .select({
            userId: modelGatewayKeys.userId,
            vkId: modelGatewayKeys.vkId,
            valueEnc: modelGatewayKeys.vkValueEnc,
          })
          .from(modelGatewayKeys)
          .where(eq(modelGatewayKeys.teamId, team.id));
        return {
          teamId: team.id,
          members: members.map((m) => m.userId).sort(),
          aliases: aliases.map((a) => a.alias),
          ...(rate.rows[0] ? { requestsPerMinute: Number(rate.rows[0].rpm) } : {}),
          keys: new Map(keys.map((k) => [k.userId, { vkId: k.vkId, valueEnc: k.valueEnc }])),
        };
      },
    );
    // KOBE-409: the Site embedding model is allowed on every member's key (server calls only:
    // the gateway takes it on memory_embed tokens alone).
    const embedding = (await readMemorySiteSettings(db)).embedding_model;
    // KOBE-1070: the Site's transcription model too, while dictation uses it (server calls only:
    // the gateway takes it on dictation tokens alone, and no Workspace can enable it).
    const dictation = await activeDictationModel(db);
    const siteModels = [
      ...(embedding ? [embedding] : []),
      ...(dictation ? [dictation.gatewayModel] : []),
    ];
    return { providers, catalog, teams, unreadable, siteModels };
  }

  /**
   * Stores each member's virtual key (sealed) where it changed and removes keys of former members;
   * a team whose keys changed gets a `keys:<team>` hint so the shims drop their cached copies.
   */
  private async writeKeys(
    teams: readonly TeamSnapshot[],
    observed: ReadonlyMap<string, { readonly id: string; readonly value: string }>,
  ): Promise<number> {
    const { db, virtualKeys } = this.options;
    let written = 0;
    for (const team of teams) {
      const upserts: { userId: string; vkId: string; value: string }[] = [];
      for (const userId of team.members) {
        const vk = observed.get(virtualKeyName(team.teamId, userId));
        if (!vk) continue;
        const current = team.keys.get(userId);
        if (
          current &&
          current.vkId === vk.id &&
          this.opens(current, team.teamId, userId, vk.value)
        ) {
          continue;
        }
        upserts.push({ userId, vkId: vk.id, value: vk.value });
      }
      const members = new Set(team.members);
      const stale = [...team.keys.keys()].filter((u) => !members.has(u));
      if (upserts.length === 0 && stale.length === 0) continue;
      await withTeam(db, team.teamId, async (tx) => {
        for (const u of upserts) {
          const sealed = virtualKeys.seal(u.value, virtualKeyContext(team.teamId, u.userId));
          await tx
            .insert(modelGatewayKeys)
            .values({ teamId: team.teamId, userId: u.userId, vkId: u.vkId, vkValueEnc: sealed })
            .onConflictDoUpdate({
              target: [modelGatewayKeys.teamId, modelGatewayKeys.userId],
              set: { vkId: u.vkId, vkValueEnc: sealed, updatedAt: new Date() },
            });
        }
        for (const userId of stale) {
          await tx
            .delete(modelGatewayKeys)
            .where(
              and(eq(modelGatewayKeys.teamId, team.teamId), eq(modelGatewayKeys.userId, userId)),
            );
        }
        await notifyModels(tx, `${MODELS_KEYS_PREFIX}${team.teamId}`);
      });
      written += upserts.length + stale.length;
    }
    return written;
  }

  /** The stored value opens to `value` with the current secret (else it is re-sealed). */
  private opens(current: CurrentKey, teamId: string, userId: string, value: string): boolean {
    const box = this.options.virtualKeys;
    try {
      return (
        box.isCurrent(current.valueEnc) &&
        box.open(current.valueEnc, virtualKeyContext(teamId, userId)) === value
      );
    } catch {
      return false;
    }
  }
}
