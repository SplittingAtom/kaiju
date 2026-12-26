import {
  and,
  bumpModelsConfig,
  eq,
  gatewayProviderName,
  modelCatalog,
  modelProviders,
  sql,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { DictationProvider } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";

/**
 * The Site setting **Dictation** (KOBE-1070, decided by Chris 2026-12-23): where composer
 * dictation is transcribed. `browser` (the default, and whatever a missing or unreadable row
 * says): the browser's own speech recognition, as before. `site_model`: the recording goes to the
 * server and through the model gateway to the catalog's transcription model named by
 * {@link DICTATION_MODEL_KEY}, on the member's budget. Two `site_settings` keys, no migration.
 */
export const DICTATION_PROVIDER_KEY = "dictation.provider";
/** The catalog alias of the transcription model (`model_catalog.capability = 'transcription'`). */
export const DICTATION_MODEL_KEY = "dictation.model_alias";

type Reader = Pick<KaijuTx, "execute">;

export interface DictationSettings {
  readonly provider: DictationProvider;
  readonly modelAlias: string | null;
}

export async function readDictationSettings(db: Reader): Promise<DictationSettings> {
  const res = await db.execute<{ key: string; value: string }>(sql`
    SELECT key, value FROM public.site_settings
     WHERE key IN (${DICTATION_PROVIDER_KEY}, ${DICTATION_MODEL_KEY})`);
  const value = (key: string) => res.rows.find((r) => r.key === key)?.value;
  const alias = value(DICTATION_MODEL_KEY);
  return {
    provider: value(DICTATION_PROVIDER_KEY) === "site_model" ? "site_model" : "browser",
    modelAlias: alias === undefined || alias === "" ? null : alias,
  };
}

/** The transcription model a dictation call uses: its gateway id and label. */
export interface DictationModel {
  readonly alias: string;
  readonly gatewayModel: string;
  readonly label: string;
}

/** A catalog alias of a transcription model, or undefined (absent, or a chat model). */
export async function transcriptionModel(
  db: KaijuDb | KaijuTx,
  alias: string,
): Promise<DictationModel | undefined> {
  const [row] = await db
    .select({
      alias: modelCatalog.alias,
      model: modelCatalog.model,
      label: modelCatalog.label,
      providerId: modelCatalog.providerId,
      kind: modelProviders.kind,
    })
    .from(modelCatalog)
    .innerJoin(modelProviders, eq(modelProviders.id, modelCatalog.providerId))
    .where(and(eq(modelCatalog.alias, alias), eq(modelCatalog.capability, "transcription")));
  if (!row) return undefined;
  return {
    alias: row.alias,
    gatewayModel: `${gatewayProviderName(row.providerId, row.kind)}/${row.model}`,
    label: row.label ?? row.alias,
  };
}

/**
 * The model dictation uses now: only while the Site chose `site_model` and its alias is still a
 * transcription model in the catalog. Undefined means browser dictation.
 */
export async function activeDictationModel(
  db: KaijuDb | KaijuTx,
): Promise<DictationModel | undefined> {
  const settings = await readDictationSettings(db);
  if (settings.provider !== "site_model" || settings.modelAlias === null) return undefined;
  return transcriptionModel(db, settings.modelAlias);
}

export type DictationSettingsProblem = "model_required" | "not_a_transcription_model";

/** Checks a change against the stored settings; undefined when it may be stored. */
export async function dictationSettingsProblem(
  tx: KaijuTx,
  change: { readonly provider?: DictationProvider; readonly modelAlias?: string | null },
): Promise<DictationSettingsProblem | undefined> {
  const before = await readDictationSettings(tx);
  const provider = change.provider ?? before.provider;
  const alias = change.modelAlias === undefined ? before.modelAlias : change.modelAlias;
  if (change.modelAlias !== undefined && change.modelAlias !== null) {
    if (!(await transcriptionModel(tx, change.modelAlias))) return "not_a_transcription_model";
  }
  if (provider === "site_model" && alias === null) return "model_required";
  return undefined;
}

async function put(tx: KaijuTx, key: string, value: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
}

/**
 * Stores the change (checked first with {@link dictationSettingsProblem}), each changed value
 * audited as `site.settings.updated`, and bumps the models config so the gateway sync adds (or
 * drops) the transcription model on every member's virtual key.
 */
export async function storeDictationSettings(
  tx: KaijuTx,
  change: { readonly provider?: DictationProvider; readonly modelAlias?: string | null },
): Promise<void> {
  const before = await readDictationSettings(tx);
  let changed = false;
  if (change.modelAlias !== undefined && change.modelAlias !== before.modelAlias) {
    await put(tx, DICTATION_MODEL_KEY, change.modelAlias ?? "");
    await recordAudit(tx, {
      action: "site.settings.updated",
      target: { setting: "dictation_model_alias", value: change.modelAlias ?? "none" },
    });
    changed = true;
  }
  if (change.provider !== undefined && change.provider !== before.provider) {
    await put(tx, DICTATION_PROVIDER_KEY, change.provider);
    await recordAudit(tx, {
      action: "site.settings.updated",
      target: { setting: "dictation_provider", value: change.provider },
    });
    changed = true;
  }
  if (changed) await bumpModelsConfig(tx);
}
