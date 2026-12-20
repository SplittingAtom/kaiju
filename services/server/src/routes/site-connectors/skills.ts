import { Hono, type Context } from "hono";
import type { AuthVariables } from "../../auth/session.js";
import {
  approveConnectorSkill,
  approveSkillSchema,
  rejectConnectorSkill,
  rejectSkillSchema,
  type DecisionProblem,
} from "../../connectors/skill-review/decide.js";
import type { FetchProblem } from "../../connectors/skill-review/files.js";
import { optoutSummaryFor } from "../../connectors/skill-sync/optout-summary.js";
import { openSkillReview, type OpenFailure } from "../../connectors/skill-review/open.js";
import {
  listConnectorSkills,
  reviewFileContent,
  skillReviewView,
} from "../../connectors/skill-review/view.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import { idSchema, notFound, type ConnectorKit } from "./shared.js";

/**
 * A connector's skills (KOBE-1018, Skills over MCP MS-C; spec mcp-skills §6, §9): the Skills
 * section's list, one skill's review (opening it fetches the files once and scans them, MS-4),
 * its files as JSON text for the file view and the diff, and Approve / Reject by the reviewed
 * manifest hash. Site admins only (the group's `site.connectors.manage`).
 */
const FETCH_MESSAGES: Readonly<Record<string, string>> = {
  auth_required:
    "The server asked for credentials: Kaiju fetches skills with the connector's admin credential (the site key, or a Site admin's own). Set it, then open the review again.",
  skill_not_found: "The server no longer has this skill. Re-probe the connector.",
  file_not_in_manifest:
    "The server's skill changed since it was listed. Re-probe the connector, then review the new version.",
  skill_size_mismatch: "A file did not match its listed size. Try again later.",
  skill_digest_mismatch: "A file did not match its listed SHA-256. Try again later.",
  skills_not_supported: "The server no longer offers skills.",
  proxy_unavailable: "The MCP proxy did not answer. Try again shortly.",
  too_large: "The skill's files are larger than Kaiju reads.",
};

const DECISION_MESSAGES: Readonly<Record<DecisionProblem, string>> = {
  not_found: "That connector has no such skill.",
  stale:
    "This skill changed since you reviewed it (or was just decided). Reload the review and look again.",
  not_reviewed: "Open the review first: Kaiju fetches and scans the files then.",
  not_scanned: "The scan has not finished yet. Scan it again before approving.",
  findings_unacknowledged: "Acknowledge each Caution finding before approving.",
  scan_override_reason:
    "The scan blocks this skill: approving it needs your reason for the override.",
  blocked: "This skill's bytes are on the Site's skill blocklist.",
  archived: "Its Catalog skill is archived: it takes no new version.",
  invalid_package: "Kaiju cannot make a skill bundle of these files.",
  name_unavailable:
    "No free Kaiju name is left for this skill. Rename the connector or free a name.",
  storage_unavailable: "Skill storage is not configured or did not answer.",
};

const DECISION_STATUS: Readonly<Record<DecisionProblem, 404 | 409 | 422 | 503>> = {
  not_found: 404,
  stale: 409,
  not_reviewed: 409,
  not_scanned: 409,
  findings_unacknowledged: 422,
  scan_override_reason: 422,
  blocked: 422,
  archived: 409,
  invalid_package: 422,
  name_unavailable: 409,
  storage_unavailable: 503,
};

const skillNotFound = (c: Context) =>
  c.json({ code: "not_found", message: DECISION_MESSAGES.not_found }, 404);

function openFailure(c: Context, f: OpenFailure) {
  switch (f.error) {
    case "not_found":
      return skillNotFound(c);
    case "not_reviewable":
      return c.json(
        { code: "not_reviewable", message: "Nothing of this skill is waiting for review." },
        409,
      );
    case "storage_unavailable":
      return c.json({ code: f.error, message: DECISION_MESSAGES.storage_unavailable }, 503);
    case "fetch_failed":
      return c.json(
        {
          code: "fetch_failed",
          failure: f.failure,
          message:
            FETCH_MESSAGES[f.failure] ??
            `Kaiju could not fetch the skill's files (${f.failure}). Try again later.`,
        },
        502,
      );
    default:
      return c.json({ code: f.error satisfies FetchProblem, message: f.message }, 422);
  }
}

export function connectorSkillRoutes(kit: ConnectorKit): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const { deps, db } = kit;

  app.get("/:id/skills", async (c) => {
    const id = param(c, "id", idSchema);
    const skills = id.success ? await listConnectorSkills(db, id.data) : undefined;
    return skills ? c.json({ skills }) : notFound(c);
  });

  // The Workspaces that turned a connector Catalog skill off (KOBE-1027; `skillId` is the Catalog
  // skill's id): count and names, for the skill's Catalog page. Site admins only.
  app.get("/:id/catalog-skills/:skillId/optouts", async (c) => {
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    const summary =
      id.success && skillId.success ? await optoutSummaryFor(db, id.data, skillId.data) : undefined;
    return summary ? c.json(summary) : skillNotFound(c);
  });

  app.get("/:id/skills/:skillId", async (c) => {
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    const view =
      id.success && skillId.success ? await skillReviewView(db, id.data, skillId.data) : undefined;
    return view ? c.json(view) : skillNotFound(c);
  });

  // Opens the review: the first open of a manifest fetches its files once (MS-4) and scans them;
  // later opens read Kaiju's copy (a review not scanned yet is scanned again).
  app.post("/:id/skills/:skillId/review", async (c) => {
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    if (!id.success || !skillId.success) return skillNotFound(c);
    const result = await openSkillReview(
      {
        db,
        blobs: deps.blobs,
        prober: deps.connectorProbe,
        envelope: deps.envelope,
        oauthRefresh: deps.mcp.oauthRefresh,
      },
      id.data,
      skillId.data,
      c.get("user").id,
    );
    if (!result.ok) return openFailure(c, result);
    const view = await skillReviewView(db, id.data, skillId.data);
    return view ? c.json({ ...view, fetched: result.fetched }) : skillNotFound(c);
  });

  // A stored file as JSON text (never served as its own type, never cached or sniffed).
  app.get("/:id/skills/:skillId/file", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "default-src 'none'");
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    const path = c.req.query("path");
    const which = c.req.query("version") === "approved" ? "approved" : "review";
    if (!id.success || !skillId.success || !path || path.length > 240) return skillNotFound(c);
    if (!deps.blobs)
      return c.json(
        { code: "storage_unavailable", message: DECISION_MESSAGES.storage_unavailable },
        503,
      );
    const file = await reviewFileContent(db, deps.blobs, id.data, skillId.data, path, which);
    if (file === null)
      return c.json(
        { code: "storage_unavailable", message: DECISION_MESSAGES.storage_unavailable },
        503,
      );
    return file
      ? c.json({ file })
      : c.json({ code: "not_found", message: "That file is not in this review." }, 404);
  });

  app.post("/:id/skills/:skillId/approve", async (c) => {
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    if (!id.success || !skillId.success) return skillNotFound(c);
    const input = await parseBody(c, approveSkillSchema);
    if (!input)
      return invalidRequest(
        c,
        "Send manifestHash (the reviewed manifest), acknowledged (Caution finding keys) and, for a Block, overrideReason.",
      );
    const result = await approveConnectorSkill(
      { db, blobs: deps.blobs },
      id.data,
      skillId.data,
      c.get("user").id,
      input,
    );
    if (result.ok) return c.json({ approved: result.approved });
    return c.json(
      {
        code: result.problem,
        message: result.message
          ? `${DECISION_MESSAGES[result.problem]} ${result.message}`
          : DECISION_MESSAGES[result.problem],
      },
      DECISION_STATUS[result.problem],
    );
  });

  app.post("/:id/skills/:skillId/reject", async (c) => {
    const id = param(c, "id", idSchema);
    const skillId = param(c, "skillId", idSchema);
    if (!id.success || !skillId.success) return skillNotFound(c);
    const input = await parseBody(c, rejectSkillSchema);
    if (!input) return invalidRequest(c, "Send manifestHash: the manifest you reviewed.");
    const result = await rejectConnectorSkill(db, id.data, skillId.data, input.manifestHash);
    if (result.ok) return c.json({ rejected: true, approvedKept: result.approvedKept });
    return c.json(
      { code: result.problem, message: DECISION_MESSAGES[result.problem] },
      DECISION_STATUS[result.problem],
    );
  });

  return app;
}
