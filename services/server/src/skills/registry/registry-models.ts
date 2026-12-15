import {
  and,
  bumpModelsConfig,
  eq,
  inArray,
  modelCatalog,
  teamModels,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";

/**
 * The Registry Workspace's models (KOBE-995, Chris 2026-12-12): re-runs need a default model to
 * run on and the Site judge to judge with, both enabled there. Creating the Registry Workspace
 * enables the Site judge and the default model named with it (that one the Workspace default;
 * without one the judge is), and a later Site judge change enables the new judge there too.
 * Nothing is ever disabled here: the Registry Workspace's admin manages its models as any team's.
 */
export interface RegistryModel {
  readonly alias: string;
  /** Make it the Workspace default; `ifNone`: only when the Workspace has no default yet. */
  readonly makeDefault: boolean | "ifNone";
}

/**
 * Enables `wanted` in the Registry Workspace, inside the caller's `withTeam` transaction for that
 * team. Aliases not in the catalog are skipped; one audit event per change, as a team admin's.
 */
export async function enableInRegistryTeam(
  tx: KaijuTx,
  teamId: string,
  wanted: readonly RegistryModel[],
  userId: string,
): Promise<number> {
  const aliases = [...new Set(wanted.map((m) => m.alias))];
  if (aliases.length === 0) return 0;
  // FOR SHARE: a catalog entry can't be removed until this commits (as `setTeamModel`).
  const known = new Set(
    (
      await tx
        .select({ alias: modelCatalog.alias })
        .from(modelCatalog)
        .where(inArray(modelCatalog.alias, aliases))
        .for("share")
    ).map((r) => r.alias),
  );
  let changed = 0;
  for (const m of wanted) {
    if (!known.has(m.alias)) continue;
    const rows = await tx
      .select({ alias: teamModels.alias, isDefault: teamModels.isDefault })
      .from(teamModels)
      .where(eq(teamModels.teamId, teamId))
      .for("update");
    const before = rows.find((r) => r.alias === m.alias);
    const hasDefault = rows.some((r) => r.isDefault);
    const wantDefault = m.makeDefault === "ifNone" ? !hasDefault : m.makeDefault;
    if (before && (before.isDefault || !wantDefault)) continue;
    if (wantDefault && hasDefault) {
      await tx
        .update(teamModels)
        .set({ isDefault: false })
        .where(and(eq(teamModels.teamId, teamId), eq(teamModels.isDefault, true)));
    }
    await tx
      .insert(teamModels)
      .values({ teamId, alias: m.alias, isDefault: wantDefault, enabledBy: userId })
      .onConflictDoUpdate({
        target: [teamModels.teamId, teamModels.alias],
        set: { isDefault: wantDefault },
      });
    await recordAudit(tx, {
      action: "models.team.changed",
      teamId,
      target: { alias: m.alias, enabled: true, isDefault: wantDefault },
    });
    changed += 1;
  }
  if (changed > 0) await bumpModelsConfig(tx);
  return changed;
}
