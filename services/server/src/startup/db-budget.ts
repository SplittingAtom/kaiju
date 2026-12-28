/**
 * Postgres connection budget (KOBE-736, storage review STO-5). Every server pod holds up to its
 * query pool, its event-stream read pool, its Site facts pool (KOBE-934, counted since KOBE-966),
 * one LISTEN connection and one run hint connection (KOBE-979); the chart passes the server's replica count and the full pools of
 * every other component that connects (scheduler, model gateway, egress proxy). At start the server compares the total with `max_connections` and warns
 * when it leaves less than {@link BUDGET_HEADROOM} free. An estimate of full pools in steady state:
 * rollout surge pods, the migration Job and backups come on top, and nothing is refused.
 */

/**
 * Connections of the KOBE-934 Site facts pool that every server and scheduler process opens beside
 * its query pool (reads only, one short transaction each). The chart counts the scheduler's at
 * this size too (`charts/kaiju/templates/_helpers.tpl`, pinned by its db-connections test).
 */
export const SITE_FACTS_POOL_MAX = 4;

/**
 * Connections the Site facts pool keeps open while idle (KOBE-1152). Every member's send reads the
 * facts at its run start; with pg-pool's default (none kept, idle ones closed after 10 s) a quiet
 * install opened a new Postgres session for nearly every send. Within {@link SITE_FACTS_POOL_MAX},
 * so the budget above is unchanged.
 */
export const SITE_FACTS_POOL_MIN = 1;

/**
 * The run hint connection (KOBE-979) of every server and scheduler process: post-commit event
 * stream hints go out on a connection of their own, so a busy query pool never holds them up. The
 * chart counts the scheduler's (`$hints` in `charts/kaiju/templates/_helpers.tpl`).
 */
export const HINT_CONNECTIONS = 1;

/** Connections kept free for superusers, the migration Job and operators. */
export const BUDGET_HEADROOM = 10;

export interface ConnectionBudgetInput {
  readonly serverReplicas: number;
  readonly poolMax: number;
  readonly streamPoolMax: number;
  /** The Site facts pool of each server pod ({@link SITE_FACTS_POOL_MAX}). */
  readonly siteFactsPoolMax: number;
  /** Full pools plus LISTEN connections of every other component (the chart computes it). */
  readonly peerConnections: number;
}

/**
 * connections = server replicas x (pool + stream pool + Site facts pool + 1 listener + 1 hint
 * connection) + the other components.
 */
export function connectionBudget(input: ConnectionBudgetInput): number {
  const perPod =
    input.poolMax + input.streamPoolMax + input.siteFactsPoolMax + 1 + HINT_CONNECTIONS;
  return input.serverReplicas * perPod + input.peerConnections;
}

export interface BudgetCheck {
  readonly budget: number;
  readonly maxConnections: number;
  readonly exceeded: boolean;
}

/** Reads `max_connections` and warns when the budget exceeds it minus the headroom. */
export async function checkConnectionBudget(
  pool: { query(text: string): Promise<{ rows: unknown[] }> },
  input: ConnectionBudgetInput,
  log: { warn(obj: object, msg?: string): void; info(obj: object, msg?: string): void },
): Promise<BudgetCheck | undefined> {
  const { rows } = await pool.query("SHOW max_connections");
  const raw = (rows[0] as { max_connections?: unknown } | undefined)?.max_connections;
  const maxConnections = Number(raw);
  if (!Number.isInteger(maxConnections) || maxConnections <= 0) {
    log.warn({ value: raw }, "postgres connection budget: max_connections is unreadable");
    return undefined;
  }
  const budget = connectionBudget(input);
  const exceeded = budget > maxConnections - BUDGET_HEADROOM;
  const fields = { budget, maxConnections, headroom: BUDGET_HEADROOM, ...input };
  if (exceeded) {
    log.warn(
      {
        ...fields,
        hint:
          "raise max_connections (postgres.cnpg.parameters with bundled CloudNativePG) or lower " +
          "the pool sizes; docs/install.md, Postgres connections",
      },
      "postgres connection budget exceeds max_connections",
    );
  } else {
    log.info(fields, "postgres connection budget");
  }
  return { budget, maxConnections, exceeded };
}
