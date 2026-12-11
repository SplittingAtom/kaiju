import {
  KEEPALIVE_IDLE_MS,
  MODELS_BUDGETS_PREFIX,
  MODELS_CHANNEL,
  MODELS_CONFIG_CHANGED,
  MODELS_KEYS_PREFIX,
  MODELS_SPEND_PREFIX,
} from "@kaiju/db";
import pg from "pg";
import type { Logger } from "pino";
import type { PrincipalCache } from "./principals.js";
import { kaijuMetrics } from "@kaiju/telemetry";

/** A ping or LISTEN not answered within this means the connection is gone (KOBE-967). */
const LISTEN_QUERY_TIMEOUT_MS = 10_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A cache keyed by team that hints can drop. */
export interface TeamCache {
  invalidateTeam(teamId: string): void;
  invalidateAll(): void;
}

function drop(cache: TeamCache, teamId: string): void {
  if (UUID.test(teamId)) cache.invalidateTeam(teamId.toLowerCase());
  else cache.invalidateAll();
}

/**
 * Applies one `kobe_models` hint: `keys:<team>` drops that team's principals; `config` (a provider,
 * the catalog or a team's enablement changed) drops every principal, because each carries the
 * team's enabled models and an enable must hold at once (KOBE-168: a run started right after an
 * enable failed `model_not_enabled` from a copy up to the cache TTL old); `spend:<team>` and
 * `budgets:<team|*>` (KOBE-42) drop its budget states.
 */
export function applyModelsHint(
  cache: PrincipalCache,
  payload: string | undefined,
  budgets?: TeamCache,
): void {
  if (payload === MODELS_CONFIG_CHANGED) cache.invalidateAll();
  if (payload?.startsWith(MODELS_KEYS_PREFIX))
    drop(cache, payload.slice(MODELS_KEYS_PREFIX.length));
  if (!budgets || !payload) return;
  // Budget hints name a team, or `*` (site limits): anything else is ignored, not a flush.
  const team = payload.startsWith(MODELS_SPEND_PREFIX)
    ? payload.slice(MODELS_SPEND_PREFIX.length)
    : payload.startsWith(MODELS_BUDGETS_PREFIX)
      ? payload.slice(MODELS_BUDGETS_PREFIX.length)
      : undefined;
  if (team === "*") budgets.invalidateAll();
  else if (team !== undefined && UUID.test(team)) budgets.invalidateTeam(team.toLowerCase());
}

/**
 * One LISTEN connection per shim process on `kobe_models` (no Redis): the gateway sync's
 * `keys:<team>` hints drop cached virtual keys at once. Without the listener the cache still
 * expires after its TTL; after a reconnect everything is dropped (hints may have been missed).
 */
export class ModelsListener {
  private client: pg.Client | undefined;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private ping: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly options: {
      readonly connectionString: string;
      readonly cache: PrincipalCache;
      /** Budget states (KOBE-42), dropped on spend and budget hints. */
      readonly budgets?: TeamCache;
      readonly logger: Logger;
    },
  ) {}

  start(): void {
    void this.connect();
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const { cache, logger } = this.options;
    const client = new pg.Client({
      connectionString: this.options.connectionString,
      application_name: "kaiju-gateway-listen",
      connectionTimeoutMillis: 10_000,
      // KOBE-967: a primary lost with its node leaves a half-open socket; keepalives and a
      // bounded ping find it (about 20 s) so the listener reconnects to the new primary.
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEPALIVE_IDLE_MS,
      query_timeout: LISTEN_QUERY_TIMEOUT_MS,
    });
    client.on("error", (err) => {
      logger.warn({ err }, "models listener error");
      this.lost(client);
    });
    client.on("end", () => this.lost(client));
    client.on("notification", (n) => {
      if (n.channel === MODELS_CHANNEL) applyModelsHint(cache, n.payload, this.options.budgets);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${MODELS_CHANNEL}`);
      if (this.closed) {
        await client.end();
        return;
      }
      this.client = client;
      this.attempt = 0;
      // KOBE-854: a connection after the first is a reconnect.
      if (this.connectedBefore) kaijuMetrics.listenReconnects.inc({ listener: "model-gateway" });
      this.connectedBefore = true;
      cache.invalidateAll();
      this.options.budgets?.invalidateAll();
      this.ping = setInterval(() => {
        client.query("SELECT 1").catch(() => this.lost(client));
      }, 30_000);
      this.ping.unref();
    } catch (err) {
      logger.warn({ err }, "models listener could not connect");
      this.lost(client);
    }
  }

  private connectedBefore = false;

  private lost(client: pg.Client): void {
    if (this.client !== undefined && this.client !== client) return;
    if (this.client === undefined && this.timer !== undefined) return;
    this.client = undefined;
    if (this.ping) clearInterval(this.ping);
    this.options.cache.invalidateAll();
    this.options.budgets?.invalidateAll();
    client.end().catch(() => undefined);
    if (this.closed) return;
    const delay = Math.min(10_000, 250 * 2 ** this.attempt++) * (0.5 + Math.random() / 2);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.connect();
    }, delay);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ping) clearInterval(this.ping);
    const client = this.client;
    this.client = undefined;
    await client?.end().catch(() => undefined);
  }
}
