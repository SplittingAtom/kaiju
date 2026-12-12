import { randomBytes } from "node:crypto";
import { withTeam, type KaijuDb } from "@kaiju/db";
import {
  CONTEXT_STARTER_SAMPLED_MAX,
  CONTEXT_STARTERS_RATE,
  SERVER_CALL_LIMITS,
  type ContextStarterChip,
  type ContextStartersRequest,
  type ContextStartersResponse,
} from "@kaiju/protocol";
import type { Logger } from "pino";
import type { AppCallDeps } from "../apps/call.js";
import { memberApps, type MemberApp } from "../apps/catalog.js";
import { loadSiteCredentialFacts } from "../connectors/site-credential-store.js";
import { ServerCallError, type ServerCallClient } from "../models/gateway-client.js";
import { hitRateLimit } from "../rate-limit.js";
import { resolveManifestModel, type ModelTarget } from "../skills/manifest/generate.js";
import { usableConnectors } from "../smart-starters/chips.js";
import type { ObjectStore } from "../workspace-sync/object-store.js";
import { agentContext, type AgentContext } from "./agent.js";
import { readTextSample, resolveArtifacts, type Resolved } from "./artifacts.js";
import { cacheKey, readCached, schemaVersion, writeCached } from "./cache.js";
import { callObjectTool, columnsOf, sampleOf } from "./objects.js";
import { contextStarterMessages, screenReply, type PromptArtifact } from "./prompt.js";
import { readMemberInTx } from "./settings.js";
import { templateChips } from "./templates.js";
import type { ArtifactMeta } from "./artifact-meta.js";

/**
 * Context-aware starters (KOBE-1001, spec docs/specs/smart-starters.md section 7): one endpoint,
 * two stages. `template`: the artifacts are resolved with the member's access and the template
 * rules answer at once (no sample, no model, no budget, no rate token). `model`: the picker's
 * describe calls (connector objects) give schema versions, the cache answers a hit for free; a
 * miss takes one rate token (20 a minute per member, every replica), waits for any model call of
 * the member's on this replica, reads the samples, and asks the Workspace's default model under
 * the member's own budget lines (run-less `context_starters` server call, KOBE-564's recipe). A
 * failed call, cap, budget refusal or unusable reply keeps the template chips (CSD-2).
 */

export type ContextStartersOutcome =
  | { readonly ok: true; readonly response: ContextStartersResponse }
  | { readonly ok: false; readonly code: "disabled" | "unknown_artifact" | "rate_limited" };

export interface ContextStarters {
  serve(
    viewer: { readonly teamId: string; readonly userId: string },
    request: ContextStartersRequest,
  ): Promise<ContextStartersOutcome>;
}

export interface ContextStartersOptions {
  readonly db: KaijuDb;
  /** Undefined when server calls are not configured: the model stage gives template chips. */
  readonly client: ServerCallClient | undefined;
  /** Undefined without an object store: files give metadata only. */
  readonly objects: Pick<ObjectStore, "get"> | undefined;
  /** The app-call checks and proxy, read at call time (`appCallDepsFor`). */
  readonly calls: () => AppCallDeps;
  readonly log: Pick<Logger, "warn" | "info">;
  /** Seams for tests. */
  readonly resolveModel?: (teamId: string) => Promise<ModelTarget>;
  readonly nonce?: () => string;
}

type Viewer = { readonly teamId: string; readonly userId: string };

const template = (chips: ContextStarterChip[]): ContextStartersOutcome => ({
  ok: true,
  response: { chips, source: "template" },
});

export function createContextStarters(options: ContextStartersOptions): ContextStarters {
  const { db, log } = options;
  const resolveModel =
    options.resolveModel ?? ((teamId: string) => resolveManifestModel(db, teamId, undefined));
  const nonce = options.nonce ?? (() => randomBytes(12).toString("hex"));
  // One model call per member at a time on this replica (spec 7.3); across replicas the rate
  // limit and the gateway's reservations bound a member.
  const inFlight = new Map<string, Promise<unknown>>();

  /** Settings, the member's usable connectors, the artifacts and (model stage) the agent. */
  async function load(viewer: Viewer, request: ContextStartersRequest) {
    const siteFacts = await loadSiteCredentialFacts(db, viewer.userId);
    return withTeam(db, viewer.teamId, async (tx) => {
      const member = await readMemberInTx(tx, viewer.teamId, viewer.userId);
      if (!member.active || member.hidden) return { code: "disabled" as const };
      const usable = await usableConnectors(tx, viewer, new Date(), siteFacts);
      const resolved = await resolveArtifacts(tx, viewer, request.artifacts, usable);
      if (!resolved) return { code: "unknown_artifact" as const };
      const agent =
        request.stage === "model"
          ? await agentContext(tx, viewer, request.agentId, usable)
          : undefined;
      return { resolved, agent };
    });
  }

  /** Connector objects with their describe call's columns (and the picker apps used). */
  async function describeObjects(
    viewer: Viewer,
    resolved: readonly Resolved[],
  ): Promise<{ metas: ArtifactMeta[]; versions: string[]; apps: Map<string, MemberApp> }> {
    const needsApps = resolved.some((r) => r.kind === "object" && (r.describe || r.sample));
    const apps = new Map<string, MemberApp>();
    if (needsApps) {
      for (const app of await memberApps(db, viewer.teamId, viewer.userId)) {
        if (!apps.has(app.connector.id)) apps.set(app.connector.id, app);
      }
    }
    const metas: ArtifactMeta[] = [];
    const versions: string[] = [];
    for (const r of resolved) {
      if (r.kind === "file") {
        metas.push(r.meta);
        versions.push(`file:${r.sha256}`);
        continue;
      }
      const app = apps.get(r.connectorId);
      let meta: Extract<ArtifactMeta, { kind: "table" | "view" | "item" }> = r.meta;
      if (app && r.describe) {
        const result = await callObjectTool(
          options.calls(),
          viewer,
          app,
          r.describe,
          "describe",
          r.objectKind,
        );
        if (result) meta = { ...r.meta, ...columnsOf(result) };
      }
      metas.push(meta);
      const columns = meta.columns ?? [];
      versions.push(`object:${schemaVersion(r.connectorId, r.objectKind, r.ref, columns)}`);
    }
    return { metas, versions, apps };
  }

  async function samples(
    viewer: Viewer,
    resolved: readonly Resolved[],
    apps: ReadonlyMap<string, MemberApp>,
  ) {
    const out = [];
    for (const [i, r] of resolved.entries()) {
      if (i >= CONTEXT_STARTER_SAMPLED_MAX) {
        out.push(undefined);
      } else if (r.kind === "file") {
        out.push(
          r.blobKey && options.objects
            ? await readTextSample(options.objects, r.blobKey, AbortSignal.timeout(3_000))
            : undefined,
        );
      } else {
        const app = apps.get(r.connectorId);
        const result =
          app && r.sample
            ? await callObjectTool(options.calls(), viewer, app, r.sample, "sample", r.objectKind)
            : undefined;
        out.push(result ? sampleOf(result) : undefined);
      }
    }
    return out;
  }

  async function modelChips(
    viewer: Viewer,
    resolved: readonly Resolved[],
    agent: AgentContext,
    target: Extract<ModelTarget, { ok: true }>,
    described: Awaited<ReturnType<typeof describeObjects>>,
    templates: ContextStarterChip[],
    key: string,
  ): Promise<ContextStartersOutcome> {
    const client = options.client;
    if (!client) return template(templates);
    const sampled = await samples(viewer, resolved, described.apps);
    const artifacts: PromptArtifact[] = described.metas.map((meta, i) => ({
      meta,
      sample: sampled[i],
    }));
    const messages = contextStarterMessages(artifacts, agent.abilities, nonce());
    if (!messages) return template(templates);
    let reply: string;
    try {
      reply = await client.complete({
        purpose: "context_starters",
        teamId: viewer.teamId,
        userId: viewer.userId,
        model: target.gatewayModel,
        reasoning: target.reasoning,
        messages,
        signal: AbortSignal.timeout(SERVER_CALL_LIMITS.context_starters.timeout_ms),
      });
    } catch (err) {
      const code = err instanceof ServerCallError ? err.code : "error";
      log.info(
        { purpose: "context_starters", team_id: viewer.teamId, model: target.alias, code },
        "context starters call failed; template chips kept",
      );
      return template(templates);
    }
    const chips = screenReply(reply, {
      templates,
      knownTools: agent.known,
      agent: agent.abilities,
    });
    if (chips.length === 0) return template(templates);
    await withTeam(db, viewer.teamId, (tx) =>
      writeCached(tx, viewer.teamId, viewer.userId, key, chips),
    );
    return { ok: true, response: { chips, source: "model" } };
  }

  async function modelStage(
    viewer: Viewer,
    request: ContextStartersRequest,
    resolved: readonly Resolved[],
    agent: AgentContext | undefined,
  ): Promise<ContextStartersOutcome> {
    const described = await describeObjects(viewer, resolved);
    const templates = templateChips(described.metas);
    if (!agent) return template(templates);
    const target = await resolveModel(viewer.teamId);
    if (!target.ok) return template(templates);
    const key = cacheKey({
      userId: viewer.userId,
      agentId: request.agentId,
      abilities: [...agent.abilities.tools, ...agent.abilities.skills.map((s) => `skill:${s}`)],
      model: target.alias,
      versions: described.versions,
    });
    const cached = () =>
      withTeam(db, viewer.teamId, (tx) => readCached(tx, viewer.teamId, viewer.userId, key));
    const hit = await cached();
    if (hit) return { ok: true, response: { chips: hit, source: "cache" } };
    const member = `${viewer.teamId}:${viewer.userId}`;
    const running = inFlight.get(member);
    if (running) {
      // A second request waits behind the first's result, then hits the cache or is refused.
      await running.catch(() => undefined);
      const after = await cached();
      return after
        ? { ok: true, response: { chips: after, source: "cache" } }
        : { ok: false, code: "rate_limited" };
    }
    const work = (async (): Promise<ContextStartersOutcome> => {
      const admitted = await hitRateLimit(
        db,
        `context-starters:${viewer.teamId}:${viewer.userId}`,
        CONTEXT_STARTERS_RATE,
      );
      if (!admitted) return { ok: false, code: "rate_limited" };
      return modelChips(viewer, resolved, agent, target, described, templates, key);
    })();
    inFlight.set(member, work);
    try {
      return await work;
    } finally {
      inFlight.delete(member);
    }
  }

  return {
    async serve(viewer, request) {
      const loaded = await load(viewer, request);
      if ("code" in loaded) return { ok: false, code: loaded.code };
      if (request.stage === "template") {
        return template(templateChips(loaded.resolved.map((r) => r.meta)));
      }
      return modelStage(viewer, request, loaded.resolved, loaded.agent);
    },
  };
}
