import { untracked, type PassTracker } from "../system-health/job-runs.js";
import {
  SYSTEM_ACTOR,
  and,
  connectorProtocolOf,
  connectors,
  eq,
  isNotNull,
  isNull,
  parseToolsSnapshot,
  protocolChanged,
  protocolColumns,
  sql,
  type ConnectorProtocol,
  type ExcludedTool,
  type Envelope,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { canonicalJson } from "@kaiju/protocol";
import type { Logger } from "pino";
import { clearAppGrantsWith, sweepAppGrants } from "./app-grants.js";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import { createPgReconcileLock, type ReconcileLock } from "../sandbox/reconcile-lock.js";
import { applyDrift, approvedHash } from "./drift.js";
import { buildSnapshot } from "./pin.js";
import type { ConnectorProbe } from "./probe.js";
import type { RefreshSupport } from "./grants.js";
import {
  auditProbeCredential,
  chooseProbeCredential,
  probeSecret,
  type ProbeCredential,
} from "./probe-credential.js";
import { loadTemplates, writeTemplateDrift } from "./template-store.js";
import {
  applyTemplateDrift,
  liveTemplates,
  type LiveEntry,
  type TemplateDrift,
} from "./templates.js";

/**
 * Periodic refresh (KOBE-102, spec D27): re-probes every pinned, active connector through the MCP
 * proxy and applies {@link applyDrift}. A connector whose probe fails, or whose live list cannot be
 * pinned unambiguously, keeps its snapshot as it was (a failure never offers anything new). One
 * server replica at a time runs a pass (advisory lock); a connector is written only if it still
 * has the probed URL, under a row lock, so an admin edit during the probe wins.
 *
 * A connector that needs a credential is probed with the one {@link chooseProbeCredential} picks
 * (KOBE-431: its site-wide key, else the own key of the site admin who last pinned or approved
 * it; never a member's). Each pass records when it probed and, if it skipped, why
 * (`refresh_skipped`, shown on the connector page); the start of an `auth_required` skip is an
 * `mcp.connector.refresh_skipped` event, which site admins are emailed about.
 *
 * The same probe re-reads the connector's MCP Apps `ui://` templates (KOBE-433) and applies
 * {@link applyTemplateDrift} to them in the same transaction, so a skip (`auth_required` or any
 * failure) leaves the templates exactly as they were, like the tools. Template trouble never
 * stops the tools' refresh: when the proxy skipped the template part, or writing the templates
 * fails (a savepoint), the tools still refresh and the outcome says `templatesSkipped`.
 *
 * The probe also reports the MCP protocol it negotiated (KOBE-1012), which replaces the stored
 * one. A changed era or version is audited (`mcp.connector.protocol_changed`) and never held for
 * re-approval (Chris D-2); tool changes found by the same probe follow the drift rules as ever.
 */
export const CONNECTOR_REFRESH_LOCK = "kobe.connector-refresh";

/**
 * The advisory lock of one connector's refresh (KOBE-430): held by the periodic pass while it
 * checks that connector and by an admin's Re-probe, so the two never overlap.
 */
export const connectorRefreshLockName = (connectorId: string): string =>
  `${CONNECTOR_REFRESH_LOCK}:${connectorId}`;

/** Per-connector refresh locks on `pool` (session advisory locks, any replica). */
export const connectorRefreshLocks =
  (pool: Parameters<typeof createPgReconcileLock>[0]) =>
  (connectorId: string): ReconcileLock =>
    createPgReconcileLock(
      pool,
      (err) => logger.warn({ err, connectorId }, "connector refresh lock connection problem"),
      connectorRefreshLockName(connectorId),
    );

/** Why the template part of a pass did not run (the tools still refreshed). */
interface TemplatesSkipped {
  readonly templatesSkipped?: string;
}

export type RefreshOutcome =
  | ({ readonly status: "unchanged" } & TemplatesSkipped)
  | ({
      readonly status: "drifted";
      readonly changed: number;
      readonly added: number;
      readonly removed: number;
      readonly templates: {
        readonly changed: number;
        readonly added: number;
        readonly removed: number;
        readonly invalid: number;
      };
    } & TemplatesSkipped)
  | { readonly status: "skipped"; readonly reason: string };

const NO_TEMPLATE_DRIFT: Omit<TemplateDrift, "templates"> = {
  changed: [],
  added: [],
  removed: [],
  invalid: [],
};

const skipped = (reason: string): RefreshOutcome => ({ status: "skipped", reason });

const refreshable = (connectorId: string) =>
  and(
    eq(connectors.id, connectorId),
    eq(connectors.status, "active"),
    isNull(connectors.deletedAt),
    isNotNull(connectors.toolsHash),
  );

export interface RefreshOptions {
  /** Opens the site key or the admin's key; without it only unauthenticated probes run. */
  readonly envelope?: Envelope | undefined;
  /**
   * The probe credential already chosen (and audited) by the caller: an admin's Re-probe
   * (KOBE-430). Unset: the periodic choice (`pinned_by`), audited when it changes.
   */
  readonly credential?: ProbeCredential | undefined;
  /** Refreshes `pinned_by`'s expired OAuth token for the probe (KOBE-784); unset: not refreshed. */
  readonly oauthRefresh?: RefreshSupport | undefined;
  /** Per-connector lock (KOBE-430): a connector whose lock is held is skipped by the pass. */
  readonly connectorLock?: ((connectorId: string) => ReconcileLock) | undefined;
}

/** Records a skipped pass on the row (if it still has the probed URL) and the start of a skip. */
async function recordSkip(
  db: KaijuDb,
  connectorId: string,
  probed: { readonly url: string; readonly name: string },
  reason: string,
): Promise<RefreshOutcome> {
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ url: connectors.url, skipped: connectors.refreshSkipped })
      .from(connectors)
      .where(refreshable(connectorId))
      .for("update");
    if (!locked || locked.url !== probed.url) return;
    await tx
      .update(connectors)
      .set({ refreshSkipped: reason, refreshedAt: sql`now()` })
      .where(eq(connectors.id, connectorId));
    if (reason === "auth_required" && locked.skipped !== reason) {
      await recordAudit(tx, {
        action: "mcp.connector.refresh_skipped",
        actor: SYSTEM_ACTOR,
        target: { connectorId, name: probed.name, reason },
      });
    }
  });
  return skipped(reason);
}

/**
 * A checked pass: no tool skip, the snapshot is post-433 now, the template skip (if any), and the
 * protocol the probe negotiated (KOBE-1012; a prober that reports none leaves it as it is).
 */
const passState = (
  templatesSkipped: string | undefined,
  protocol: ConnectorProtocol | undefined,
  excluded: readonly ExcludedTool[],
) => ({
  refreshSkipped: null,
  // The live tools left out for invalid x-mcp-header declarations (KOBE-1013).
  toolsExcluded: [...excluded],
  refreshedAt: sql`now()`,
  pinVersion: 2,
  templatesSkipped: templatesSkipped ?? null,
  ...(protocol === undefined ? {} : protocolColumns(protocol)),
});

const markRefreshed = (
  tx: KaijuTx,
  connectorId: string,
  templatesSkipped: string | undefined,
  protocol: ConnectorProtocol | undefined,
  excluded: readonly ExcludedTool[],
) =>
  tx
    .update(connectors)
    .set(passState(templatesSkipped, protocol, excluded))
    .where(eq(connectors.id, connectorId));

/**
 * A changed protocol era or version (KOBE-1012, Chris D-2): recorded, never re-approval;
 * `toolsChanged` says the same pass also found drift. A first record is no event.
 */
async function noteProtocol(
  tx: KaijuTx,
  connector: { readonly id: string; readonly name: string },
  before: ConnectorProtocol | undefined,
  after: ConnectorProtocol | undefined,
  toolsChanged: boolean,
): Promise<void> {
  if (before === undefined || after === undefined || !protocolChanged(before, after)) return;
  await recordAudit(tx, {
    action: "mcp.connector.protocol_changed",
    actor: SYSTEM_ACTOR,
    target: {
      connectorId: connector.id,
      name: connector.name,
      era: after.era,
      version: after.version,
      previousEra: before.era,
      previousVersion: before.version,
      toolsChanged,
    },
  });
}

/**
 * The start of a template skip (or a new reason) is audited and warned about, so site admins are
 * told like an `auth_required` skip (re-review NEW-2); a repeat is not.
 */
async function noteTemplatesSkipped(
  tx: KaijuTx,
  connector: { readonly id: string; readonly name: string; readonly before: string | null },
  reason: string | undefined,
): Promise<void> {
  if (reason === undefined || reason === connector.before) return;
  logger.warn({ connectorId: connector.id, reason }, "connector templates not checked for changes");
  await recordAudit(tx, {
    action: "mcp.connector.templates_skipped",
    actor: SYSTEM_ACTOR,
    target: { connectorId: connector.id, name: connector.name, reason },
  });
}

export async function refreshConnector(
  db: KaijuDb,
  prober: ConnectorProbe,
  connectorId: string,
  options: RefreshOptions = {},
): Promise<RefreshOutcome> {
  const [row] = await db
    .select({ name: connectors.name, url: connectors.url })
    .from(connectors)
    .where(refreshable(connectorId));
  if (!row) return skipped("not_pinned");

  const credential =
    options.credential ??
    (await periodicCredential(db, options.envelope, connectorId, row.name, options.oauthRefresh));
  const secret = probeSecret(credential);
  const probed = await prober.probe(row.url, secret?.value, connectorId, secret?.kind);
  if (!probed.ok) return recordSkip(db, connectorId, row, probed.failure);
  const live = buildSnapshot(row.name, probed.tools);
  if (!live.ok) return recordSkip(db, connectorId, row, live.failure);
  // A prober that reports no templates, or skipped them, leaves them alone.
  const liveUi: LiveEntry[] | undefined =
    probed.uiResources === undefined ? undefined : liveTemplates(live.tools, probed.uiResources);
  const uiSkipped = probed.uiSkipped === undefined ? {} : { templatesSkipped: probed.uiSkipped };

  const outcome = await db.transaction(async (tx): Promise<RefreshOutcome> => {
    const [locked] = await tx
      .select({
        url: connectors.url,
        name: connectors.name,
        snapshot: connectors.toolsSnapshot,
        pinVersion: connectors.pinVersion,
        templatesSkipped: connectors.templatesSkipped,
        protocolEra: connectors.protocolEra,
        protocolVersion: connectors.protocolVersion,
        protocolDiscover: connectors.protocolDiscover,
      })
      .from(connectors)
      .where(refreshable(connectorId))
      .for("update");
    if (!locked || locked.url !== row.url) return skipped("changed");
    const protocol = probed.protocol;

    const before = parseToolsSnapshot(locked.snapshot);
    const drift = applyDrift(before, live.tools, { adoptLegacyUi: locked.pinVersion === 1 });
    const templates =
      liveUi === undefined ? undefined : await driftTemplates(tx, connectorId, liveUi);
    const ui = templates?.ok ? templates.drift : NO_TEMPLATE_DRIFT;
    const notes = templates?.ok === false ? { templatesSkipped: "write_failed" } : uiSkipped;
    await noteTemplatesSkipped(
      tx,
      { id: connectorId, name: locked.name, before: locked.templatesSkipped },
      notes.templatesSkipped,
    );
    const toolEvents = drift.changed.length + drift.added.length + drift.removed.length;
    const templateEvents =
      ui.changed.length + ui.added.length + ui.removed.length + ui.invalid.length;
    const toolsSame = canonicalJson(drift.tools) === canonicalJson(before);
    await noteProtocol(
      tx,
      { id: connectorId, name: locked.name },
      connectorProtocolOf(locked),
      protocol,
      toolEvents + templateEvents > 0,
    );
    // A drifted tool returning to its approval rewrites the rows without being an event.
    if (toolEvents + templateEvents === 0 && toolsSame) {
      await markRefreshed(tx, connectorId, notes.templatesSkipped, protocol, live.excluded);
      return { status: "unchanged", ...notes };
    }
    await tx
      .update(connectors)
      .set({
        toolsSnapshot: drift.tools,
        toolsHash: approvedHash(drift.tools),
        ...passState(notes.templatesSkipped, protocol, live.excluded),
        updatedAt: sql`now()`,
      })
      .where(eq(connectors.id, connectorId));
    if (toolEvents + templateEvents === 0) return { status: "unchanged", ...notes };
    await recordAudit(tx, {
      action: "mcp.connector.drift",
      actor: SYSTEM_ACTOR,
      target: {
        connectorId,
        name: locked.name,
        changed: drift.changed,
        added: drift.added,
        removed: drift.removed,
        templates: {
          changed: ui.changed,
          added: ui.added,
          removed: ui.removed,
          invalid: ui.invalid,
        },
      },
    });
    return {
      status: "drifted",
      changed: drift.changed.length,
      added: drift.added.length,
      removed: drift.removed.length,
      templates: {
        changed: ui.changed.length,
        added: ui.added.length,
        removed: ui.removed.length,
        invalid: ui.invalid.length,
      },
      ...notes,
    };
  });
  // KOBE-642: any grant the pass made void (a tool that left the connector) goes now, audited.
  if (outcome.status === "drifted") await sweepAppGrants(db, connectorId);
  return outcome;
}

/** The periodic refresh's credential (KOBE-431), audited only when the choice changes. */
async function periodicCredential(
  db: KaijuDb,
  envelope: Envelope | undefined,
  connectorId: string,
  name: string,
  oauthRefresh: RefreshSupport | undefined,
): Promise<ProbeCredential> {
  const credential = await chooseProbeCredential(
    db,
    envelope,
    connectorId,
    "pinned_by",
    oauthRefresh,
  );
  await auditProbeCredential(db, { id: connectorId, name }, "refresh", credential);
  return credential;
}

/**
 * Template drift under the connector's row lock, in a savepoint: if writing them fails, the
 * templates stay as they were and the tools' refresh goes on (review MEDIUM-1).
 */
async function driftTemplates(
  tx: KaijuTx,
  connectorId: string,
  live: readonly LiveEntry[],
): Promise<{ readonly ok: true; readonly drift: TemplateDrift } | { readonly ok: false }> {
  try {
    return await tx.transaction(async (sp) => {
      const stored = await loadTemplates(sp, connectorId, { forUpdate: true });
      const drift = applyTemplateDrift(stored, live);
      // KOBE-642: app write grants of templates that go are cleared first, each audited.
      const kept = new Set(drift.templates.map((t) => t.uri));
      const gone = stored.map((t) => t.uri).filter((uri) => !kept.has(uri));
      await clearAppGrantsWith(sp, connectorId, gone, "template_removed");
      await writeTemplateDrift(sp, connectorId, stored, drift.templates);
      return { ok: true as const, drift };
    });
  } catch (err) {
    logger.warn({ err, connectorId }, "connector template refresh failed; tools still refreshed");
    return { ok: false };
  }
}

/** One connector under its own lock, if the pass has one: held elsewhere, it is skipped. */
export async function refreshLocked(
  db: KaijuDb,
  prober: ConnectorProbe,
  connectorId: string,
  options: RefreshOptions,
): Promise<RefreshOutcome> {
  if (!options.connectorLock) return refreshConnector(db, prober, connectorId, options);
  const locked = await options
    .connectorLock(connectorId)
    .runExclusive(() => refreshConnector(db, prober, connectorId, options));
  return locked.ran ? locked.value : skipped("refresh_running");
}

export interface RefreshSummary {
  readonly checked: number;
  readonly drifted: number;
  readonly skipped: number;
  readonly failed: number;
}

/** One pass over every pinned, active connector. A failure on one is logged, never stops the rest. */
export async function refreshAllConnectors(
  db: KaijuDb,
  prober: ConnectorProbe,
  logger: Pick<Logger, "warn" | "info">,
  options: RefreshOptions = {},
): Promise<RefreshSummary> {
  const ids = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(
      and(
        eq(connectors.status, "active"),
        isNull(connectors.deletedAt),
        isNotNull(connectors.toolsHash),
      ),
    );
  let drifted = 0;
  let skippedCount = 0;
  let failed = 0;
  for (const { id } of ids) {
    try {
      const outcome = await refreshLocked(db, prober, id, options);
      if (outcome.status === "drifted") drifted += 1;
      if (outcome.status === "skipped") {
        skippedCount += 1;
        logger.info({ connectorId: id, reason: outcome.reason }, "connector refresh skipped");
      }
    } catch (err) {
      failed += 1;
      logger.warn({ err, connectorId: id }, "connector refresh failed");
    }
  }
  return { checked: ids.length, drifted, skipped: skippedCount, failed };
}

export interface ConnectorRefreshOptions {
  /** The background job record (KOBE-928); absent: not recorded. */
  readonly track?: PassTracker;
  readonly db: KaijuDb;
  readonly prober: ConnectorProbe;
  readonly lock: ReconcileLock;
  readonly intervalMs: number;
  readonly logger: Logger;
  /** Opens probe credentials (KOBE-431); unset: auth-required connectors are skipped. */
  readonly envelope?: Envelope | undefined;
  /** Refreshes `pinned_by`'s expired OAuth token for the probe (KOBE-784). */
  readonly oauthRefresh?: RefreshSupport | undefined;
  /** Per-connector lock shared with the Re-probe route (KOBE-430). */
  readonly connectorLock?: ((connectorId: string) => ReconcileLock) | undefined;
  /** After each pass (KOBE-103): emails about drift. Must not throw. */
  readonly afterPass?: () => Promise<unknown>;
}

/** Starts the interval; returns the stop function. `intervalMs <= 0` starts nothing. */
export function startConnectorRefresh(options: ConnectorRefreshOptions): () => Promise<unknown> {
  if (options.intervalMs <= 0) return () => Promise.resolve();
  let running = false;
  // The pass in flight (never rejects): the stop function waits for it (KOBE-709).
  let current: Promise<unknown> = Promise.resolve();
  const run = () => {
    if (running) return;
    running = true;
    const track = options.track ?? untracked;
    current = track(
      () =>
        options.lock.runExclusive(async () => {
          const summary = await refreshAllConnectors(options.db, options.prober, options.logger, {
            envelope: options.envelope,
            oauthRefresh: options.oauthRefresh,
            connectorLock: options.connectorLock,
          });
          await options.afterPass?.();
          return summary;
        }),
      (outcome) => !outcome.ran,
    )
      .then((outcome) => {
        if (outcome.ran) options.logger.info(outcome.value, "connectors refreshed");
      })
      .catch((err: unknown) => options.logger.warn({ err }, "connector refresh pass failed"))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(run, options.intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    return current;
  };
}
