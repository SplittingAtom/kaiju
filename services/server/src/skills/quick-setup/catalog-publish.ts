import { PROVENANCE_API_VERSION } from "@kaiju/protocol";
import type { ScanResult } from "@kaiju/skill-scanner";
import { sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { blockedAmong } from "../blocklist.js";
import type { ValidBundle } from "../bundle.js";
import { scanDocument } from "../kaiju-seed.js";
import { isKaijuOwnedName } from "../registry/names.js";
import { sha256Hex } from "../storage.js";
import type { Refusal } from "./types.js";

/**
 * A QuickSetup Catalog placement (KOBE-993, QS-3/QS-4): the skill becomes a new catalog skill with
 * one version published by the Site admin as publisher `site` (as a Site console draft is,
 * KOBE-495): approved without a Registry review, the admin its submitter, nobody its reviewer
 * (the database's `registry_versions_site_publisher`). Only for a name the Catalog does not have
 * (a newer version of a catalog skill goes through Promote to Site or a Site draft), never for a
 * name Kaiju reserves, a blocklisted package or a Block scan. Bytes go to the catalog's
 * content-addressed store first (`keys`), as every catalog version's.
 */

export class PlacementRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message);
  }
}

export interface CatalogPlacement {
  readonly bundle: ValidBundle;
  readonly scan: ScanResult;
  readonly semver: string;
  readonly userId: string;
  readonly keys: { readonly runtimeKey: string; readonly packageKey: string | null };
  /** Where it came from, for its provenance. */
  readonly from: {
    readonly scope: "team" | "personal";
    readonly teamId: string | null;
    readonly skillId: string;
    readonly seq: number;
    readonly semver: string;
  };
}

/** Why the Catalog can't take `name`, or null. */
export async function catalogNameRefusal(tx: KaijuTx, name: string): Promise<Refusal | null> {
  if (await isKaijuOwnedName(tx, name))
    return { code: "reserved_name", message: "That name belongs to one of Kaiju's own skills." };
  const { rows } = await tx.execute(sql`SELECT 1 FROM registry_skills WHERE name = ${name}`);
  return rows.length > 0
    ? {
        code: "already_there",
        message: `A Catalog skill named ${name} already exists. Publish new versions through Promote to Site.`,
      }
    : null;
}

export async function publishToCatalog(
  tx: KaijuTx,
  p: CatalogPlacement,
): Promise<{ readonly skillId: string; readonly versionId: string }> {
  const { bundle, scan } = p;
  const name = bundle.name;
  const nameRefusal = await catalogNameRefusal(tx, name);
  if (nameRefusal) throw new PlacementRefused(nameRefusal);
  if (scan.verdict === "block")
    throw new PlacementRefused({
      code: "scan_block",
      message: "The scanner blocks this skill: it can't be placed.",
    });
  const runtimeHash = sha256Hex(bundle.zip);
  if ((await blockedAmong(tx, [runtimeHash, bundle.packageHash])).length > 0)
    throw new PlacementRefused({
      code: "blocklisted",
      message: "This skill is on the site's blocklist.",
    });
  const summary = (bundle.manifest?.summary ?? bundle.description).slice(0, 280);
  const skill = await tx.execute<{ id: string }>(sql`
    INSERT INTO registry_skills (name, summary, publisher)
    VALUES (${name}, ${summary}, 'maintainer') RETURNING id`);
  const skillId = skill.rows[0]?.id;
  if (!skillId) throw new Error("registry skill insert returned no row");
  const now = new Date();
  const provenance = {
    apiVersion: PROVENANCE_API_VERSION,
    publisher: "site",
    name,
    version: p.semver,
    hashes: { runtime: runtimeHash, package: bundle.packageHash },
    publishedBy: { userId: p.userId, at: now.toISOString() },
    quickSetup: { ...p.from },
    previous: null,
    scan: {
      scanner: {
        name: "kaiju-skill-scanner",
        version: scan.ruleSetVersion,
        rulesVersion: scan.ruleSetVersion,
      },
      verdict: scan.verdict,
      findings: scan.findings.map(({ category, rule, file, line }) => ({
        category,
        rule,
        file,
        line,
      })),
    },
    createdAt: now.toISOString(),
  };
  const verdict = scan.verdict === "caution" ? "caution" : "pass";
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO registry_versions (skill_id, publisher, semver, seq, runtime_hash, package_hash,
      runtime_storage_key, runtime_size_bytes, package_storage_key, manifest, provenance, source,
      scan, verdict, state, submitted_by, submitted_at, approved_at)
    VALUES (${skillId}, 'site', ${p.semver}, 1, ${runtimeHash}, ${bundle.packageHash},
      ${p.keys.runtimeKey}, ${bundle.zip.length}, ${p.keys.packageKey},
      ${JSON.stringify(bundle.manifest ?? {})}::jsonb, ${JSON.stringify(provenance)}::jsonb,
      ${JSON.stringify({ publisher: "site", publishedBy: p.userId, quickSetup: true })}::jsonb,
      ${JSON.stringify(scanDocument(scan))}::jsonb, ${verdict}::scan_verdict, 'approved',
      ${p.userId}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    RETURNING id`);
  const versionId = inserted.rows[0]?.id;
  if (!versionId) throw new Error("registry version insert returned no row");
  await recordAudit(tx, {
    action: "registry.version_published",
    target: {
      registryVersionId: versionId,
      skillId,
      name,
      semver: p.semver,
      publisher: "site",
      publishedBy: p.userId,
      verdict,
      runtimeHash,
      previousPublisher: null,
      previousSemver: null,
    },
  });
  return { skillId, versionId };
}
