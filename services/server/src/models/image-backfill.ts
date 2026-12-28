import {
  SYSTEM_ACTOR,
  and,
  auditLog,
  eq,
  gatewayProviderName,
  modelCatalog,
  modelProviders,
  siteSettings,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import type { BifrostAdmin } from "./bifrost-admin.js";

/**
 * KOBE-1144 backfill (Chris 2026-12-27). Since KOBE-1144 a model without "Accepts images
 * (vision)." gets no images at all, and the catalog's default is text only, so vision models
 * that no admin ticked would lose the images agents used to see. Once per site this ticks the
 * box for the text-only chat models in the catalog when the backfill first runs that Bifrost
 * reports as taking images; admins can untick afterwards.
 *
 * Never re-ticks a box an admin cleared: only the models in the catalog at the first run are
 * candidates, each is decided once, and a model whose image setting an admin ever changed
 * (`models.catalog.changed` with `imageSupportChanged`) is left alone. A provider Bifrost
 * cannot answer for stays pending and is retried on the next sync pass (the sync's leader runs
 * it); the setting records what is left, then `done`.
 */
export const IMAGE_BACKFILL_SETTING = "models.image_input_backfill";

interface Pending {
  /** Candidate aliases not decided yet (empty: done). */
  readonly pending: readonly string[];
}

export interface BackfillResult {
  readonly ticked: readonly string[];
  readonly done: boolean;
}

type Lister = Pick<BifrostAdmin, "listModelInfo">;

function parse(value: string | undefined): Pending | undefined {
  if (value === undefined) return undefined;
  try {
    const raw = JSON.parse(value) as unknown;
    const pending = (raw as { pending?: unknown }).pending;
    if (Array.isArray(pending) && pending.every((a) => typeof a === "string")) return { pending };
  } catch {
    // An unreadable value counts as done: never risk deciding a model twice.
  }
  return { pending: [] };
}

async function save(db: KaijuDb, state: Pending): Promise<void> {
  const value = JSON.stringify(state);
  await db
    .insert(siteSettings)
    .values({ key: IMAGE_BACKFILL_SETTING, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}

/** The candidates at the first run: text-only chat models of the catalog. */
async function firstCandidates(db: KaijuDb): Promise<string[]> {
  const rows = await db
    .select({ alias: modelCatalog.alias })
    .from(modelCatalog)
    .where(
      and(
        eq(modelCatalog.capability, "chat"),
        sql`NOT (${modelCatalog.inputModalities} @> ARRAY['image']::text[])`,
      ),
    );
  return rows.map((r) => r.alias).sort();
}

/** Aliases whose image setting an admin (or this backfill) already changed. */
async function changedByAdmin(db: KaijuDb, aliases: readonly string[]): Promise<Set<string>> {
  if (aliases.length === 0) return new Set();
  const rows = await db
    .select({ alias: sql<string>`${auditLog.target}->>'alias'` })
    .from(auditLog)
    .where(
      sql`${auditLog.action} = 'models.catalog.changed'
        AND (${auditLog.target}->>'imageSupportChanged')::boolean IS TRUE
        AND ${auditLog.target}->>'alias' = ANY(${sql.param([...aliases])}::text[])`,
    );
  return new Set(rows.map((r) => r.alias));
}

/** One attempt; a no-op once done. */
export async function backfillImageInput(
  db: KaijuDb,
  bifrost: Lister,
  logger: Pick<Logger, "info" | "warn">,
): Promise<BackfillResult> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, IMAGE_BACKFILL_SETTING));
  const state = parse(row?.value) ?? { pending: await firstCandidates(db) };
  if (row === undefined) await save(db, state);
  if (state.pending.length === 0) return { ticked: [], done: true };

  const entries = await db
    .select({
      alias: modelCatalog.alias,
      providerId: modelCatalog.providerId,
      model: modelCatalog.model,
      kind: modelProviders.kind,
      modalities: modelCatalog.inputModalities,
    })
    .from(modelCatalog)
    .innerJoin(modelProviders, eq(modelProviders.id, modelCatalog.providerId))
    .where(sql`${modelCatalog.alias} = ANY(${sql.param([...state.pending])}::text[])`);
  const skipped = await changedByAdmin(db, state.pending);
  const byGateway = new Map<string, typeof entries>();
  for (const e of entries) {
    const gateway = gatewayProviderName(e.providerId, e.kind);
    byGateway.set(gateway, [...(byGateway.get(gateway) ?? []), e]);
  }
  const decided = new Set(state.pending.filter((a) => !entries.some((e) => e.alias === a)));
  const ticked: string[] = [];
  for (const [gateway, models] of byGateway) {
    let images: Set<string>;
    try {
      const listed = await bifrost.listModelInfo(gateway);
      const prefix = `${gateway}/`;
      images = new Set(
        listed
          .filter((m) => m.inputModalities.includes("image"))
          .map((m) => (m.name.startsWith(prefix) ? m.name.slice(prefix.length) : m.name)),
      );
    } catch (err) {
      logger.warn({ err, provider: gateway }, "image input backfill: provider models unavailable");
      continue;
    }
    for (const m of models) {
      decided.add(m.alias);
      if (skipped.has(m.alias) || m.modalities.includes("image") || !images.has(m.model)) continue;
      if (await tick(db, m.alias, m.providerId, m.model)) ticked.push(m.alias);
    }
  }
  const pending = state.pending.filter((a) => !decided.has(a));
  await save(db, { pending });
  if (ticked.length > 0) logger.info({ aliases: ticked }, "image input backfill ticked models");
  return { ticked, done: pending.length === 0 };
}

/** Ticks one model if it is still text-only, audited as the system's change. */
async function tick(db: KaijuDb, alias: string, providerId: string, model: string) {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(modelCatalog)
      .set({ inputModalities: ["text", "image"] })
      .where(
        and(
          eq(modelCatalog.alias, alias),
          sql`${modelCatalog.inputModalities} = ARRAY['text']::text[]`,
        ),
      )
      .returning({ alias: modelCatalog.alias });
    if (updated.length === 0) return false;
    await recordAudit(tx, {
      action: "models.catalog.changed",
      actor: SYSTEM_ACTOR,
      target: { alias, change: "updated", providerId, model, imageSupportChanged: true },
    });
    return true;
  });
}
