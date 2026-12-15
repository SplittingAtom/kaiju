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
  /** Uploads are virus-scanned on this site (unscanned uploads are then never sampled). */
  readonly scanning?: boolean;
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
  const inFlight = new Map<string, Promise<ContextStartersOutcome>>();

  /** Settings, the member's usable connectors, the artifacts and (model stage) the agent. */
  async function load(viewer: Viewer, request: ContextStartersRequest) {
    const siteFacts = await loadSiteCredentialFacts(db, viewer.userId);
    return withTeam(db, viewer.teamId, async (tx) => {
      const member = await readMemberInTx(tx, viewer.teamId, viewer.userId);
      if (!member.active || member.hidden) return { code: "disabled" as const };
      const usable = await usableConnectors(tx, viewer, new Date(), siteFacts);
      const resolved = await resolveArtifacts(
        tx,
        viewer,
        request.artifacts,
        usable,
        options.scanning === true,
      );
      if (!resolved) return { code: "unknown_artifact" as const };
      const agent =
        request.stage === "model"
          ? await agentContext(tx, viewer, request.agentId, usable)
          : undefined;
      return { resolved, agent };
    });
  }

  /**
   * The model stage's reads, after the cache missed and the rate token was taken: for the first
   * {@link CONTEXT_STARTER_SAMPLED_MAX} artifacts a text sample (files) or the picker's describe
   * and sample calls (connector objects); the rest metadata only. Every connector call takes a
   * further token of the member's context-starters limit; without one it is skipped.
   */
  async function readArtifacts(
    viewer: Viewer,
    resolved: readonly Resolved[],
    take: () => Promise<boolean>,
  ): Promise<PromptArtifact[]> {
    const sampled = resolved.slice(0, CONTEXT_STARTER_SAMPLED_MAX);
    const needsApps = sampled.some((r) => r.kind === "object" && (r.describe || r.sample));
    const apps = new Map<string, MemberApp>();
    if (needsApps) {
      for (const app of await memberApps(db, viewer.teamId, viewer.userId)) {
        if (!apps.has(app.connector.id)) apps.set(app.connector.id, app);
      }
    }
    const call = async (
      r: Extract<Resolved, { kind: "object" }>,
      which: "describe" | "sample",
    ): Promise<Record<string, unknown> | undefined> => {
      const app = apps.get(r.connectorId);
      const request = which === "describe" ? r.describe : r.sample;
      if (!app || !request || !(await take())) return undefined;
      return callObjectTool(options.calls(), viewer, app, request, which, r.objectKind);
    };
    const out: PromptArtifact[] = [];
    for (const [i, r] of resolved.entries()) {
      if (i >= CONTEXT_STARTER_SAMPLED_MAX) {
        out.push({ meta: r.meta });
      } else if (r.kind === "file") {
        const sample =
          r.blobKey && options.objects
            ? await readTextSample(options.objects, r.blobKey, AbortSignal.timeout(3_000))
            : undefined;
        out.push({ meta: r.meta, sample });
      } else {
        const described = await call(r, "describe");
        const meta = described ? { ...r.meta, ...columnsOf(described) } : r.meta;
        const sample = await call(r, "sample");
        out.push({ meta, sample: sample ? sampleOf(sample) : undefined });
      }
    }
    return out;
  }

  async function modelChips(
    viewer: Viewer,
    resolved: readonly Resolved[],
    agent: AgentContext,
    target: Extract<ModelTarget, { ok: true }>,
    key: string,
    take: () => Promise<boolean>,
  ): Promise<ContextStartersOutcome> {
    const client = options.client;
    if (!client) return template(templateChips(resolved.map((r) => r.meta)));
    const artifacts = await readArtifacts(viewer, resolved, take);
    // Columns learnt from the describe calls make better template chips for the fallback.
    const templates = templateChips(artifacts.map((a) => a.meta));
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

  /**
   * An artifact's version for the cache key, known without calling anything: a file's content
   * hash and name (a renamed copy is another key, so a chip never shows the old name), a connector
   * object's connector, kind, reference and name (CS-8's schema version would need the describe
   * call before the cache, which a hit must not cost).
   */
  const versionOf = (r: Resolved): string =>
    r.kind === "file"
      ? `file:${r.sha256}:${r.meta.name}`
      : `object:${schemaVersion(r.connectorId, r.objectKind, r.ref, [])}:${r.meta.name}`;

  async function modelStage(
    viewer: Viewer,
    request: ContextStartersRequest,
    resolved: readonly Resolved[],
    agent: AgentContext | undefined,
  ): Promise<ContextStartersOutcome> {
    const templates = templateChips(resolved.map((r) => r.meta));
    if (!agent) return template(templates);
    const target = await resolveModel(viewer.teamId);
    if (!target.ok) return template(templates);
    const key = cacheKey({
      userId: viewer.userId,
      agentId: request.agentId,
      abilities: [...agent.abilities.tools, ...agent.abilities.skills.map((s) => `skill:${s}`)],
      model: target.alias,
      versions: resolved.map(versionOf),
    });
    const cached = () =>
      withTeam(db, viewer.teamId, (tx) => readCached(tx, viewer.teamId, viewer.userId, key));
    // Look for a call in flight before any await, so a request that saw one always waits for it
    // (a first call finishing during the cache read can no longer send it to a second call).
    const member = `${viewer.teamId}:${viewer.userId}`;
    const running = inFlight.get(member);
    const hit = await cached();
    if (hit) return { ok: true, response: { chips: hit, source: "cache" } };
    if (running) {
      // A second request waits behind the first's result, then hits the cache; otherwise it gets
      // its own template chips (CSD-2), unless the first was refused by the rate limit.
      const first = await running.catch(() => undefined);
      const after = await cached();
      if (after) return { ok: true, response: { chips: after, source: "cache" } };
      return first && !first.ok && first.code === "rate_limited" ? first : template(templates);
    }
    const take = () =>
      hitRateLimit(db, `context-starters:${viewer.teamId}:${viewer.userId}`, CONTEXT_STARTERS_RATE);
    const work = (async (): Promise<ContextStartersOutcome> => {
      if (!(await take())) return { ok: false, code: "rate_limited" };
      return modelChips(viewer, resolved, agent, target, key, take);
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
