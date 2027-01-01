import { sql, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { BlobStore } from "../../retention/blobs.js";
import { readVerified } from "../blob-read.js";
import { validateZipBundle } from "../bundle.js";
import type { KaijuPackage } from "../kaiju-packages.js";
import { STORED_PACKAGE_LIMITS } from "../limits.js";

/** What a Skills Repo's last check kept of a skill it offers (KOBE-1188): enough to read it back. */
export interface OfferedRef {
  readonly name: string;
  readonly semver: string;
  readonly packageHash: string;
  readonly key: string;
  readonly size: number;
  readonly entryId: string;
  readonly repo: { readonly id: string; readonly url: string };
  readonly commit: string;
}

interface OfferedRow extends Record<string, unknown> {
  entry_id: string;
  repo_id: string;
  url: string;
  commit: string;
  name: string;
  semver: string;
  hash: string;
  key: string;
  size: number;
}

const SELECT = sql`
  SELECT e.id AS entry_id, r.id AS repo_id, r.url, e.commit, e.name, e.semver,
         e.package_hash AS hash, e.package_storage_key AS key, e.package_size_bytes AS size
    FROM skill_repo_entries e JOIN skill_repos r ON r.id = e.repo_id`;

const ref = (r: OfferedRow | undefined): OfferedRef | null =>
  r
    ? {
        name: r.name,
        semver: r.semver,
        packageHash: r.hash,
        key: r.key,
        size: r.size,
        entryId: r.entry_id,
        repo: { id: r.repo_id, url: r.url },
        commit: r.commit,
      }
    : null;

/**
 * A higher version of one of Kaiju's skills in the Site Skills Repo, if the last check found one
 * and the repository is on.
 */
export async function offeredKaijuVersion(
  db: KaijuDb | KaijuTx,
  name: string,
): Promise<OfferedRef | null> {
  const { rows } = await db.execute<OfferedRow>(sql`${SELECT}
     WHERE r.kind = 'site' AND r.enabled AND e.name = ${name} AND e.state = 'newer'`);
  return ref(rows[0]);
}

/**
 * An entry while it still offers the package an admin was shown. One a Site admin rejected can still
 * be approved: the rejection only stops it being offered (KOBE-1192).
 */
export async function offeredEntry(
  db: KaijuDb,
  repoId: string,
  shown: { readonly id: string; readonly packageHash: string },
): Promise<OfferedRef | null> {
  const { rows } = await db.execute<OfferedRow>(sql`${SELECT}
     WHERE r.id = ${repoId} AND r.enabled AND e.id = ${shown.id}
       AND e.package_hash = ${shown.packageHash} AND e.state IN ('new', 'newer', 'rejected')`);
  return ref(rows[0]);
}

/** The kept package, verified against its hash and checked again; null when its bytes are gone. */
export async function readOffered(
  blobs: BlobStore,
  ref: OfferedRef,
): Promise<(KaijuPackage & { readonly zip: Uint8Array }) | null> {
  const zip = await readVerified(blobs, ref.key, ref.packageHash, ref.size);
  if (!zip) return null;
  const checked = validateZipBundle(zip, STORED_PACKAGE_LIMITS);
  if (!checked.ok) throw new Error(`skills repo: a kept package is refused: ${checked.error.code}`);
  const { manifest, name, packageHash } = checked.value;
  if (!manifest || name !== ref.name || packageHash !== ref.packageHash)
    throw new Error("skills repo: a kept package is not the one its row names");
  return { name, semver: manifest.version, manifest, bundle: checked.value, zip };
}
