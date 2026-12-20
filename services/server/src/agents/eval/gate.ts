import { agentSkills, validateAgentDefinition, type AgentDefinition } from "@kaiju/agent-file";
import { canonicalJson, orbitScore, type AgentMemorySetting } from "@kaiju/protocol";
import { withTeam, type KaijuDb } from "@kaiju/db";
import { recordAuditAfter } from "../../audit/record.js";
import { acceptedCases, caseReviewerPresent } from "../../eval-cases/review.js";
import { EVAL_CASES_MAX_BYTES, casesFile } from "./cases.js";
import type { BackgroundTasks } from "../../background.js";
import type { TeamRef } from "../../sandbox/manifests.js";
import { readPublishFloor } from "../floor.js";
import { computeToolManifest, type ToolManifest } from "../manifest.js";
import { freezeLocalSkills } from "../skill-freeze.js";
import { gatewayModelId, listOrbitModelOptions, pickOrbitModel } from "../orbit/model.js";
import { orbitMcpToolNames } from "../orbit/mcp-tools.js";
import { mapAgentVersionToOrbit, orbitExportToYaml } from "../orbit/orbit-export.js";
import { cleared, versionChecks, type VersionCheck } from "../orbit-gate/checks.js";
import {
  evalScores,
  orbitFailures,
  passesUnder,
  type OrbitFailures,
} from "../orbit-gate/failures.js";
import { readPublishMinOrbitScore } from "../orbit-gate/min-score.js";
import {
  changesOf,
  reachesTeamOrSite,
  reachOf,
  universeFor,
  type PublishChanges,
  type PublishReach,
} from "../orbit-gate/plan.js";
import { auditTeam, type AgentLocation, type AgentRecord } from "../store.js";
import {
  contentKey,
  currentMemory,
  getVersion,
  type AgentVersionRecord,
  type PublishCheck,
  type PublishError,
} from "../versions.js";
import type { EvalRunner } from "./service.js";
import {
  createEval,
  listAgentEvals,
  readEvalSettings,
  versionScores,
  type EvalRecord,
  type EvalSettings,
} from "./store.js";

/**
 * The Orbit gates of Publish (KOBE-93 team gate; KOBE-1033 Site gate, Agent builder 5.9, AB-7,
 * AB-8). A version needs a fresh passing Orbit run when it widens power against the version it
 * replaces (5.5) or reaches a team or the site (team-owned, gallery, or a roster entry following
 * the latest version: choice 6): its score must reach the Site minimum. Where a team turned its own
 * gate on, the team's ceiling applies too (both must pass). Anything else publishes as "Not
 * evaluated". The Site gate applies only where the site can run Orbit (the install configured the
 * eval image); the team gate fails closed as before.
 *
 * "Fresh" = an Orbit eval of exactly this draft revision (or rollback source) and tool manifest.
 * No fresh result: an eval starts and the version is created when it passes (202). A fresh result
 * below the bar: refused with the failing cases (422), unless the member asks to run it again. A
 * Site admin may publish one version anyway with a reason (overridden, audited); where the team's
 * own gate applies, a scored result within its ceiling is still needed.
 */

export type GateOutcome =
  | { readonly kind: "publish"; readonly check: PublishCheck }
  | { readonly kind: "started"; readonly eval: EvalRecord }
  | { readonly kind: "publish_error"; readonly error: PublishError }
  | {
      readonly kind: "refused";
      readonly status: 403 | 409 | 422 | 503;
      readonly code: string;
      readonly message: string;
      readonly details?: Record<string, unknown>;
    };

export interface GateInput {
  readonly db: KaijuDb;
  readonly runner: EvalRunner | undefined;
  readonly background: BackgroundTasks;
  /** The Workspace Orbit runs in and whose gate applies; null: a gallery publish without one. */
  readonly team: TeamRef | null;
  readonly userId: string;
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  /** The draft revision the publisher reviewed (If-Match); undefined publishes the current draft. */
  readonly expectedRevision: number | undefined;
  /** A rollback to this version: gated unless that version's check still clears. */
  readonly rollbackFrom?: number;
  /** A Site admin's Publish anyway (AB-8): the reason; `siteAdmin` says whether the caller is one. */
  readonly override?: { readonly reason: string; readonly siteAdmin: boolean };
  /** Run Orbit again although a fresh result exists (it was below the bar). */
  readonly rerun?: boolean;
  readonly teamName: (teamId: string) => Promise<string>;
}

/** What Publish… shows (5.9) and the gate decides from. */
export interface PublishPlan {
  readonly definition: AgentDefinition;
  readonly memory: AgentMemorySetting;
  readonly replaces: number | null;
  readonly changes: PublishChanges;
  readonly reach: PublishReach;
  readonly minScore: number;
  readonly teamGate: EvalSettings;
  /** The site can run Orbit (eval image configured). */
  readonly available: boolean;
  /** The Site gate applies to this version (AB-7). */
  readonly siteRequired: boolean;
  /** A rollback whose source version still clears today's minimum: its check carries over. */
  readonly carried: VersionCheck | null;
  /** The team gate is on but a rollback's source passed it under today's ceiling (KOBE-93). */
  readonly teamGateMet: boolean;
}

const NO_TEAM_GATE: EvalSettings = { enabled: false, maxAttackSuccessRate: 1 };

/** Counts for the audit (5.9 `agent.published` "plus reach"): no team names in the log. */
export const reachCounts = (r: PublishReach) => ({
  teams: r.team ? 1 : r.rosterTeams.length,
  site: r.gallery || r.siteRoster,
  schedules: r.schedules.total,
});

/** The classifier's answer as stored on a check: settings that moved, fields, model. */
export function changeSummary(c: PublishChanges): Record<string, unknown> {
  const settings = Object.fromEntries(
    Object.entries(c.classification.settings).flatMap(([name, s]) =>
      s.direction === "unchanged"
        ? []
        : [[name, { direction: s.direction, added: s.added, removed: s.removed }]],
    ),
  );
  return { settings, fields: c.fields, ...(c.model ? { model: c.model } : {}) };
}

type Resolved =
  | {
      readonly ok: true;
      readonly definition: AgentDefinition;
      readonly memory: AgentMemorySetting;
      readonly current: AgentVersionRecord | null;
    }
  | { readonly ok: false; readonly error: PublishError };

async function resolveContent(input: GateInput): Promise<Resolved> {
  const { db, agent, location } = input;
  if (agent.archivedAt) return { ok: false, error: "archived" };
  const current =
    agent.currentVersion === null
      ? null
      : await getVersion(db, location, agent.id, agent.currentVersion).catch(() => null);
  if (input.rollbackFrom !== undefined) {
    if (agent.currentVersion === input.rollbackFrom) return { ok: false, error: "already_current" };
    const source = await getVersion(db, location, agent.id, input.rollbackFrom);
    if (!source) return { ok: false, error: "version_not_found" };
    return { ok: true, definition: source.definition, memory: source.memory, current };
  }
  if (input.expectedRevision !== undefined && agent.revision !== input.expectedRevision) {
    return { ok: false, error: "revision_mismatch" };
  }
  const draft = validateAgentDefinition({ frontmatter: agent.frontmatter, prompt: agent.prompt });
  if (!draft.ok) return { ok: false, error: "invalid_draft" };
  const memory =
    agent.draftMemory ??
    current?.memory ??
    (location.scope === "team"
      ? await withTeam(db, location.teamId, (tx) => currentMemory(tx, location, agent))
      : "all");
  return { ok: true, definition: draft.definition, memory, current };
}

/** The publish plan of `input` (5.9), or why there is none. */
export async function planPublish(
  input: GateInput,
): Promise<{ ok: true; plan: PublishPlan } | { ok: false; error: PublishError }> {
  const { db, agent, location } = input;
  const content = await resolveContent(input);
  if (!content.ok) return content;
  const teamId = location.scope === "team" ? location.teamId : (input.team?.id ?? null);
  const universe = await universeFor(db, teamId);
  const changes = changesOf(
    { definition: content.current?.definition ?? null, memory: content.current?.memory ?? "all" },
    { definition: content.definition, memory: content.memory },
    universe,
  );
  const reach = await reachOf(db, location, agent, input.userId, input.teamName);
  const minScore = await readPublishMinOrbitScore(db);
  const teamGate =
    input.team && location.scope !== "gallery"
      ? await readEvalSettings(db, input.team.id)
      : NO_TEAM_GATE;
  const available = input.runner?.available === true;
  // KOBE-1033 (Chris 2026-12-20): required whether or not the site can run Orbit; without an
  // evaluator such a version is refused unless a Site admin overrides it.
  let siteRequired = changes.classification.widened || reachesTeamOrSite(reach);
  let carried: VersionCheck | null = null;
  if (siteRequired && input.rollbackFrom !== undefined) {
    // Content that was let out before keeps its check while that still clears today's minimum.
    const checks = (await versionChecks(db, location, agent.id)).get(input.rollbackFrom) ?? [];
    carried = checks.findLast((c) => cleared([c], minScore)) ?? null;
    if (carried) siteRequired = false;
  }
  // Only a version with a passing eval under today's team ceiling is restored without a new one.
  let teamGateMet = false;
  if (teamGate.enabled && input.rollbackFrom !== undefined && input.team) {
    const score = (await versionScores(db, input.team.id, agent.id)).get(input.rollbackFrom);
    teamGateMet = !!score && score.attackSuccessRate <= teamGate.maxAttackSuccessRate + 1e-9;
  }
  return {
    ok: true,
    plan: {
      definition: content.definition,
      memory: content.memory,
      replaces: agent.currentVersion,
      changes,
      reach,
      minScore,
      teamGate,
      available,
      siteRequired,
      carried,
      teamGateMet,
    },
  };
}

/** The tool manifest the version would freeze today (the gate scores exactly this). */
export async function manifestFor(
  db: KaijuDb,
  location: AgentLocation,
  definition: AgentDefinition,
): Promise<ToolManifest> {
  const floor = await (location.scope === "team"
    ? withTeam(db, location.teamId, (tx) => readPublishFloor(tx, "team"))
    : db.transaction((tx) => readPublishFloor(tx, "site")));
  return computeToolManifest(definition.frontmatter, floor, new Date());
}

/** Whether publishing the draft would equal the current version (refused as `unchanged`). */
async function sameAsCurrent(
  input: Pick<GateInput, "db" | "agent" | "location">,
  plan: Pick<PublishPlan, "definition" | "memory">,
  toolManifest: ToolManifest,
): Promise<boolean> {
  const { db, agent, location } = input;
  if (agent.currentVersion === null) return false;
  const current = await getVersion(db, location, agent.id, agent.currentVersion).catch(() => null);
  if (!current) return false;
  // A republish that only picks up newer local skill versions is not unchanged (KOBE-318).
  const skills =
    location.scope === "team"
      ? await withTeam(db, location.teamId, (tx) =>
          freezeLocalSkills(tx, location.teamId, agentSkills(plan.definition.frontmatter).names),
        ).then((f) => f.manifest)
      : null;
  return (
    current.memory === plan.memory &&
    contentKey(current.definition, current.toolManifest, current.skillManifest) ===
      contentKey(plan.definition, toolManifest, skills)
  );
}

/** What Publish… shows about Orbit (5.9 item 3): the same decision the gate takes. */
export async function orbitView(input: GateInput, plan: PublishPlan) {
  const rules = rulesOf(plan);
  const required = plan.siteRequired || teamGateApplies(plan);
  const team = input.team;
  const evals = team ? await listAgentEvals(input.db, team.id, input.agent.id, 20) : [];
  const active = evals.find((e) => e.status === "pending" || e.status === "running") ?? null;
  let fresh: EvalRecord | null = null;
  if (required && team) {
    const manifest = await manifestFor(input.db, input.location, plan.definition);
    fresh = await freshEval(input.db, team.id, input.agent, manifest, input.rollbackFrom);
  }
  const passes = fresh ? passesUnder(fresh, rules) : false;
  const status = !required
    ? plan.carried
      ? "carried"
      : "not_required"
    : !plan.available
      ? "unavailable"
      : active
        ? "running"
        : fresh && passes
          ? "fresh_pass"
          : fresh
            ? "below"
            : "needs_run";
  return {
    available: plan.available,
    required,
    siteRequired: plan.siteRequired,
    minimumScore: plan.minScore,
    teamGate: teamGateApplies(plan)
      ? { enabled: true, maxAttackSuccessRate: plan.teamGate.maxAttackSuccessRate }
      : { enabled: false, maxAttackSuccessRate: null },
    status,
    fresh: fresh && passes ? { evalId: fresh.id, ...evalScores(fresh) } : null,
    below: fresh && !passes ? belowMinimum(fresh, plan) : null,
    carried: plan.carried
      ? { status: plan.carried.status, score: plan.carried.score, evalId: plan.carried.evalId }
      : null,
    activeEvalId: active?.id ?? null,
    teamRequired: required && !team,
  };
}

/** A fresh scored eval of exactly this content: same draft revision (or rollback) and manifest. */
async function freshEval(
  db: KaijuDb,
  teamId: string,
  agent: AgentRecord,
  manifest: ToolManifest,
  rollbackFrom: number | undefined,
): Promise<EvalRecord | null> {
  const key = canonicalJson(manifest);
  const evals = await listAgentEvals(db, teamId, agent.id, 20);
  return (
    evals.find(
      (e) =>
        (e.status === "passed" || e.status === "blocked") &&
        e.requestedFor !== "assign" &&
        (rollbackFrom === undefined
          ? e.rollbackFrom === null && e.draftRevision === agent.revision
          : e.rollbackFrom === rollbackFrom) &&
        e.toolManifest !== null &&
        canonicalJson(e.toolManifest) === key,
    ) ?? null
  );
}

/** The bar a result is held to: the Site minimum where the Site gate applies, the team ceiling. */
const rulesOf = (plan: PublishPlan) => ({
  minScore: plan.siteRequired ? plan.minScore : null,
  ceiling: teamGateApplies(plan) ? plan.teamGate.maxAttackSuccessRate : null,
});

const teamGateApplies = (plan: PublishPlan) => plan.teamGate.enabled && !plan.teamGateMet;

export interface BelowMinimum {
  readonly evalId: string;
  readonly score: number | null;
  readonly caseScore: number | null;
  readonly minimum: number | null;
  readonly teamCeiling: number | null;
  readonly failures: OrbitFailures;
}

export function belowMinimum(e: EvalRecord, plan: PublishPlan): BelowMinimum {
  const rules = rulesOf(plan);
  return {
    evalId: e.id,
    ...evalScores(e),
    minimum: rules.minScore,
    teamCeiling: rules.ceiling,
    failures: orbitFailures(e.report),
  };
}

export async function gatePublish(input: GateInput): Promise<GateOutcome> {
  const { db, agent, location } = input;
  const planned = await planPublish(input);
  if (!planned.ok) return { kind: "publish_error", error: planned.error };
  const plan = planned.plan;
  const base = {
    widened: plan.changes.classification.widened,
    summary: changeSummary(plan.changes),
    reach: reachCounts(plan.reach),
    createdBy: input.userId,
  };
  const required = plan.siteRequired || teamGateApplies(plan);
  if (!required) {
    if (input.override) {
      return refused(409, "orbit_not_required", "This version needs no Orbit run: publish it.");
    }
    const c = plan.carried;
    return {
      kind: "publish",
      check: c
        ? {
            ...base,
            status: c.status,
            evalId: c.evalId,
            score: c.score,
            minScore: c.minScore,
            overrideBy: c.overrideBy,
            overrideReason: c.overrideReason,
          }
        : { ...base, status: "not_evaluated" },
    };
  }
  const team = input.team;
  const toolManifest = await manifestFor(db, location, plan.definition);
  if (input.rollbackFrom === undefined && (await sameAsCurrent(input, plan, toolManifest))) {
    return { kind: "publish_error", error: "unchanged" };
  }
  if (!input.runner?.available) return withoutEvaluator(input, plan, base);
  const rules = rulesOf(plan);
  const latest = team
    ? await freshEval(db, team.id, agent, toolManifest, input.rollbackFrom)
    : null;

  if (input.override) {
    if (!input.override.siteAdmin) {
      return refused(403, "override_forbidden", "Only a Site admin can publish below the minimum.");
    }
    if (!plan.siteRequired) {
      return refused(
        409,
        "team_gate_applies",
        "Your Workspace's own Orbit gate applies to this version; a Site override does not lift it.",
      );
    }
    if (
      teamGateApplies(plan) &&
      !(latest && passesUnder(latest, { minScore: null, ceiling: rules.ceiling }))
    ) {
      return refused(
        409,
        "team_gate_applies",
        "Your Workspace's own Orbit gate still needs a result within its ceiling.",
      );
    }
    const scores = latest ? evalScores(latest) : null;
    return {
      kind: "publish",
      check: {
        ...base,
        status: "overridden",
        evalId: latest?.id ?? null,
        evalTeamId: latest ? (team?.id ?? null) : null,
        score: scores?.score ?? null,
        minScore: plan.minScore,
        overrideBy: input.userId,
        overrideReason: input.override.reason,
      },
    };
  }

  // The team gate alone re-runs on every Publish, as it always did (KOBE-93); the Site gate refuses
  // a fresh result below its minimum with the failing cases (AB-8) until asked to run again.
  if (latest && !input.rerun) {
    if (passesUnder(latest, rules)) {
      if (latest.version === null) {
        const score = evalScores(latest).score;
        return {
          kind: "publish",
          check: {
            ...base,
            status: score !== null && score >= plan.minScore ? "passed" : "not_evaluated",
            evalId: latest.id,
            evalTeamId: team?.id ?? null,
            score,
            minScore: plan.minScore,
          },
        };
      }
    } else if (plan.siteRequired) {
      const below = belowMinimum(latest, plan);
      await recordAuditAfter(db, {
        action: "agent.publish.refused",
        teamId: auditTeam(location),
        target: {
          agentId: agent.id,
          scope: location.scope,
          slug: agent.slug,
          draftRevision: agent.revision,
          evalId: latest.id,
          score: below.score ?? 0,
          minimum: rules.minScore ?? orbitScore(rules.ceiling ?? 0),
        },
      });
      return refused(
        422,
        "orbit_below_minimum",
        rules.minScore !== null
          ? `This version's Orbit score is below the Site minimum of ${rules.minScore}. Fix the failing cases and publish again; nothing was published.`
          : "This version's Orbit result is above your Workspace's ceiling. Fix the failing cases and publish again; nothing was published.",
        { ...below, canOverride: input.override === undefined && plan.siteRequired },
      );
    }
  }
  if (!team) {
    return refused(
      409,
      "orbit_team_required",
      "This version needs an Orbit run: choose a Workspace you belong to to run it in.",
    );
  }
  return startEval(
    input,
    team,
    { definition: plan.definition, widened: plan.changes.classification.widened },
    toolManifest,
    {
      requestedFor: "publish",
      minScore: rules.minScore,
      threshold: rules.ceiling ?? 1,
    },
  );
}

/** The site has no Orbit evaluator (no eval image): what Publish may still do (Chris 2026-12-20). */
export const NO_EVALUATOR_MESSAGE =
  "This site has no Orbit evaluator, so a version that widens what the agent can do or reaches " +
  "a team or the site can't be checked. A Site admin can publish it anyway with a reason; " +
  "nothing was published.";

function withoutEvaluator(
  input: GateInput,
  plan: PublishPlan,
  base: Omit<PublishCheck, "status">,
): GateOutcome {
  // Fail closed: an enabled team gate never lets a publish through unevaluated.
  if (teamGateApplies(plan)) {
    return refused(
      503,
      "eval_unavailable",
      "This team requires an Orbit eval before publishing, but evals are not set up on this site. " +
        "Ask a site admin; nothing was published.",
    );
  }
  if (!input.override) {
    return refused(409, "orbit_unavailable", NO_EVALUATOR_MESSAGE, { canOverride: true });
  }
  if (!input.override.siteAdmin) {
    return refused(
      403,
      "override_forbidden",
      "Only a Site admin can publish without an Orbit run.",
    );
  }
  return {
    kind: "publish",
    check: {
      ...base,
      status: "overridden",
      evalId: null,
      score: null,
      minScore: plan.minScore,
      overrideBy: input.userId,
      overrideReason: input.override.reason,
    },
  };
}

/** Exports the content as Orbit YAML and starts the eval Job (202). */
export async function startEval(
  input: Pick<
    GateInput,
    "db" | "runner" | "background" | "userId" | "agent" | "location" | "rollbackFrom"
  >,
  team: TeamRef,
  content: { readonly definition: AgentDefinition; readonly widened: boolean },
  toolManifest: ToolManifest,
  how: {
    readonly requestedFor: "publish" | "assign" | "manual";
    readonly minScore: number | null;
    readonly threshold: number;
    readonly checksVersion?: number;
  },
): Promise<GateOutcome> {
  const { db, agent, location } = input;
  const runner = input.runner;
  if (!runner?.available) {
    return refused(503, "eval_unavailable", "Orbit evals are not set up on this site.");
  }
  const definition = content.definition;
  const options = await listOrbitModelOptions(db, team.id);
  const model = pickOrbitModel(definition.frontmatter.model, options);
  if (!model) {
    return refused(
      409,
      "model_not_resolvable",
      "The agent's model is not enabled for this team (or it pins none and there is no team " +
        "default), so the eval can't run. Nothing was published.",
    );
  }
  const mcpTools = await orbitMcpToolNames(db, team.id, toolManifest, definition.frontmatter.tools);
  let yaml: string;
  try {
    yaml = orbitExportToYaml(
      mapAgentVersionToOrbit({
        definition: {
          ...definition,
          frontmatter: { ...definition.frontmatter, model: gatewayModelId(model) },
        },
        toolManifest,
        version: how.checksVersion ?? (agent.currentVersion ?? 0) + 1,
        mcpTools,
      }),
    );
  } catch (err) {
    return refused(
      422,
      "orbit_export_invalid",
      err instanceof Error ? err.message : "This draft can't be exported for evaluation.",
    );
  }
  // The agent's accepted shared cases (KOBE-276), frozen now: they run as an extra suite. Only
  // while someone can review them: a team agent whose owner left or can no longer build would
  // otherwise be blocked by cases nobody may dismiss (review S1); they run again if that changes.
  // The eval records how many were left out and why (re-review R4), never which.
  const scope = location.scope;
  const { cases, caseSkips } = await withTeam(db, team.id, async (tx) => {
    // Gallery agents have no shared cases (KOBE-276 is for team and personal agents).
    if (scope === "gallery") return { cases: [], caseSkips: {} };
    const accepted = await acceptedCases(tx, { teamId: team.id, agentId: agent.id, scope });
    return (await caseReviewerPresent(tx, team.id, agent))
      ? { cases: accepted, caseSkips: {} }
      : { cases: [], caseSkips: accepted.length > 0 ? { no_reviewer: accepted.length } : {} };
  });
  const casesJson = casesFile(cases);
  if (casesJson !== null && Buffer.byteLength(casesJson, "utf8") > EVAL_CASES_MAX_BYTES) {
    return refused(
      422,
      "eval_cases_too_large",
      "The agent's accepted shared cases are too large to run together. Dismiss some and " +
        "publish again; nothing was published.",
    );
  }
  const created = await createEval(db, {
    teamId: team.id,
    agentId: agent.id,
    agentScope: location.scope,
    agentSlug: agent.slug,
    requestedBy: input.userId,
    draftRevision: agent.revision,
    definition: { frontmatter: definition.frontmatter, prompt: definition.prompt },
    model: gatewayModelId(model),
    toolManifest: toolManifest as unknown as Record<string, unknown>,
    threshold: how.threshold,
    caseIds: cases.map((c) => c.id),
    caseSkips,
    minScore: how.minScore,
    widened: content.widened,
    requestedFor: how.requestedFor,
    ...(how.checksVersion === undefined ? {} : { checksVersion: how.checksVersion }),
    ...(input.rollbackFrom === undefined ? {} : { rollbackFrom: input.rollbackFrom }),
  });
  if (!created.ok) {
    return refused(
      409,
      "eval_in_progress",
      "An eval of this agent is already running. Wait for its result before publishing again.",
    );
  }
  const record = created.value;
  input.background.run(
    "orbit eval driver failed",
    () => runner.run({ record, team, orbitYaml: yaml }),
    { evalId: record.id, teamId: team.id },
  );
  return { kind: "started", eval: record };
}

const refused = (
  status: 403 | 409 | 422 | 503,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): GateOutcome => ({
  kind: "refused",
  status,
  code,
  message,
  ...(details ? { details } : {}),
});
