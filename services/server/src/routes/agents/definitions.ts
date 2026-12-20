import { Hono } from "hono";
import { agentWarnings } from "@kaiju/agent-file";
import { agentAccess } from "../../agents/access.js";
import {
  agentBodyLimit,
  agentDetail,
  agentResponse,
  agentSummary,
  etag,
  exportResponse,
  forbidden,
  notFound,
  readAgentInput,
  ifMatchRevision,
} from "../../agents/http.js";
import { updateMetaSchema } from "../../agents/schemas.js";
import { inLocation } from "../../agents/store.js";
import { addScenarios, scenarioInputsOf } from "../../agents/scenarios/copy.js";
import { saveMemberDraft } from "../../agents/drafts/service.js";
import { draftError, heldResponse } from "./drafts.js";
import { AgentRosteredError, refuseIfRostered } from "../../agents/roster.js";
import { pendingTransfer } from "../../agents/roster-transfer.js";
import { rosterError } from "../agent-roster.js";
import { deleteOrArchiveAgent } from "../../agents/versions.js";
import { recordAuditAfter } from "../../audit/record.js";
import { type TeamVariables } from "../../authz/middleware.js";
import { invalidRequest } from "../../http/request.js";
import { actorOf, refuseDangerous, locationFor, type AgentKit } from "./shared.js";

/** One agent: read (or its roster or transfer view), export, update, delete or archive. */
export function agentDefinitionRoutes(kit: AgentKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { db, visible, rosterView, offeredAgent } = kit;

  app.get("/:id", async (c) => {
    const agent = await visible(c);
    if (!agent) return (await rosterView(c)) ?? offeredAgent(c);
    const access = agentAccess(actorOf(c), agent);
    if (!access.readDefinition) return c.json({ agent: agentSummary(agent, access) });
    if (agent.scope !== "personal") return agentResponse(c, agent, access);
    // The owner sees a pending transfer of their agent (KOBE-568, AR10).
    c.header("ETag", etag(agent));
    return c.json({
      agent: agentDetail(agent, access),
      warnings: agentWarnings(agent.frontmatter),
      transfer: await pendingTransfer(db, agent.id),
    });
  });

  app.get("/:id/export", async (c) => {
    const agent = await visible(c);
    if (!agent) return notFound(c);
    if (!agentAccess(actorOf(c), agent).readDefinition) {
      return forbidden(c, "Your team role doesn't allow exporting team agents.");
    }
    await recordAuditAfter(db, {
      action: "agent.exported",
      teamId: agent.scope === "team" ? c.get("team").id : null,
      target: { agentId: agent.id, scope: agent.scope, slug: agent.slug },
    });
    // Scenarios travel with the file (KOBE-1032): readers of the definition read them too.
    const location = locationFor(c, agent.scope);
    const scenarios = await inLocation(db, location, (tx) =>
      scenarioInputsOf(tx, location, agent.id),
    );
    return exportResponse(c, agent, scenarios);
  });

  app.put("/:id", agentBodyLimit, async (c) => {
    const agent = await visible(c);
    if (!agent) return notFound(c);
    const access = agentAccess(actorOf(c), agent);
    if (!access.edit) return forbidden(c);
    const ifMatch = ifMatchRevision(c);
    if (!ifMatch.ok) return ifMatch.response;
    const input = await readAgentInput(c);
    if (!input.ok) return input.response;
    const meta = updateMetaSchema.safeParse(input.meta);
    if (!meta.success) {
      return invalidRequest(c, "Send only frontmatter, prompt and memory; slugs can't change.");
    }
    const dangerous = refuseDangerous(c, input.definition);
    if (dangerous) return dangerous;
    // KOBE-1030: a revision per save; held per field while an agent turn holds the draft.
    const location = locationFor(c, agent.scope);
    const scenarios = input.scenarios;
    const result = await saveMemberDraft(db, location, agent.id, {
      userId: c.get("user").id,
      state: input.definition,
      memory: meta.data.memory,
      expectedRevision: ifMatch.revision,
      source: input.source,
      // An imported file with `kaiju.scenarios` replaces the agent's scenarios (KOBE-1032) on a
      // direct save, inside the save's revision; a file without the block leaves them as they are.
      ...(scenarios === undefined
        ? {}
        : {
            beforeRevision: (tx: Parameters<typeof addScenarios>[0]) =>
              addScenarios(tx, location, agent, scenarios, c.get("user").id, {
                change: "imported",
                teamId: agent.scope === "team" ? c.get("team").id : null,
              }),
          }),
    });
    if (!result.ok) return draftError(c, result, access);
    if (result.held.length > 0) return heldResponse(c, result.agent, access, result.held);
    return agentResponse(c, result.agent, access);
  });

  /** Never published: deleted (204). Published: archived (200), its versions stay pinned. */
  app.delete("/:id", async (c) => {
    const agent = await visible(c);
    if (!agent) return notFound(c);
    const access = agentAccess(actorOf(c), agent);
    if (!access.edit) return forbidden(c);
    // A never-published personal agent on a roster (or proposed) is not deleted (§6.3).
    const guard = agent.scope === "personal" ? () => refuseIfRostered(db, agent.id) : undefined;
    let removed;
    try {
      removed = await deleteOrArchiveAgent(
        db,
        locationFor(c, agent.scope),
        agent.id,
        undefined,
        null,
        guard,
      );
    } catch (err) {
      if (err instanceof AgentRosteredError) return rosterError(c, "agent_rostered");
      throw err;
    }
    if (!removed) return notFound(c);
    return removed.kind === "deleted" ? c.body(null, 204) : agentResponse(c, removed.agent, access);
  });

  return app;
}
