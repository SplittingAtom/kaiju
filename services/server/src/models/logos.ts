import {
  bundledModelLogo,
  resolveModelLogo,
  resolveProviderLogo,
  uploadedModelLogoUrl,
  type BundledModelLogoId,
  type ModelLogo,
  type ModelLogoContentType,
  type ModelLogoOverride,
  type ModelLogoTarget,
} from "@kaiju/protocol";
import {
  eq,
  modelCatalog,
  modelLogos,
  modelProviders,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * Model and provider logos (KOBE-892): the logo in effect for each provider and catalog model
 * (bundled icons matched automatically, or a site admin's override from `model_logos`), and the
 * override writes, each audited as `models.logo.changed`.
 */

export interface LogoContext {
  readonly providers: ReadonlyMap<string, ModelLogo>;
  readonly models: ReadonlyMap<string, ModelLogoOverride>;
}

type OverrideRow = Pick<
  typeof modelLogos.$inferSelect,
  "providerId" | "alias" | "bundled" | "sha256"
>;

/**
 * The stored override as the resolver takes it. A bundled id this release no longer ships counts
 * as no override (automatic), never a broken image.
 */
function overrideOf(
  row: OverrideRow,
  target: ModelLogoTarget,
  id: string,
): ModelLogoOverride | undefined {
  if (row.bundled !== null) {
    const icon = bundledModelLogo(row.bundled);
    return icon ? { bundled: icon.id as BundledModelLogoId } : undefined;
  }
  if (row.sha256 === null) return undefined;
  return { sha256: row.sha256, url: uploadedModelLogoUrl(target, id, row.sha256) };
}

/** Reads the providers and every override once (a few rows): what `providerLogo`/`modelLogo` use. */
export async function readLogoContext(db: KaijuDb | KaijuTx): Promise<LogoContext> {
  const [providers, rows] = await Promise.all([
    db
      .select({
        id: modelProviders.id,
        kind: modelProviders.kind,
        name: modelProviders.name,
        baseUrl: modelProviders.baseUrl,
      })
      .from(modelProviders),
    db
      .select({
        providerId: modelLogos.providerId,
        alias: modelLogos.alias,
        bundled: modelLogos.bundled,
        sha256: modelLogos.sha256,
      })
      .from(modelLogos),
  ]);
  const providerOverrides = new Map<string, ModelLogoOverride>();
  const models = new Map<string, ModelLogoOverride>();
  for (const row of rows) {
    if (row.providerId !== null) {
      const o = overrideOf(row, "provider", row.providerId);
      if (o) providerOverrides.set(row.providerId, o);
    } else if (row.alias !== null) {
      const o = overrideOf(row, "model", row.alias);
      if (o) models.set(row.alias, o);
    }
  }
  return {
    providers: new Map(
      providers.map((p) => [p.id, resolveProviderLogo(p, providerOverrides.get(p.id))]),
    ),
    models,
  };
}

const DEFAULT_LOGO: ModelLogo = Object.freeze({ source: "default" });

export function providerLogo(ctx: LogoContext, providerId: string): ModelLogo {
  return ctx.providers.get(providerId) ?? DEFAULT_LOGO;
}

export function modelLogo(
  ctx: LogoContext,
  entry: { readonly alias: string; readonly provider_id: string; readonly model: string },
): ModelLogo {
  return resolveModelLogo(entry, providerLogo(ctx, entry.provider_id), ctx.models.get(entry.alias));
}

/** Each catalog entry (site or team view) with its logo in effect. */
export async function withModelLogos<
  T extends { readonly alias: string; readonly provider_id: string; readonly model: string },
>(db: KaijuDb, entries: readonly T[]): Promise<(T & { readonly logo: ModelLogo })[]> {
  const ctx = await readLogoContext(db);
  return entries.map((e) => ({ ...e, logo: modelLogo(ctx, e) }));
}

const targetColumn = (target: ModelLogoTarget) =>
  target === "provider" ? modelLogos.providerId : modelLogos.alias;

/** Whether the provider or catalog model exists, held until the transaction ends. */
async function targetExists(tx: KaijuTx, target: ModelLogoTarget, id: string): Promise<boolean> {
  const rows =
    target === "provider"
      ? await tx
          .select({ id: modelProviders.id })
          .from(modelProviders)
          .where(eq(modelProviders.id, id))
          .for("share")
      : await tx
          .select({ id: modelCatalog.alias })
          .from(modelCatalog)
          .where(eq(modelCatalog.alias, id))
          .for("share");
  return rows.length > 0;
}

const targetIds = (target: ModelLogoTarget, id: string) =>
  target === "provider" ? { providerId: id } : { alias: id };

export interface UploadedLogo {
  readonly bytes: Buffer;
  readonly contentType: ModelLogoContentType;
  readonly sha256: string;
  readonly width: number | null;
  readonly height: number | null;
}

export type LogoChange =
  | { readonly icon: BundledModelLogoId }
  | { readonly file: UploadedLogo }
  | { readonly reset: true };

/**
 * Sets (another bundled icon, an upload) or resets a provider's or catalog model's logo, audited
 * in the same transaction. False when the provider or model doesn't exist. A reset without an
 * override, or the same icon or file again, changes and records nothing.
 */
export async function changeLogo(
  db: KaijuDb,
  target: ModelLogoTarget,
  id: string,
  change: LogoChange,
  userId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await targetExists(tx, target, id))) return false;
    const column = targetColumn(target);
    const [before] = await tx
      .select({ bundled: modelLogos.bundled, sha256: modelLogos.sha256 })
      .from(modelLogos)
      .where(eq(column, id))
      .for("update");
    const ids = targetIds(target, id);
    const audit = (fields: {
      change: "bundled" | "uploaded" | "reset";
      icon?: string;
      sha256?: string;
    }) => recordAudit(tx, { action: "models.logo.changed", target: { target, ...ids, ...fields } });
    if ("reset" in change) {
      if (!before) return true;
      await tx.delete(modelLogos).where(eq(column, id));
      await audit({ change: "reset" });
      return true;
    }
    const values =
      "icon" in change
        ? {
            bundled: change.icon,
            bytes: null,
            contentType: null,
            sha256: null,
            byteSize: null,
            width: null,
            height: null,
          }
        : {
            bundled: null,
            bytes: change.file.bytes,
            contentType: change.file.contentType,
            sha256: change.file.sha256,
            byteSize: change.file.bytes.length,
            width: change.file.width,
            height: change.file.height,
          };
    if (before && before.bundled === values.bundled && before.sha256 === values.sha256) return true;
    const written = { ...values, updatedBy: userId, updatedAt: new Date() };
    if (before) await tx.update(modelLogos).set(written).where(eq(column, id));
    else await tx.insert(modelLogos).values({ ...ids, ...written });
    await audit(
      "icon" in change
        ? { change: "bundled", icon: change.icon }
        : { change: "uploaded", sha256: change.file.sha256 },
    );
    return true;
  });
}

/** The logo after a change, as the console shows it. */
export async function logoOf(
  db: KaijuDb,
  target: ModelLogoTarget,
  id: string,
): Promise<ModelLogo | undefined> {
  const ctx = await readLogoContext(db);
  if (target === "provider") return ctx.providers.get(id);
  const [entry] = await db
    .select({
      alias: modelCatalog.alias,
      provider_id: modelCatalog.providerId,
      model: modelCatalog.model,
    })
    .from(modelCatalog)
    .where(eq(modelCatalog.alias, id));
  return entry ? modelLogo(ctx, entry) : undefined;
}

export interface LogoFile {
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly sha256: string;
}

/** An uploaded override's file, or undefined (none, or a bundled icon). */
export async function readLogoFile(
  db: KaijuDb,
  target: ModelLogoTarget,
  id: string,
): Promise<LogoFile | undefined> {
  const [row] = await db
    .select({
      bytes: modelLogos.bytes,
      contentType: modelLogos.contentType,
      sha256: modelLogos.sha256,
    })
    .from(modelLogos)
    .where(eq(targetColumn(target), id));
  if (!row?.bytes || !row.contentType || !row.sha256) return undefined;
  return { bytes: row.bytes, contentType: row.contentType, sha256: row.sha256 };
}
