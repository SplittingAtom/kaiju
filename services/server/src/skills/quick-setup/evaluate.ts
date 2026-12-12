import type { ScanResult } from "@kaiju/skill-scanner";
import { withQuickSetupTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { SiteRole } from "../../authz/permissions.js";
import type { BlobStore } from "../../retention/blobs.js";
import type { ValidBundle } from "../bundle.js";
import { findingsDigest, scanCanonicalZip, storedScan } from "../review.js";
import { scanIncomplete, ScanBusyError } from "../scan-pool.js";
import type { SkillStore } from "../skill-store.js";
import { catalogNameRefusal } from "./catalog-publish.js";
import { manifestFields, proposedManifest, readPackage, withManifest } from "./package.js";
import { sourceOf, type Source } from "./source.js";
import {
  columnOf,
  type Change,
  type Column,
  type ManifestFields,
  type PreviewFinding,
  type PreviewItem,
  type Refusal,
  type Verdict,
} from "./types.js";

/**
 * What one QuickSetup change would do (KOBE-993): its source, and for a placement the package it
 * places (with the generated kaiju.skill.yaml for the Catalog, QS-4), scanned as it would be
 * stored, so the grid shows the verdict and the findings to acknowledge (QS-3). Workspace sources
 * are read through `withQuickSetupTeam`. Apply evaluates again: what is stored is what was scanned.
 */

export interface QuickSetupDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore;
  readonly store: SkillStore;
}

export interface Actor {
  readonly userId: string;
  readonly siteRole: SiteRole;
}

export interface Evaluation {
  readonly change: Change;
  readonly from: Column;
  readonly to: Column | null;
  readonly source: Source | null;
  readonly name: string;
  /** The package to place (add and move, except a Catalog tile's move out of a Workspace). */
  readonly bundle: ValidBundle | null;
  readonly scan: ScanResult | null;
  readonly verdict: Verdict | null;
  readonly digest: string | null;
  readonly manifest: { readonly generated: boolean; readonly fields: ManifestFields } | null;
  readonly refusal: Refusal | null;
}

const refusal = (code: string, message: string): Refusal => ({ code, message });

/** Reads in the source's place: the Workspace (QuickSetup visit) or a plain transaction. */
export function inSourcePlace<T>(
  deps: QuickSetupDeps,
  change: Change,
  teamId: string | undefined,
  fn: (tx: KaijuTx) => Promise<T>,
): Promise<T> {
  const team = change.ref.kind === "team_install" || change.ref.kind === "team_skill";
  if (team && teamId)
    return withQuickSetupTeam(deps.db, teamId, "quick setup read", (tx) => fn(tx));
  return deps.db.transaction(fn);
}

export async function evaluate(
  deps: QuickSetupDeps,
  actor: Actor,
  teamId: string | undefined,
  change: Change,
): Promise<Evaluation> {
  const from = columnOf(change.ref.kind);
  const to = change.to ?? null;
  const source = await inSourcePlace(deps, change, teamId, (tx) =>
    sourceOf(tx, change.ref, { userId: actor.userId, teamId }),
  );
  const base: Evaluation = {
    change,
    from,
    to,
    source,
    name: source?.name ?? "",
    bundle: null,
    scan: null,
    verdict: null,
    digest: null,
    manifest: null,
    refusal: null,
  };
  if (!source)
    return { ...base, refusal: refusal("not_found", "That skill is not there any more.") };
  if (change.op === "remove") {
    if (from === "mine")
      return {
        ...base,
        refusal: refusal(
          "not_supported",
          "Personal skills are kept: QuickSetup doesn't remove them.",
        ),
      };
    return base;
  }
  // A Workspace's install is a catalog skill already: moving it to the Catalog only uninstalls it.
  if (change.ref.kind === "team_install" && to === "catalog")
    return change.op === "move"
      ? base
      : { ...base, refusal: refusal("already_there", `${source.name} is in the Catalog already.`) };
  return { ...base, ...(await placement(deps, actor, change, source, to)) };
}

async function placement(
  deps: QuickSetupDeps,
  actor: Actor,
  change: Change,
  source: Source,
  to: Column | null,
): Promise<Partial<Evaluation>> {
  const read = await readPackage(deps.blobs, source.stored);
  if (!read.ok) return { refusal: read.refusal };
  let bundle = read.bundle;
  let manifest: Evaluation["manifest"] = null;
  if (to === "catalog") {
    const taken = await deps.db.transaction((tx) => catalogNameRefusal(tx, bundle.name));
    if (taken) return { refusal: taken };
    if (bundle.manifest) manifest = { generated: false, fields: manifestFields(bundle.manifest) };
    else {
      const fields = change.manifest ?? proposedManifest(bundle);
      const built = withManifest(bundle, fields);
      if (!built.ok) return { manifest: { generated: true, fields }, refusal: built.refusal };
      bundle = built.bundle;
      manifest = { generated: true, fields };
    }
  }
  let scan: ScanResult;
  try {
    scan = await scanCanonicalZip(bundle.packageZip ?? bundle.zip, { owner: actor.userId });
  } catch (err) {
    if (!(err instanceof ScanBusyError)) throw err;
    return {
      bundle,
      manifest,
      refusal: refusal("scan_busy", "Skill scanning is busy. Try again shortly."),
    };
  }
  if (scanIncomplete(scan))
    return {
      bundle,
      manifest,
      refusal: refusal("scan_incomplete", "The skill's scan couldn't finish. Try again."),
    };
  const digest = findingsDigest(storedScan(scan));
  const done = { bundle, manifest, scan, verdict: scan.verdict, digest };
  if (scan.verdict === "block")
    return {
      ...done,
      refusal: refusal("scan_block", "The scanner blocks this skill: it can't be placed."),
    };
  return done;
}

/** The preview the grid shows for an evaluation (QS-6). */
export function previewOf(e: Evaluation): PreviewItem {
  const findings: PreviewFinding[] = (e.scan?.findings ?? []).map((f) => ({
    severity: f.severity,
    rule: f.rule,
    file: f.file,
    line: f.line > 0 ? f.line : null,
    message: f.excerpt,
  }));
  return {
    id: e.change.id,
    op: e.change.op,
    name: e.name,
    from: e.from,
    to: e.to,
    verdict: e.verdict,
    findings,
    findingsDigest: e.digest,
    manifest: e.manifest,
    refusal: e.refusal,
  };
}

export async function previewBatch(
  deps: QuickSetupDeps,
  actor: Actor,
  teamId: string | undefined,
  changes: readonly Change[],
): Promise<PreviewItem[]> {
  const out: PreviewItem[] = [];
  for (const change of changes) out.push(previewOf(await evaluate(deps, actor, teamId, change)));
  return out;
}
