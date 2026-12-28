import { and, eq, siteAgentVersions, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { validateAgentDefinition } from "@kaiju/agent-file";
import { recordAudit } from "../audit/record.js";
import type { RosterTarget } from "./access.js";
import { siteEntry, teamEntry, type RosterEntryRecord } from "./roster.js";
import {
  audit,
  lockPersonalAgent,
  lockRoster,
  writeEntry,
  type OrbitGate,
} from "./roster-writes.js";
import { cleared, versionChecksIn } from "./orbit-gate/checks.js";
import { sharingRefusal } from "./orbit-gate/sharing.js";
import { insertAgent, type AgentLocation, type AgentRecord, type CreateError } from "./store.js";
import { publishDraftIn } from "./versions.js";
import { scenarioInputsOf } from "./scenarios/copy.js";
import { sendSiteNotices, writeTeamNotices, type RosterNotices } from "./roster-notices.js";

/**
 * Adopt (KOBE-568, agents-roster AR10): a roster's admin copies an assigned entry's agent, at its
 * current published version, into an agent the roster owns, and the entry is removed, in one
 * transaction. Team roster → a team-owned agent (team admins; the adopter is its creator); site
 * roster → a site-owned gallery agent without a repository key (site admins), which the seed never
 * touches. The copy carries fork provenance and is published as its v1 in the same transaction, so
 * the roster never loses the agent it ran (AR10: the published version is copied). A bound agent is
 * adopted only into its own team. Allowed whether or not the owner is still around.
 */

export type AdoptError =
  | "roster_entry_not_found"
  | "invalid_transition"
  | "agent_bound_to_team"
  | "agent_not_published"
  | "invalid_agent"
  | "orbit_check_required"
  | "orbit_unavailable"
  | CreateError;
export type AdoptResult =
  | { ok: true; value: { agent: AgentRecord; entry: RosterEntryRecord } }
  | { ok: false; error: AdoptError; readonly version?: number };

const fail = (error: AdoptError): { ok: false; error: AdoptError } => ({ ok: false, error });

export interface AdoptInput {
  readonly agentId: string;
  /** The adopting admin: creator of a team-owned copy, actor of the audit. */
  readonly userId: string;
  readonly target: RosterTarget;
  /** The team roster's team (target team only). */
  readonly teamId: string | null;
  /** The Site Orbit gate (KOBE-1033): the adopted version must clear it. */
  readonly orbit?: OrbitGate | undefined;
}

/** Thrown inside the transaction when the copy can't be published: rolls the adopt back. */
class AdoptPublishError extends Error {}

export async function adoptEntry(db: KaijuDb, input: AdoptInput): Promise<AdoptResult> {
  if (input.target === "team" && input.teamId === null) {
    throw new Error("adopt: a team roster adopt needs a team");
  }
  try {
    if (input.target === "team") {
      const teamId = input.teamId ?? "";
      return await withTeam(db, teamId, async (tx) => {
        const notices: RosterNotices = [];
        const result = await adoptIn(tx, input, notices);
        if (result.ok) await writeTeamNotices(tx, teamId, notices);
        return result;
      });
    }
    // The site roster: the owner's notice once the adopt committed (roster-notices.ts).
    const notices: RosterNotices = [];
    const result = await db.transaction((tx) => adoptIn(tx, input, notices));
    if (result.ok) await sendSiteNotices(db, notices);
    return result;
  } catch (err) {
    if (err instanceof AdoptPublishError) return fail("invalid_agent");
    throw err;
  }
}

async function adoptIn(
  tx: KaijuTx,
  input: AdoptInput,
  notices: RosterNotices,
): Promise<AdoptResult> {
  const { target, agentId, teamId } = input;
  await lockRoster(tx, target, teamId);
  const agent = await lockPersonalAgent(tx, agentId);
  if (!agent) return fail("roster_entry_not_found");
  const entry =
    target === "team"
      ? await teamEntry(tx, teamId ?? "", agentId, true)
      : await siteEntry(tx, agentId, true);
  if (!entry) return fail("roster_entry_not_found");
  // Only an assigned entry (not a proposal, not removed: adopted already) is adopted.
  if (entry.state !== "active" && entry.state !== "suspended") return fail("invalid_transition");
  // A bound agent stays in its team (AR8): never adopted into the site or another team.
  if (agent.boundTeamId !== null && (target === "site" || agent.boundTeamId !== teamId)) {
    return fail("agent_bound_to_team");
  }
  if (agent.currentVersion === null) return fail("agent_not_published");
  const [version] = await tx
    .select({
      frontmatter: siteAgentVersions.frontmatter,
      prompt: siteAgentVersions.prompt,
      memory: siteAgentVersions.memory,
    })
    .from(siteAgentVersions)
    .where(
      and(
        eq(siteAgentVersions.agentId, agentId),
        eq(siteAgentVersions.version, agent.currentVersion),
      ),
    );
  const definition = version
    ? validateAgentDefinition({ frontmatter: version.frontmatter, prompt: version.prompt })
    : null;
  if (!definition?.ok) return fail("invalid_agent");
  // KOBE-1033 (5.9): the adopted version needs a passing check; the copy carries it.
  const checks = await versionChecksIn(tx, { scope: "gallery" }, agentId, agent.currentVersion);
  const refusal = input.orbit ? sharingRefusal(checks, input.orbit) : null;
  if (refusal) return { ok: false, error: refusal, version: agent.currentVersion };
  const source =
    checks.findLast((c) => input.orbit === undefined || cleared([c], input.orbit.minScore)) ?? null;
  const location: AgentLocation =
    target === "team" ? { scope: "team", teamId: teamId ?? "" } : { scope: "gallery" };
  // The personal agent's test scenarios come with the copy (KOBE-1032, AB-21): site-wide rows,
  // readable in this transaction whatever the target.
  const scenarios = await scenarioInputsOf(
    tx,
    { scope: "personal", ownerUserId: agent.ownerUserId ?? "" },
    agentId,
  );
  const created = await insertAgent(tx, location, {
    definition: definition.definition,
    baseSlug: agent.slug,
    ownerUserId: target === "team" ? input.userId : null,
    source: "adopt",
    forkedFrom: agentId,
    forkedFromVersion: agent.currentVersion,
    scenarios: { items: scenarios, by: input.userId, change: "copied" },
  });
  if (!created.ok) return fail(created.error);
  const published = await publishDraftIn(tx, location, created.value.id, {
    publishedBy: input.userId,
    expectedRevision: undefined,
    // KOBE-646 (review M1): the copy runs with the adopted version's memory setting.
    ...(version ? { memory: version.memory } : {}),
    check: source
      ? {
          status: source.status,
          basis: "adopt",
          evalId: source.evalId,
          score: source.score,
          minScore: source.minScore,
          widened: source.widened,
          summary: source.summary,
          overrideBy: source.overrideBy,
          overrideReason: source.overrideReason,
          createdBy: input.userId,
        }
      : { status: "not_evaluated", basis: "adopt", createdBy: input.userId },
  });
  if (!published.ok) throw new AdoptPublishError(published.error);
  const now = new Date();
  const removed = await writeEntry(
    tx,
    target,
    teamId,
    agentId,
    { state: "removed", removedAt: now, decidedBy: input.userId, decidedAt: now },
    false,
  );
  await audit(tx, "removed", target, teamId, agent);
  // The owner hears their agent left the roster (§7.9); the admin adopting is never told.
  notices.push({
    kind: "agent.roster.removed",
    to: [agent.ownerUserId],
    agentId,
    roster: target,
    actorUserId: input.userId,
  });
  const copy = published.value.agent;
  await recordAudit(tx, {
    action: "agent.adopted",
    teamId: target === "team" ? teamId : null,
    target: {
      agentId: copy.id,
      scope: target === "team" ? "team" : "gallery",
      slug: copy.slug,
      roster: target,
      fromAgentId: agentId,
      fromVersion: agent.currentVersion,
    },
  });
  return { ok: true, value: { agent: copy, entry: removed } };
}
