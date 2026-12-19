/**
 * Site console: a connector's skills (`/v1/site/connectors/:id/skills`, KOBE-1018, Skills over
 * MCP MS-C). Listing and reading never fetch from the connector; opening a review fetches the
 * skill's files once (MS-4). Approve and Reject name the reviewed manifest hash.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/site/connectors";

export type ConnectorSkillState =
  "proposed" | "approved" | "drifted" | "declined" | "rejected" | "gone";

export interface ConnectorSkill {
  readonly id: string;
  readonly uri: string;
  readonly name: string;
  /** "Connector · skill". */
  readonly displayName: string;
  readonly state: ConnectorSkillState;
  readonly description: string | null;
  readonly approved: {
    readonly versionId: string;
    readonly skillId: string;
    readonly kaijuName: string;
    readonly semver: string;
  } | null;
  readonly waiting: {
    readonly manifestHash: string;
    readonly files: number;
    readonly bytes: number;
  } | null;
  readonly declinedReason: string | null;
  readonly listedAt: string;
}

export interface ReviewFile {
  readonly path: string;
  readonly uri: string;
  readonly sha256: string;
  readonly size: number;
  readonly text: boolean;
  readonly mimeType?: string;
}

export interface ReviewFinding {
  readonly key: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly severity: string;
  readonly category: string;
  readonly excerpt: string;
  readonly caution: boolean;
}

export type ScanVerdict = "pass" | "caution" | "block";

export interface SkillReview {
  readonly skill: ConnectorSkill;
  readonly kaijuName: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly ignoredFields: readonly string[];
  readonly manifestHash: string | null;
  readonly review: {
    readonly fetchedAt: string;
    readonly files: readonly ReviewFile[];
    readonly verdict: ScanVerdict | null;
    readonly findings: readonly ReviewFinding[];
  } | null;
  readonly approvedFiles: readonly ReviewFile[] | null;
}

export type FileContent =
  | {
      readonly path: string;
      readonly sha256: string;
      readonly size: number;
      readonly text: string;
      readonly truncated: boolean;
    }
  | {
      readonly path: string;
      readonly sha256: string;
      readonly size: number;
      readonly binary: true;
      readonly mimeType?: string;
    };

const skillPath = (id: string, skillId: string) =>
  `${BASE}/${encodeURIComponent(id)}/skills/${encodeURIComponent(skillId)}`;

export async function listConnectorSkills(
  id: string,
): Promise<ApiResult<readonly ConnectorSkill[]>> {
  const res = await apiRequest<{ skills: readonly ConnectorSkill[] }>(
    `${BASE}/${encodeURIComponent(id)}/skills`,
  );
  return res.ok ? { ...res, data: res.data.skills } : res;
}

export const getSkillReview = (id: string, skillId: string): Promise<ApiResult<SkillReview>> =>
  apiRequest<SkillReview>(skillPath(id, skillId));

/** Opens the review: the first open fetches the files once and scans them. */
export const openSkillReview = (
  id: string,
  skillId: string,
): Promise<ApiResult<SkillReview & { fetched: boolean }>> =>
  apiRequest(`${skillPath(id, skillId)}/review`, { method: "POST" });

export async function getSkillFile(
  id: string,
  skillId: string,
  path: string,
  version: "review" | "approved",
): Promise<ApiResult<FileContent>> {
  const res = await apiRequest<{ file: FileContent }>(
    `${skillPath(id, skillId)}/file?path=${encodeURIComponent(path)}&version=${version}`,
  );
  return res.ok ? { ...res, data: res.data.file } : res;
}

export interface Approved {
  readonly skillId: string;
  readonly versionId: string;
  readonly kaijuName: string;
  readonly semver: string;
  readonly first: boolean;
}

export const approveConnectorSkill = (
  id: string,
  skillId: string,
  input: {
    readonly manifestHash: string;
    readonly acknowledged: readonly string[];
    readonly overrideReason?: string;
  },
): Promise<ApiResult<{ approved: Approved }>> =>
  apiRequest(`${skillPath(id, skillId)}/approve`, { method: "POST", json: input });

export const rejectConnectorSkill = (
  id: string,
  skillId: string,
  manifestHash: string,
): Promise<ApiResult<{ rejected: true; approvedKept: boolean }>> =>
  apiRequest(`${skillPath(id, skillId)}/reject`, { method: "POST", json: { manifestHash } });

/** What the Skills section says of a skill's state (spec §9). */
export function skillStateText(s: ConnectorSkill): string {
  switch (s.state) {
    case "approved":
      return `Approved v${s.approved?.semver ?? "?"}`;
    case "drifted":
      return s.waiting
        ? `Approved v${s.approved?.semver ?? "?"}, a newer version waits for review`
        : `Approved v${s.approved?.semver ?? "?"}, its newer version is declined (${declinedText(s.declinedReason)})`;
    case "proposed":
      return "Waiting for review";
    case "declined":
      return `Declined (${declinedText(s.declinedReason)})`;
    case "rejected":
      return s.approved ? `Approved v${s.approved.semver}, its change was rejected` : "Rejected";
    case "gone":
      return "Gone";
  }
}

const DECLINED: Readonly<Record<string, string>> = {
  dynamic: "generated content can't be pinned",
  too_many_files: "more than 512 files",
  too_large: "larger than 16 MiB",
  skill_md_too_large: "SKILL.md larger than 1 MiB",
  frontmatter_too_large: "frontmatter too large",
  name_mismatch: "its folder is not its name",
  invalid: "malformed",
};

export const declinedText = (reason: string | null): string =>
  reason === null ? "unknown reason" : (DECLINED[reason] ?? reason);
