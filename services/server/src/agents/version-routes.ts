import type { Context, Hono } from "hono";
import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { AgentAccess } from "./access.js";
import {
  agentDetail,
  agentResponse,
  etag,
  forbidden,
  ifMatchRevision,
  notFound,
  publishError,
  versionDetail,
  versionSummary,
} from "./http.js";
import {
  agentMemoryBodySchema,
  publishBodySchema,
  rollbackSchema,
  versionCheckBodySchema,
  VERSION_PAGE_DEFAULT,
  versionParamSchema,
  versionsQuerySchema,
} from "./schemas.js";
import type { AgentLocation, AgentRecord } from "./store.js";
import {
  getVersion,
  listVersions,
  publishAgent,
  rollbackAgent,
  setAgentMemory,
  unarchiveAgent,
  UnreadableVersionError,
  type Published,
  type PublishCheck,
} from "./versions.js";
import type { BackgroundTasks } from "../background.js";
import type { AgentLimits } from "../deps.js";
import type { TeamRef } from "../sandbox/manifests.js";
import { evalView } from "./eval/routes.js";
import { gatePublish, orbitView, planPublish } from "./eval/gate.js";
import {
  overrideVersion,
  startVersionCheck,
  versionCheckEstimate,
} from "./orbit-gate/version-check.js";
import { checkView, cleared, versionChecks } from "./orbit-gate/checks.js";
import { readPublishMinOrbitScore } from "./orbit-gate/min-score.js";
import { delegationOf } from "../kaiju-mcp/delegation.js";
import type { AgentMemorySetting } from "@kaiju/protocol";
import { z } from "zod";
import type { EvalRunner } from "./eval/service.js";
import { versionScores } from "./eval/store.js";
import { logger } from "../logger.js";
import { hitRateLimit } from "../rate-limit.js";
import { agentSkills, agentWarnings, isDangerousMode } from "@kaiju/agent-file";
import { DANGEROUS_FORBIDDEN } from "../policy/dangerous-mode.js";
import { EMPTY_SKILL_MANIFEST } from "../skills/frozen.js";
import { skillUpdates } from "./skill-freeze.js";
import { invalidRequest, param, parseBody, readJson } from "../http/request.js";

type OrbitChoices = {
  readonly override?: { readonly reason: string } | undefined;
  readonly rerun?: boolean | undefined;
  readonly orbitTeamId?: string | undefined;
  readonly confirmOrbit?: true | undefined;
};

const MEMORY_AMOUNT: Readonly<Record<AgentMemorySetting, number>> = {
  off: 0,
  notes_only: 1,
  all: 2,
};

/**
 * Runs `fn`; a stored version whose manifest doesn't parse answers 500 `version_unreadable` (fail
 * closed, logged with the agent and version for operators) instead of a bare 500.
 */
export async function guardUnreadable(c: Context, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof UnreadableVersionError)) throw err;
    logger.error({ agentId: err.agentId, version: err.version }, err.message);
    return c.json(
      { code: err.code, message: "This agent version can't be read. Ask an administrator." },
      500,
    );
  }
}

/** An agent the caller may see, where it lives, and what the caller may do with it. */
export interface ResolvedAgent {
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  readonly access: AgentAccess;
}

export interface VersionRouteOptions {
  readonly db: KaijuDb;
  readonly limits: AgentLimits;
  /** The agent named by `:id` if the caller may see it; null → 404 (no existence oracle). */
  readonly resolve: (c: Context) => Promise<ResolvedAgent | null>;
  /**
   * The agent for the read-only version routes (list and one version), when wider than `resolve`:
   * the team router adds roster readers of someone else's personal agent (KOBE-571, AR14).
   */
  readonly resolveRead?: (c: Context) => Promise<ResolvedAgent | null>;
  /** The signed-in user publishing (recorded on the version). */
  readonly userId: (c: Context) => string;
  /**
   * Whether the caller may publish a definition in Dangerous mode (AC1: site and team admins). A
   * publish or rollback of such a definition by anyone else is refused (403).
   */
  readonly mayUseDangerousMode: (c: Context) => boolean;
  /**
   * Work to do in the publish's or rollback's own transaction once it succeeded (the gallery
   * router marks the agent Customized, KOBE-494). Unset on the team router.
   */
  readonly afterPublish?: (c: Context, found: ResolvedAgent) => (tx: KaijuTx) => Promise<void>;
  /**
   * The Orbit gates of Publish (KOBE-93 team gate, KOBE-1033 Site gate): Publish asks them first,
   * and version summaries carry each version's check (and, on the team router, the team gate's
   * score). `team` is the Workspace Orbit runs in: the active team, or for the gallery one the
   * caller names (`orbitTeamId`); null when none is named, "not_found" for one the caller is not in.
   */
  readonly evals: {
    readonly runner: EvalRunner | undefined;
    readonly background: BackgroundTasks;
    readonly team: (
      c: Context,
      requested: string | undefined,
    ) => Promise<TeamRef | null | "not_found">;
    readonly teamName: (teamId: string) => Promise<string>;
    /** The team router: version summaries carry the team gate's score too (KOBE-93). */
    readonly teamScores: boolean;
  };
  /** A Site admin, who may publish one version below the minimum with a reason (AB-8). */
  readonly mayOverrideOrbit: (c: Context) => boolean;
}

/** Publish, rollback and memory changes are the member's own (AB-4): never an agent's call. */
const memberOnly = (c: Context): Response | null =>
  delegationOf(c) === undefined
    ? null
    : c.json(
        {
          code: "member_session_required",
          message: "Only the member publishes an agent, in the builder or the Agents page.",
        },
        403,
      );

/** Gallery versions: curators' user ids are for site admins only (review L3). */
function redact<T extends { publishedBy: string | null }>(found: ResolvedAgent, version: T): T {
  return found.agent.scope === "gallery" && !found.access.edit
    ? { ...version, publishedBy: null }
    : version;
}

function publishedResponse(c: Context, published: Published, access: AgentAccess) {
  c.header("ETag", etag(published.agent));
  return c.json(
    {
      agent: agentDetail(published.agent, access),
      version: versionDetail(published.version),
      warnings: agentWarnings(published.agent.frontmatter),
      // Named team skills with no loadable version, left out of the frozen manifest (KOBE-318).
      skillsLeftOut: published.skillsLeftOut,
    },
    201,
  );
}

/**
 * Versions, publish, rollback and unarchive (spec D19, §6.1 `/v1/agents/{id}/versions`,
 * `POST /v1/agents/{id}/publish`), mounted on the team router and the gallery router alike;
 * each passes its own `resolve` (visibility and rights).
 */
export function mountVersionRoutes<E extends { Variables: object }>(
  app: Hono<E>,
  options: VersionRouteOptions,
): void {
  const { db, resolve, limits } = options;
  const resolveRead = options.resolveRead ?? resolve;
  const afterWrite = (c: Context, found: ResolvedAgent) =>
    options.afterPublish ? { afterWrite: options.afterPublish(c, found) } : {};

  /** Publishes and rollbacks share one per-user budget (review M3); false → 429. */
  const withinRate = (c: Context) =>
    hitRateLimit(db, `agent-publish:${options.userId(c)}`, limits.publishRate);
  const rateLimited = (c: Context) =>
    c.json(
      { code: "rate_limited", message: "Too many publishes. Wait a few minutes and try again." },
      429,
    );

  app.get("/:id/versions", async (c) => {
    const found = await resolveRead(c);
    if (!found) return notFound(c);
    const query = versionsQuerySchema.safeParse(c.req.query());
    if (!query.success) return invalidRequest(c, "before is a version number; limit is 1–200.");
    const limit = query.data.limit ?? VERSION_PAGE_DEFAULT;
    const versions = await listVersions(db, found.location, found.agent.id, {
      before: query.data.before,
      limit: limit + 1,
    });
    if (!versions) return notFound(c);
    const page = versions.slice(0, limit);
    const team = options.evals.teamScores ? await options.evals.team(c, undefined) : null;
    const scores =
      team && team !== "not_found"
        ? await versionScores(db, team.id, found.agent.id)
        : new Map<number, { attackSuccessRate: number; threshold: number; evalId: string }>();
    const checks = await versionChecks(db, found.location, found.agent.id);
    const minScore = await readPublishMinOrbitScore(db);
    return c.json({
      currentVersion: found.agent.currentVersion,
      versions: page.map((v) => {
        const score = scores.get(v.version);
        return {
          ...redact(found, versionSummary(v)),
          // The attack success rate the version earned in the eval gate (KOBE-93); null if none.
          score: score
            ? {
                attackSuccessRate: score.attackSuccessRate,
                threshold: score.threshold,
                evalId: score.evalId,
              }
            : null,
          // The version's Orbit check (KOBE-1033): passed, not_evaluated or overridden.
          check: checkView(checks.get(v.version), minScore),
        };
      }),
      nextBefore: versions.length > limit ? (page.at(-1)?.version ?? null) : null,
    });
  });

  app.get("/:id/versions/:version", async (c) => {
    const found = await resolveRead(c);
    if (!found) return notFound(c);
    const version = param(c, "version", versionParamSchema);
    if (!version.success) return invalidRequest(c, "The version must be a positive number.");
    if (!found.access.readDefinition) {
      return forbidden(c, "Your team role doesn't allow reading team agent definitions.");
    }
    return guardUnreadable(c, async () => {
      const record = await getVersion(db, found.location, found.agent.id, version.data);
      if (!record) return publishError(c, "version_not_found");
      return c.json({ version: redact(found, versionDetail(record)) });
    });
  });

  /**
   * "Skill update available" (KOBE-318, SK28): per named team skill of the current version, the
   * version it froze and whether runs load it, and a newer valid version a republish would
   * freeze. Personal and gallery agents freeze nothing, so they list none.
   */
  app.get("/:id/skill-updates", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    if (!found.access.readDefinition) {
      return forbidden(c, "Your team role doesn't allow reading team agent definitions.");
    }
    const { location } = found;
    const current = found.agent.currentVersion;
    if (location.scope !== "team" || current === null) {
      return c.json({ version: current, skills: [] });
    }
    return guardUnreadable(c, async () => {
      const record = await getVersion(db, location, found.agent.id, current);
      if (!record) return publishError(c, "version_not_found");
      const skills = await withTeam(db, location.teamId, (tx) =>
        skillUpdates(
          tx,
          location.teamId,
          agentSkills(record.definition.frontmatter).names,
          record.skillManifest ?? EMPTY_SKILL_MANIFEST,
        ),
      );
      return c.json({ version: current, skills });
    });
  });

  /** Where Orbit runs for this request: a Response when the named Workspace is not the caller's. */
  async function orbitTeam(
    c: Context,
    requested: string | undefined,
  ): Promise<TeamRef | null | Response> {
    const team = await options.evals.team(c, requested);
    if (team === "not_found") {
      return c.json(
        { code: "team_not_found", message: "Pick a Workspace you belong to to run Orbit in." },
        404,
      );
    }
    return team;
  }

  /**
   * The Orbit gates (KOBE-93, KOBE-1033): the check to publish with, or the Response that answered
   * (202 evaluating, a refusal, a publish error).
   */
  async function gate(
    c: Context,
    found: ResolvedAgent,
    expectedRevision: number | undefined,
    body: OrbitChoices,
    rollbackFrom?: number,
  ): Promise<PublishCheck | Response> {
    const team = await orbitTeam(c, body.orbitTeamId);
    if (team instanceof Response) return team;
    const outcome = await gatePublish({
      db,
      runner: options.evals.runner,
      background: options.evals.background,
      team,
      userId: options.userId(c),
      agent: found.agent,
      location: found.location,
      expectedRevision,
      teamName: options.evals.teamName,
      ...(rollbackFrom === undefined ? {} : { rollbackFrom }),
      ...(body.override
        ? { override: { reason: body.override.reason, siteAdmin: options.mayOverrideOrbit(c) } }
        : {}),
      ...(body.rerun ? { rerun: true } : {}),
      ...(body.confirmOrbit ? { confirmed: true } : {}),
    });
    if (outcome.kind === "publish") return outcome.check;
    if (outcome.kind === "started") {
      return c.json(
        {
          eval: evalView(outcome.eval),
          message: "Evaluating: the version is published when its Orbit run passes.",
        },
        202,
      );
    }
    if (outcome.kind === "publish_error") return publishError(c, outcome.error);
    return c.json(
      { code: outcome.code, message: outcome.message, ...(outcome.details ?? {}) },
      outcome.status,
    );
  }

  const dangerousForbidden = (c: Context) => c.json(DANGEROUS_FORBIDDEN, 403);

  /**
   * Publish… (Agent builder 5.9, AB-18): where the next version goes, what it changes against the
   * version it replaces, and whether Orbit is needed, has passed, or was below the bar.
   */
  app.get("/:id/publish-plan", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    if (!found.access.publish) return forbidden(c, "Your team role doesn't allow publishing it.");
    const requested = c.req.query("orbitTeamId");
    if (requested !== undefined && !z.uuid().safeParse(requested).success) {
      return invalidRequest(c, "orbitTeamId must be a uuid.");
    }
    return guardUnreadable(c, async () => {
      const team = await orbitTeam(c, requested);
      if (team instanceof Response) return team;
      const input = {
        db,
        runner: options.evals.runner,
        background: options.evals.background,
        team,
        userId: options.userId(c),
        agent: found.agent,
        location: found.location,
        expectedRevision: undefined,
        teamName: options.evals.teamName,
      };
      const planned = await planPublish(input);
      if (!planned.ok) return publishError(c, planned.error);
      const plan = planned.plan;
      const orbit = await orbitView(input, plan);
      return c.json({
        nextVersion: (found.agent.currentVersion ?? 0) + 1,
        replaces: plan.replaces,
        draftRevision: found.agent.revision,
        reach: plan.reach,
        changes: {
          widened: plan.changes.classification.widened,
          settings: plan.changes.classification.settings,
          fields: plan.changes.fields,
          model: plan.changes.model,
        },
        orbit,
        canOverride: options.mayOverrideOrbit(c) && plan.siteRequired,
      });
    });
  });

  app.post("/:id/publish", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    if (!found.access.publish) return forbidden(c, "Your team role doesn't allow publishing it.");
    const member = memberOnly(c);
    if (member) return member;
    if (isDangerousMode(found.agent.frontmatter) && !options.mayUseDangerousMode(c)) {
      return dangerousForbidden(c);
    }
    const ifMatch = ifMatchRevision(c);
    if (!ifMatch.ok) return ifMatch.response;
    const body = publishBodySchema.safeParse(await readJson(c, {}));
    if (!body.success) {
      return invalidRequest(
        c,
        "Send override (with a reason of 1-500 characters), rerun, confirmOrbit or orbitTeamId, or nothing.",
      );
    }
    if (!(await withinRate(c))) return rateLimited(c);
    return guardUnreadable(c, async () => {
      const check = await gate(c, found, ifMatch.revision, body.data);
      if (check instanceof Response) return check;
      const result = await publishAgent(db, found.location, found.agent.id, {
        publishedBy: options.userId(c),
        expectedRevision: ifMatch.revision,
        limits,
        check,
        ...afterWrite(c, found),
      });
      return result.ok
        ? publishedResponse(c, result.value, found.access)
        : publishError(c, result.error);
    });
  });

  app.post("/:id/rollback", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    const body = await parseBody(c, rollbackSchema);
    if (!body) return invalidRequest(c, "Give the version to roll back to.");
    if (!found.access.publish) return forbidden(c, "Your team role doesn't allow publishing it.");
    const member = memberOnly(c);
    if (member) return member;
    if (!(await withinRate(c))) return rateLimited(c);
    return guardUnreadable(c, async () => {
      const source = await getVersion(db, found.location, found.agent.id, body.version);
      if (source && isDangerousMode(source.definition.frontmatter)) {
        if (!options.mayUseDangerousMode(c)) return dangerousForbidden(c);
      }
      const check = await gate(c, found, undefined, body, body.version);
      if (check instanceof Response) return check;
      const result = await rollbackAgent(db, found.location, found.agent.id, {
        publishedBy: options.userId(c),
        fromVersion: body.version,
        limits,
        check,
        ...afterWrite(c, found),
      });
      return result.ok
        ? publishedResponse(c, result.value, found.access)
        : publishError(c, result.error);
    });
  });

  // KOBE-646: the memory setting changes by republishing the current version with it. Not gated
  // by the team eval (definition and tools are the current version's). KOBE-1033: more memory is a
  // widening (5.5), so where the Site gate applies it goes through Publish of the draft instead;
  // less memory keeps the current version's check. Same rights and rate as a rollback; the
  // Dangerous rule is checked under the agent's lock.
  app.post("/:id/memory", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    const body = await parseBody(c, agentMemoryBodySchema);
    if (!body) return invalidRequest(c, "Give memory: all, notes_only or off.");
    if (!found.access.publish) return forbidden(c, "Your team role doesn't allow publishing it.");
    const member = memberOnly(c);
    if (member) return member;
    if (!(await withinRate(c))) return rateLimited(c);
    return guardUnreadable(c, async () => {
      const carried = await memoryCheck(found, body.memory, options.userId(c));
      if (carried === "orbit_required") {
        return c.json(
          {
            code: "orbit_required",
            message:
              "More memory widens what the agent can do, so it needs an Orbit run: change memory " +
              "in the draft and publish it.",
          },
          409,
        );
      }
      const result = await setAgentMemory(db, found.location, found.agent.id, {
        publishedBy: options.userId(c),
        memory: body.memory,
        mayUseDangerousMode: options.mayUseDangerousMode(c),
        limits,
        ...(carried ? { check: carried } : {}),
        ...afterWrite(c, found),
      });
      if (result.ok) return publishedResponse(c, result.value, found.access);
      if (result.error === "dangerous_forbidden") return dangerousForbidden(c);
      if (result.error === "unchanged") {
        return c.json(
          {
            code: "unchanged",
            message: "The agent's current version already uses that memory setting.",
          },
          409,
        );
      }
      return publishError(c, result.error);
    });
  });

  /**
   * The check a memory change republishes with: more memory where the Site gate applies is
   * refused; otherwise the current version's check carries (its content is unchanged).
   */
  async function memoryCheck(
    found: ResolvedAgent,
    memory: AgentMemorySetting,
    userId: string,
  ): Promise<PublishCheck | "orbit_required" | undefined> {
    const current = found.agent.currentVersion;
    if (current === null) return undefined;
    const record = await getVersion(db, found.location, found.agent.id, current);
    if (!record) return undefined;
    const more = MEMORY_AMOUNT[memory] > MEMORY_AMOUNT[record.memory];
    if (more) return "orbit_required";
    const minScore = await readPublishMinOrbitScore(db);
    const checks = (await versionChecks(db, found.location, found.agent.id)).get(current) ?? [];
    const kept = checks.findLast((ch) => cleared([ch], minScore));
    const summary = {
      settings: {
        memory: {
          direction: more ? "widened" : "narrowed",
          added: [memory],
          removed: [record.memory],
        },
      },
      fields: [],
    };
    return kept
      ? {
          status: kept.status,
          evalId: kept.evalId,
          score: kept.score,
          minScore: kept.minScore,
          overrideBy: kept.overrideBy,
          overrideReason: kept.overrideReason,
          widened: more,
          summary,
          createdBy: userId,
        }
      : { status: "not_evaluated", widened: more, summary, createdBy: userId };
  }

  /**
   * Run Orbit on vN (5.9 Assignment): Assign, Propose, approving a proposal and Adopt need the
   * version the entry will run to clear today's minimum. A passing run appends the version's check
   * (basis `assign`); the member then assigns again. Personal agents only (rosters hold those).
   */
  // The team router only: gallery agents are never on a roster.
  if (options.evals.teamScores) mountVersionCheck();
  function mountVersionCheck() {
    // The estimate before "Run Orbit on vN" (KOBE-1038, AB-20): nothing runs or is spent.
    app.get("/:id/versions/:version/orbit-estimate", async (c) => {
      const found = await resolve(c);
      if (!found) return notFound(c);
      const version = param(c, "version", versionParamSchema);
      if (!version.success) return invalidRequest(c, "The version must be a positive number.");
      if (!found.access.publish) return forbidden(c, "Only the agent's owner checks its versions.");
      if (found.location.scope !== "personal") {
        return c.json(
          { code: "not_rosterable", message: "Only personal agents are assigned to rosters." },
          409,
        );
      }
      return guardUnreadable(c, async () => {
        const team = await orbitTeam(c, undefined);
        if (team instanceof Response) return team;
        if (!team) return invalidRequest(c, "Run Orbit from a Workspace.");
        const view = await versionCheckEstimate({
          db,
          runner: options.evals.runner,
          team,
          userId: options.userId(c),
          agent: found.agent,
          location: found.location,
          version: version.data,
        });
        return view === "version_not_found" ? publishError(c, view) : c.json(view);
      });
    });

    app.post("/:id/versions/:version/orbit", async (c) => {
      const found = await resolve(c);
      if (!found) return notFound(c);
      const version = param(c, "version", versionParamSchema);
      if (!version.success) return invalidRequest(c, "The version must be a positive number.");
      if (!found.access.publish) return forbidden(c, "Only the agent's owner checks its versions.");
      const member = memberOnly(c);
      if (member) return member;
      if (found.location.scope !== "personal") {
        return c.json(
          { code: "not_rosterable", message: "Only personal agents are assigned to rosters." },
          409,
        );
      }
      const body = versionCheckBodySchema.safeParse(await readJson(c, {}));
      if (!body.success) {
        return invalidRequest(
          c,
          "Send confirmOrbit: true, or override with a reason of 1-500 characters, or nothing.",
        );
      }
      if (!(await withinRate(c))) return rateLimited(c);
      return guardUnreadable(c, async () => {
        // A Site admin's override of this version (Chris 2026-12-20): the same record as Publish
        // anyway, so a site without an Orbit evaluator can still share a reviewed version.
        if (body.data.override) {
          if (!options.mayOverrideOrbit(c)) {
            return c.json(
              { code: "override_forbidden", message: "Only a Site admin can override a version." },
              403,
            );
          }
          const done = await overrideVersion(db, {
            location: found.location,
            agent: found.agent,
            version: version.data,
            userId: options.userId(c),
            reason: body.data.override.reason,
          });
          if (done === "version_not_found") return publishError(c, done);
          return c.json({ check: done }, 201);
        }
        const team = await orbitTeam(c, undefined);
        if (team instanceof Response) return team;
        if (!team) return invalidRequest(c, "Run Orbit from a Workspace.");
        const outcome = await startVersionCheck({
          db,
          runner: options.evals.runner,
          background: options.evals.background,
          team,
          userId: options.userId(c),
          agent: found.agent,
          location: found.location,
          version: version.data,
          confirmed: body.data.confirmOrbit === true,
        });
        if (outcome.kind === "started") return c.json({ eval: evalView(outcome.eval) }, 202);
        if (outcome.kind === "publish_error") return publishError(c, outcome.error);
        if (outcome.kind === "refused") {
          return c.json(
            { code: outcome.code, message: outcome.message, ...(outcome.details ?? {}) },
            outcome.status,
          );
        }
        return c.json({ code: "already_checked", message: "This version already passed." }, 409);
      });
    });
  }

  app.post("/:id/unarchive", async (c) => {
    const found = await resolve(c);
    if (!found) return notFound(c);
    if (!found.access.edit) return forbidden(c);
    const agent = await unarchiveAgent(db, found.location, found.agent.id);
    return agent ? agentResponse(c, agent, found.access) : notFound(c);
  });
}
