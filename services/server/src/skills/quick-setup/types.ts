import { LICENSE_PATTERN } from "@kaiju/protocol";
import { z } from "zod";
import { semverSchema } from "../semver.js";

/**
 * Skills QuickSetup (KOBE-993): the wire shapes of the grid. A tile is one skill in one column:
 * Catalog (`catalog`), the chosen Workspace (`team_install`: a catalog skill installed there;
 * `team_skill`: the Workspace's own skill) or Mine (`personal`: the Site admin's own skills).
 */
export const COLUMNS = ["catalog", "team", "mine"] as const;
export type Column = (typeof COLUMNS)[number];

export const TILE_KINDS = ["catalog", "team_install", "team_skill", "personal"] as const;
export type TileKind = (typeof TILE_KINDS)[number];

export const ACCESS_MODES = ["required", "default_on", "available", "hidden"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const tileRefSchema = z.strictObject({
  kind: z.enum(TILE_KINDS),
  skillId: z.uuid(),
});
export type TileRef = z.infer<typeof tileRefSchema>;

/** The column a tile is in. */
export function columnOf(kind: TileKind): Column {
  if (kind === "catalog") return "catalog";
  if (kind === "personal") return "mine";
  return "team";
}

/** The kaiju.skill.yaml fields an admin edits for a Catalog placement (QS-4). */
export const manifestFieldsSchema = z.strictObject({
  summary: z.string().trim().min(1).max(280),
  version: semverSchema,
  license: z.string().trim().min(1).max(64).regex(LICENSE_PATTERN),
  changelog: z.string().trim().min(1).max(1024),
});
export type ManifestFields = z.infer<typeof manifestFieldsSchema>;

export const changeSchema = z
  .strictObject({
    id: z.string().min(1).max(64),
    op: z.enum(["add", "move", "remove"]),
    ref: tileRefSchema,
    to: z.enum(COLUMNS).optional(),
    access: z.enum(ACCESS_MODES).optional(),
    acknowledged: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    manifest: manifestFieldsSchema.optional(),
  })
  .refine((c) => (c.op === "remove") === (c.to === undefined), {
    message: "add and move name `to`; remove does not",
  })
  .refine((c) => c.to === undefined || c.to !== columnOf(c.ref.kind), {
    message: "`to` must be another column than the tile's own",
  });
export type Change = z.infer<typeof changeSchema>;

export const batchSchema = z
  .strictObject({
    teamId: z.uuid().optional(),
    changes: z.array(changeSchema).min(1).max(50),
  })
  .refine((b) => new Set(b.changes.map((c) => c.id)).size === b.changes.length, {
    message: "change ids must be unique",
  })
  .refine(
    (b) =>
      b.teamId !== undefined ||
      b.changes.every((c) => c.to !== "team" && columnOf(c.ref.kind) !== "team"),
    { message: "teamId is needed for changes that touch the Workspace column" },
  );
export type Batch = z.infer<typeof batchSchema>;

export type Verdict = "pass" | "caution" | "block";

export interface Tile {
  readonly ref: TileRef;
  readonly name: string;
  readonly description: string;
  readonly semver: string | null;
  readonly verdict: Verdict | null;
  readonly access: AccessMode | null;
  readonly pinMode: "pinned" | "within_major" | "latest" | null;
  readonly hasManifest: boolean;
  readonly state: "active" | "deprecated" | "pending_review" | null;
}

export interface Refusal {
  readonly code: string;
  readonly message: string;
}

export interface PreviewFinding {
  readonly severity: "caution" | "block";
  readonly rule: string;
  readonly file: string;
  readonly line: number | null;
  readonly message: string;
}

export interface PreviewItem {
  readonly id: string;
  readonly op: Change["op"];
  readonly name: string;
  readonly from: Column;
  readonly to: Column | null;
  readonly verdict: Verdict | null;
  readonly findings: readonly PreviewFinding[];
  readonly findingsDigest: string | null;
  readonly manifest: { readonly generated: boolean; readonly fields: ManifestFields } | null;
  readonly refusal: Refusal | null;
}

export interface ApplyResult {
  readonly id: string;
  readonly ok: boolean;
  readonly code: string;
  readonly message: string;
}
