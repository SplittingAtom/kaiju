import { readFileSync } from "node:fs";
import {
  findMatchingPattern,
  loadEgressCeiling,
  modelPriceList,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import {
  MODELS_DEV_HOST,
  MODELS_DEV_URL,
  countPriced,
  parsePriceListDocument,
  reducePriceList,
  type PriceListDocument,
} from "./price-list.js";

/**
 * Where suggestions come from (KOBE-977, MP-3): the snapshot bundled with this release, or the
 * list a Site admin refreshed from models.dev through the egress proxy (`model_price_list`).
 */
const BUNDLED_PATH = new URL("../../model-prices/models-dev.json", import.meta.url);
/** The refresh reads at most this much (models.dev's full list is a few megabytes). */
export const PRICE_LIST_MAX_BYTES = 32 * 1024 * 1024;

let bundled: PriceListDocument | undefined;

/** The bundled snapshot (read once). */
export function bundledPriceList(): PriceListDocument {
  if (!bundled) {
    const doc = parsePriceListDocument(JSON.parse(readFileSync(BUNDLED_PATH, "utf8")));
    if (!doc) throw new Error("the bundled model price list is malformed");
    bundled = doc;
  }
  return bundled;
}

export type PriceListKind = "bundled" | "refreshed";
export interface ActivePriceList {
  readonly kind: PriceListKind;
  readonly document: PriceListDocument;
}

let refreshedCache: { fetchedAt: string; document: PriceListDocument } | undefined;

/** The refreshed list when there is one (cached until the next refresh), else the bundled one. */
export async function activePriceList(db: KaijuDb): Promise<ActivePriceList> {
  const head = await db.execute<{ fetched_at: string }>(
    sql`SELECT fetched_at::text AS fetched_at FROM model_price_list WHERE id = 1`,
  );
  const fetchedAt = head.rows[0]?.fetched_at;
  if (fetchedAt === undefined) return { kind: "bundled", document: bundledPriceList() };
  if (refreshedCache?.fetchedAt !== fetchedAt) {
    const res = await db.execute<{ data: unknown }>(
      sql`SELECT data FROM model_price_list WHERE id = 1`,
    );
    const document = parsePriceListDocument(res.rows[0]?.data);
    if (!document) return { kind: "bundled", document: bundledPriceList() };
    refreshedCache = { fetchedAt, document };
  }
  return { kind: "refreshed", document: refreshedCache.document };
}

/** Whether the site egress ceiling lets the server reach models.dev (MP-3: off unless it does). */
export async function priceHostAllowed(db: KaijuDb): Promise<boolean> {
  const ceiling = new Set(await loadEgressCeiling(db));
  return findMatchingPattern(ceiling, MODELS_DEV_HOST) !== undefined;
}

/** Fetches models.dev through the egress proxy; resolves with the body, rejects on any failure. */
export type PriceListFetcher = (url: string) => Promise<Buffer>;

export interface PriceListStatus {
  readonly kind: PriceListKind;
  readonly fetched_at: string;
  readonly source: string;
  /** Whether "Refresh prices" can run, and why not. */
  readonly refresh:
    | { readonly available: true }
    | { readonly available: false; readonly reason: "no_egress_proxy" | "host_not_allowed" };
}

export async function priceListStatus(
  db: KaijuDb,
  fetcher: PriceListFetcher | undefined,
): Promise<PriceListStatus> {
  const [active, allowed] = await Promise.all([activePriceList(db), priceHostAllowed(db)]);
  return {
    kind: active.kind,
    fetched_at: active.document.fetched_at,
    source: active.document.source,
    refresh: !fetcher
      ? { available: false, reason: "no_egress_proxy" }
      : allowed
        ? { available: true }
        : { available: false, reason: "host_not_allowed" },
  };
}

export type RefreshResult =
  | { readonly ok: true; readonly providers: number; readonly models: number }
  | { readonly ok: false; readonly error: "not_allowed" | "failed" };

/**
 * Refreshes the price list (MP-3): only when the site egress ceiling allows models.dev; the
 * answer is reduced to prices and limits before it is stored. Audited either way, counts only.
 */
export async function refreshPriceList(
  db: KaijuDb,
  fetcher: PriceListFetcher,
  userId: string,
  log: { warn(obj: object, msg: string): void },
): Promise<RefreshResult> {
  const audit = (outcome: "ok" | "failed" | "not_allowed", providers = 0, models = 0) =>
    db.transaction((tx) =>
      recordAudit(tx, {
        action: "models.prices.refreshed",
        target: { outcome, providers, models },
      }),
    );
  if (!(await priceHostAllowed(db))) {
    await audit("not_allowed");
    return { ok: false, error: "not_allowed" };
  }
  let providers;
  try {
    providers = reducePriceList(JSON.parse((await fetcher(MODELS_DEV_URL)).toString("utf8")));
  } catch (err) {
    log.warn({ err: (err as Error).message }, "model price list refresh failed");
    await audit("failed");
    return { ok: false, error: "failed" };
  }
  const counts = countPriced(providers);
  if (counts.models === 0) {
    await audit("failed");
    return { ok: false, error: "failed" };
  }
  const document: PriceListDocument = {
    source: MODELS_DEV_URL,
    fetched_at: new Date().toISOString(),
    providers,
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(modelPriceList)
      .values({ id: 1, data: document, fetchedBy: userId })
      .onConflictDoUpdate({
        target: modelPriceList.id,
        set: { data: document, fetchedAt: new Date(), fetchedBy: userId },
      });
    await recordAudit(tx, {
      action: "models.prices.refreshed",
      target: { outcome: "ok", ...counts },
    });
  });
  return { ok: true, ...counts };
}
