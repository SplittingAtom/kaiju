import { unzipSync } from "fflate";
import {
  canonicalZip,
  isManifestPath,
  kaijuSkillManifestSchema,
  MANIFEST_PATH,
  type KaijuSkillManifest,
} from "@kaiju/protocol";
import type { BlobStore } from "../../retention/blobs.js";
import { readVerified } from "../blob-read.js";
import { validateZipBundle, type ValidBundle } from "../bundle.js";
import { manifestFromSeed, manifestYaml } from "../manifest/index.js";
import { cleanSummary } from "../manifest/parse.js";
import { sha256Hex } from "../storage.js";
import type { ManifestFields, Refusal } from "./types.js";

/**
 * Bytes of a QuickSetup source (KOBE-993): a stored version's package, read and verified against
 * the hashes its row names, and validated again as an upload is. The runtime zip it gives must be
 * the version's own (its content hash), so a version stored before the package contract (it can't
 * be exported until saved again) is refused, never placed under a hash it doesn't have.
 */

export interface StoredPackage {
  /** The package zip's key and hash, or the runtime zip's when the version has no package zip. */
  readonly key: string;
  readonly hash: string;
  readonly size: number | null;
  /** The runtime (content) hash the version names. */
  readonly runtimeHash: string;
}

export type BundleResult =
  | { readonly ok: true; readonly bundle: ValidBundle }
  | { readonly ok: false; readonly refusal: Refusal };

const LEGACY: Refusal = {
  code: "legacy",
  message: "This version was saved before the package format: save it again, then place it.",
};

export async function readPackage(blobs: BlobStore, stored: StoredPackage): Promise<BundleResult> {
  const bytes = await readVerified(blobs, stored.key, stored.hash, stored.size);
  if (!bytes)
    return {
      ok: false,
      refusal: { code: "unavailable", message: "The skill's stored package is missing." },
    };
  const valid = validateZipBundle(bytes);
  if (!valid.ok) return { ok: false, refusal: LEGACY };
  if (sha256Hex(valid.value.zip) !== stored.runtimeHash) return { ok: false, refusal: LEGACY };
  return { ok: true, bundle: valid.value };
}

/** The minimal kaiju.skill.yaml QuickSetup proposes for a skill without one (QS-4). */
export function proposedManifest(bundle: ValidBundle): ManifestFields {
  const license = stringField(bundle.frontmatter.license);
  return {
    summary: cleanSummary(bundle.description) || bundle.name,
    version: "1.0.0",
    license:
      license && /^[A-Za-z0-9][A-Za-z0-9.+\-:() ]{0,63}$/.test(license) ? license : "Proprietary",
    changelog: "Published via QuickSetup",
  };
}

/** The bundle's own manifest as the grid shows it. */
export function manifestFields(manifest: KaijuSkillManifest): ManifestFields {
  return {
    summary: manifest.summary,
    version: manifest.version,
    license: manifest.license ?? "Proprietary",
    changelog: manifest.changelog ?? "Published via QuickSetup",
  };
}

const stringField = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * The bundle with a kaiju.skill.yaml written from `fields` (it had none): the package files plus
 * the manifest, validated again. Refused when the result is not a valid package.
 */
export function withManifest(bundle: ValidBundle, fields: ManifestFields): BundleResult {
  let manifest: KaijuSkillManifest;
  try {
    manifest = kaijuSkillManifestSchema.parse({
      ...manifestFromSeed({
        name: bundle.name,
        semver: fields.version,
        description: fields.summary,
        license: fields.license,
      }),
      summary: cleanSummary(fields.summary),
      license: fields.license,
      changelog: fields.changelog,
    });
  } catch {
    return {
      ok: false,
      refusal: { code: "invalid_manifest", message: "The kaiju.skill.yaml fields are not valid." },
    };
  }
  const files = new Map<string, Uint8Array>();
  for (const [path, data] of Object.entries(unzipSync(bundle.packageZip ?? bundle.zip))) {
    if (path.endsWith("/") || isManifestPath(path)) continue;
    files.set(path, data);
  }
  files.set(MANIFEST_PATH, manifestYaml(manifest));
  const valid = validateZipBundle(canonicalZip(files));
  if (!valid.ok)
    return {
      ok: false,
      refusal: { code: "invalid_manifest", message: valid.error.message },
    };
  return { ok: true, bundle: valid.value };
}
