import {
  QuickSetupRoleError,
  QuickSetupTeamError,
  requireSkillsSetupMode,
  SetupModeOffError,
  sql,
  withQuickSetupTeam,
  type KaijuTx,
  type StoredFinding,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { setTeamSkillAccessIn } from "../access.js";
import { ensureObject } from "../kaiju-seed.js";
import { deprecateSkillIn } from "../registry/retire.js";
import { decideReviewIn, findingsDigest } from "../review.js";
import type { SkillLocation } from "../store.js";
import { sha256Hex } from "../storage.js";
import { catalogSkillInstallIn, uninstallCatalogSkillIn } from "../team-installs.js";
import { PlacementRefused, publishToCatalog } from "./catalog-publish.js";
import { evaluate, type Actor, type Evaluation, type QuickSetupDeps } from "./evaluate.js";
import type { AccessMode, ApplyResult, Batch, Change, Column } from "./types.js";

/**
 * Save of the QuickSetup grid (KOBE-993, QS-6): each change is evaluated again and applied in its
 * own transaction, one after the other; a refused change is reported and the others stay applied.
 * A change that touches a Workspace runs inside `withQuickSetupTeam` (Setup mode checked there,
 * in the same transaction) and is audited there as `quick_setup.change`; the Site admin's Save
 * stands for the Team admin's approval and the Registry's (QS-3), the scan still gates: a Caution
 * needs the digest of the findings the grid showed, a Block is refused.
 */

const SETUP_MODE_OFF = "setup_mode_off";

type Op = "installed" | "copied" | "published" | "uninstalled" | "archived" | "deprecated";

interface Ctx {
  readonly deps: QuickSetupDeps;
  readonly actor: Actor;
  readonly teamId: string | undefined;
}

const refused = (code: string, message: string): never => {
  throw new PlacementRefused({ code, message });
};

function auditChange(
  tx: KaijuTx,
  e: Evaluation,
  op: Op,
  extra: {
    readonly teamId: string | null;
    readonly targetSkillId?: string;
    readonly access?: AccessMode;
    readonly removal?: boolean;
  },
) {
  const acknowledged = e.verdict === "caution" && e.digest !== null && !extra.removal;
  return recordAudit(tx, {
    action: "quick_setup.change",
    teamId: extra.teamId,
    target: {
      op,
      from: e.from,
      to: extra.removal ? null : e.to,
      move: e.change.op === "move",
      name: e.name,
      skillId: e.change.ref.skillId,
      ...(extra.targetSkillId ? { targetSkillId: extra.targetSkillId } : {}),
      semver: e.source?.semver ?? null,
      ...(extra.access ? { access: extra.access } : {}),
      verdict: extra.removal ? null : e.verdict,
      ...(acknowledged && e.digest ? { findingsSha256: e.digest } : {}),
      ...(e.manifest?.generated && !extra.removal ? { manifestGenerated: true as const } : {}),
    },
  });
}

/** The scan gate (QS-3): Caution needs the digest the grid showed. */
function checkAcknowledged(e: Evaluation): void {
  if (e.verdict !== "caution") return;
  if (!e.change.acknowledged)
    refused("acknowledgement_required", "Acknowledge the scan's findings first.");
  if (e.change.acknowledged !== e.digest)
    refused("findings_changed", "The scan's findings changed since you looked: review them again.");
}

/** A Workspace act, or a plain transaction when no Workspace is involved. */
function inPlace<T>(
  ctx: Ctx,
  team: boolean,
  fn: (tx: KaijuTx, teamId: string | null) => Promise<T>,
) {
  if (team) {
    if (!ctx.teamId) return refused("team_required", "Choose a Workspace.");
    return withQuickSetupTeam(ctx.deps.db, ctx.teamId, "quick setup apply", (tx, t) =>
      fn(tx, t.id),
    );
  }
  // No Workspace: Setup mode is still checked (and held) in this change's own transaction (M1).
  return ctx.deps.db.transaction(async (tx) => {
    await requireSkillsSetupMode(tx);
    return fn(tx, null);
  });
}

const fromTeam = (e: Evaluation) => e.from === "team";

async function copyPackage(
  ctx: Ctx,
  tx: KaijuTx,
  e: Evaluation,
  location: SkillLocation,
): Promise<{ skillId: string; version: number }> {
  const bundle = e.bundle;
  const scan = e.scan;
  if (!bundle || !scan || !e.source)
    return refused("not_found", "That skill is not there any more.");
  const put = await ctx.deps.store.putPackage(
    location,
    {
      bundle,
      source: "zip",
      uploadedBy: ctx.actor.userId,
      scan,
      semver: e.source.semver,
    },
    { tx },
  );
  if (!put.ok) {
    const messages: Record<string, string> = {
      unchanged: `${e.name} is there already, with the same content.`,
      name_clash: `The Workspace installed a catalog skill named ${e.name}: remove it first.`,
      reserved_name: "That name belongs to one of Kaiju's own skills.",
      blocklisted: "This skill is on the site's blocklist.",
      skill_limit: "That place has reached its limit of skills.",
      version_limit: "That skill has reached its limit of versions.",
    };
    const latest = "latest" in put ? put.latest : "";
    return refused(
      put.error,
      messages[put.error] ??
        `Version ${e.source.semver} must be higher than the one already there (${latest}).`,
    );
  }
  return { skillId: put.skill.id, version: put.version.version };
}

async function placeInTeam(ctx: Ctx, e: Evaluation): Promise<ApplyResult> {
  const access = e.change.access ?? "default_on";
  return inPlace(ctx, true, async (tx, teamId) => {
    const team = teamId as string;
    if (e.change.ref.kind === "catalog") {
      const installed = await catalogSkillInstallIn(tx, {
        teamId: team,
        skillId: e.change.ref.skillId,
        userId: ctx.actor.userId,
        version: e.source?.semver ?? "",
        pinMode: "latest",
        access,
      });
      if (!installed.ok) refused(installed.code, catalogRefusalMessage(installed.code, e.name));
      await auditChange(tx, e, "installed", { teamId: team, access });
      return ok(
        e,
        "installed",
        `${e.name} is installed, ${accessLabel(access)}, tracking the latest version.`,
      );
    }
    // Mine to the Workspace: a copy, approved by the Save (QS-3), with its access (QS-5).
    const copied = await copyPackage(ctx, tx, e, { scope: "team", teamId: team });
    // The findings acknowledged in the grid are this copy's (the same bytes, scanned again):
    // the review row's digest is over them as stored.
    const stored = await tx.execute<{ findings: StoredFinding[]; skipped: string[] }>(sql`
      SELECT findings, skipped FROM team_skill_reviews
       WHERE team_id = ${team} AND skill_id = ${copied.skillId} AND version = ${copied.version}`);
    const row = stored.rows[0];
    const decided = await decideReviewIn(tx, team, copied, {
      status: "approved",
      note: "Approved by a Site admin's QuickSetup Save.",
      reviewerId: ctx.actor.userId,
      ...(e.verdict === "caution" && row ? { acknowledgedFindings: findingsDigest(row) } : {}),
    });
    if (!decided.ok) refused(decided.error, "The copy could not be approved for the Workspace.");
    const set = await setTeamSkillAccessIn(tx, {
      teamId: team,
      skillId: copied.skillId,
      access,
      mayRequire: true,
    });
    if (!set.ok)
      refused(
        set.code,
        set.code === "offer_limit"
          ? "The Workspace has too many skills that load for everyone: choose Available."
          : "The access could not be set.",
      );
    await auditChange(tx, e, "copied", { teamId: team, targetSkillId: copied.skillId, access });
    return ok(e, "copied", `${e.name} is copied to the Workspace, ${accessLabel(access)}.`);
  });
}

async function placeInMine(ctx: Ctx, e: Evaluation): Promise<ApplyResult> {
  return inPlace(ctx, fromTeam(e) && e.change.ref.kind === "team_skill", async (tx, teamId) => {
    const copied = await copyPackage(ctx, tx, e, {
      scope: "personal",
      ownerUserId: ctx.actor.userId,
    });
    await auditChange(tx, e, "copied", { teamId, targetSkillId: copied.skillId });
    return ok(e, "copied", `${e.name} is copied to your personal skills.`);
  });
}

async function placeInCatalog(ctx: Ctx, e: Evaluation): Promise<ApplyResult> {
  const { bundle, scan, source } = e;
  if (!bundle || !scan || !source) return refused("not_found", "That skill is not there any more.");
  // Bytes before records, as every catalog version (content-addressed: shared, never overwritten).
  const runtimeKey = await ensureObject(ctx.deps.blobs, bundle.zip, sha256Hex(bundle.zip));
  const packageKey = bundle.packageZip
    ? await ensureObject(ctx.deps.blobs, bundle.packageZip, bundle.packageHash)
    : null;
  return inPlace(ctx, e.change.ref.kind === "team_skill", async (tx, teamId) => {
    const published = await publishToCatalog(tx, {
      bundle,
      scan,
      semver: bundle.manifest?.version ?? source.semver,
      userId: ctx.actor.userId,
      keys: { runtimeKey, packageKey },
      from: {
        scope: teamId ? "team" : "personal",
        teamId,
        skillId: e.change.ref.skillId,
        seq: source.seq,
        semver: source.semver,
      },
    });
    await auditChange(tx, e, "published", { teamId, targetSkillId: published.skillId });
    return ok(e, "published", `${e.name} is published in the Catalog.`);
  });
}

/** Removes the tile from its column (a remove, or the second half of a move). */
async function removeFrom(ctx: Ctx, e: Evaluation): Promise<ApplyResult> {
  const { ref } = e.change;
  if (ref.kind === "personal")
    return ok(e, "kept", `${e.name} stays in your personal skills (they are never removed here).`);
  if (ref.kind === "catalog")
    return inPlace(ctx, false, async (tx) => {
      const r = await deprecateSkillIn(tx, { skillId: ref.skillId, actor: ctx.actor });
      if (!r.ok)
        refused(
          r.code,
          r.code === "wrong_state" ? `${e.name} is deprecated already.` : "Not found.",
        );
      await auditChange(tx, e, "deprecated", { teamId: null, removal: true });
      return ok(e, "deprecated", `${e.name} is deprecated in the Catalog: no new installs.`);
    });
  return inPlace(ctx, true, async (tx, teamId) => {
    const team = teamId as string;
    if (ref.kind === "team_install") {
      const r = await uninstallCatalogSkillIn(tx, {
        teamId: team,
        skillId: ref.skillId,
        userId: ctx.actor.userId,
      });
      if (!r.ok) refused(r.code, "It is not installed in the Workspace any more.");
      await auditChange(tx, e, "uninstalled", { teamId: team, removal: true });
      return ok(e, "removed", `${e.name} is removed from the Workspace.`);
    }
    const archived = await tx.execute(sql`
      UPDATE team_skills SET archived_at = now(), access = 'available', offer_to_all = false,
             updated_at = now()
       WHERE team_id = ${team} AND id = ${ref.skillId} AND archived_at IS NULL
      RETURNING id`);
    if (archived.rows.length === 0) refused("not_found", "That skill is not there any more.");
    await auditChange(tx, e, "archived", { teamId: team, removal: true });
    return ok(e, "archived", `${e.name} is archived in the Workspace.`);
  });
}

function place(ctx: Ctx, e: Evaluation, to: Column): Promise<ApplyResult> {
  checkAcknowledged(e);
  if (to === "team") return placeInTeam(ctx, e);
  if (to === "mine") return placeInMine(ctx, e);
  return placeInCatalog(ctx, e);
}

async function applyOne(ctx: Ctx, change: Change): Promise<ApplyResult> {
  const e = await evaluate(ctx.deps, ctx.actor, ctx.teamId, change);
  if (e.refusal) return { id: change.id, ok: false, ...e.refusal };
  if (change.op === "remove" || !change.to) return removeFrom(ctx, e);
  // A Workspace's install moved to the Catalog: it is there already, so only the removal is left.
  if (change.ref.kind === "team_install" && change.to === "catalog") return removeFrom(ctx, e);
  const placed = await place(ctx, e, change.to);
  if (change.op !== "move") return placed;
  const removed = await removeFrom(ctx, e).catch((err: unknown) => failure(change.id, err));
  return removed.ok
    ? { ...placed, message: `${placed.message} ${removed.message}` }
    : {
        // The placement stays applied; only the removal is left to retry.
        id: change.id,
        ok: false,
        code: "partly_done",
        message: `${placed.message} But it was not removed from its column: ${removed.message}`,
      };
}

function failure(id: string, err: unknown): ApplyResult {
  if (err instanceof PlacementRefused) return { id, ok: false, ...err.refusal };
  if (
    err instanceof SetupModeOffError ||
    err instanceof QuickSetupTeamError ||
    err instanceof QuickSetupRoleError
  )
    return { id, ok: false, code: err.code, message: err.message };
  throw err;
}

export async function applyBatch(
  deps: QuickSetupDeps,
  actor: Actor,
  batch: Batch,
): Promise<ApplyResult[]> {
  const ctx: Ctx = { deps, actor, teamId: batch.teamId };
  const results: ApplyResult[] = [];
  let off = false;
  for (const change of batch.changes) {
    // Setup mode turned off partway: nothing after that is applied.
    const result = off
      ? { id: change.id, ok: false, code: SETUP_MODE_OFF, message: new SetupModeOffError().message }
      : await applyOne(ctx, change).catch((err: unknown) => failure(change.id, err));
    if (result.code === SETUP_MODE_OFF) off = true;
    results.push(result);
  }
  return results;
}

const ok = (e: Evaluation, code: string, message: string): ApplyResult => ({
  id: e.change.id,
  ok: true,
  code,
  message,
});

const ACCESS_LABELS: Record<AccessMode, string> = {
  required: "Required",
  default_on: "On by default",
  available: "Available",
  hidden: "Hidden",
};
const accessLabel = (a: AccessMode) => ACCESS_LABELS[a];

function catalogRefusalMessage(code: string, name: string): string {
  switch (code) {
    case "name_clash":
      return `The Workspace has its own skill named ${name}: archive it first.`;
    case "blocked":
      return `The Workspace blocks ${name}.`;
    case "not_installable":
    case "no_version":
      return `${name} has no version that can be installed.`;
    default:
      return `${name} could not be installed.`;
  }
}
