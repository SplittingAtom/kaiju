import { unzipSync } from "fflate";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import type { BlobStore } from "../../retention/blobs.js";
import { readVerified } from "../blob-read.js";
import { isBlocked } from "../blocklist.js";
import { nameIn, renamed } from "./fork.js";
import { createDraft, type DraftContext } from "./service.js";
import type { StartResult } from "./starts.js";

/**
 * Copy to Workbench (KOBE-1020, Skills over MCP MS-1, spec docs/specs/mcp-skills.md §5.1): an
 * admin turns an approved version of a connector skill into an ordinary private draft. The copy is
 * the package the Site admin reviewed (the connector's own files, under the skill's own name), is
 * detached (nothing is ever fetched or updated from the connector afterwards) and records where
 * it came from: the draft's parent is the Catalog version copied and carries `origin`
 * `{kind: "connector", connectorId, uri, manifestHash}`, taken from the stored version, never from
 * the request. Like Fork, but no install is needed: connector skills are installed by their
 * connector, and a copy works whatever the Workspace's install state.
 */

export type CopyResult =
  | StartResult
  | {
      readonly ok: false;
      readonly error: "source_not_found" | "source_unavailable" | "blocklisted";
    };

interface Found {
  readonly name: string;
  readonly semver: string;
  readonly runtimeHash: string;
  readonly packageHash: string;
  readonly packageKey: string | null;
  readonly runtimeKey: string | null;
  readonly runtimeSize: number | null;
  readonly source: Record<string, unknown>;
  readonly blocked: boolean;
}

async function approvedVersion(
  ctx: DraftContext,
  skillId: string,
  semver: string | undefined,
): Promise<Found | null> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const res = await tx.execute<{
      name: string;
      semver: string;
      runtime_hash: string;
      package_hash: string;
      package_storage_key: string | null;
      runtime_storage_key: string | null;
      runtime_size_bytes: number | null;
      source: Record<string, unknown>;
    }>(sql`
      SELECT s.name, v.semver, v.runtime_hash, v.package_hash, v.package_storage_key,
             v.runtime_storage_key, v.runtime_size_bytes, v.source
        FROM registry_skills s JOIN registry_versions v ON v.skill_id = s.id
       WHERE s.id = ${skillId} AND s.publisher = 'connector' AND s.status <> 'archived'
         AND v.state = 'approved' AND v.suspended_at IS NULL
         ${semver === undefined ? sql`` : sql`AND v.semver = ${semver}`}
       ORDER BY v.seq DESC LIMIT 1`);
    const v = res.rows[0];
    if (!v) return null;
    return {
      name: v.name,
      semver: v.semver,
      runtimeHash: v.runtime_hash,
      packageHash: v.package_hash,
      packageKey: v.package_storage_key,
      runtimeKey: v.runtime_storage_key,
      runtimeSize: v.runtime_size_bytes,
      source: v.source,
      blocked: await isBlocked(tx, v.runtime_hash),
    };
  });
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export async function copyConnectorSkill(
  ctx: DraftContext,
  deps: { readonly db: KaijuDb; readonly blobs: BlobStore },
  request: {
    readonly skillId: string;
    readonly semver?: string | undefined;
    readonly name?: string | undefined;
  },
): Promise<CopyResult> {
  const found = await approvedVersion(ctx, request.skillId, request.semver);
  if (!found) return { ok: false, error: "source_not_found" };
  if (found.blocked) return { ok: false, error: "blocklisted" };
  const packaged = found.packageKey !== null;
  const key = found.packageKey ?? found.runtimeKey;
  if (!key) return { ok: false, error: "source_unavailable" };
  const bytes = await readVerified(
    deps.blobs,
    key,
    packaged ? found.packageHash : found.runtimeHash,
    packaged ? null : found.runtimeSize,
  );
  if (!bytes) return { ok: false, error: "source_unavailable" };
  const files = new Map(Object.entries(unzipSync(bytes)));
  // Kaiju writes provenance.json itself on export; a copy never carries one (authored content).
  files.delete("provenance.json");
  const original = nameIn(files);
  const target = request.name ?? original;
  if (!target) return { ok: false, error: "source_unavailable" };
  const origin = {
    kind: "connector" as const,
    connectorId: str(found.source.connector_id),
    uri: str(found.source.uri),
    manifestHash: str(found.source.manifest_hash),
  };
  return createDraft(ctx, {
    name: target,
    startedFrom: "fork",
    parentRef: {
      kind: "catalog",
      skillId: request.skillId,
      semver: found.semver,
      hash: found.runtimeHash,
      origin,
    },
    files: target === original ? files : renamed(files, target),
    alsoRecord: (tx, draft) =>
      recordAudit(tx, {
        action: "skill.catalog.copied_to_workbench",
        teamId: ctx.teamId,
        target: {
          draftId: draft.id,
          skillId: request.skillId,
          name: found.name,
          semver: found.semver,
          origin,
        },
      }).then(() => undefined),
  });
}
