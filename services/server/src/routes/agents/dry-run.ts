import type { Hono } from "hono";
import { z } from "zod";
import { AGENT_DRY_RUN_REQUEST_MAX, AGENT_DRY_RUN_TOOLS_MAX } from "@kaiju/protocol";
import { agentAccess } from "../../agents/access.js";
import { notFound } from "../../agents/http.js";
import type { TeamVariables } from "../../authz/middleware.js";
import { invalidRequest, parseBody } from "../../http/request.js";
import { delegationOf } from "../../kaiju-mcp/delegation.js";
import { actorOf, type AgentKit, type Ctx } from "./shared.js";

export const memberDryRunSchema = z.strictObject({
  request: z.string().trim().min(1).max(AGENT_DRY_RUN_REQUEST_MAX),
  /** "What if it called…": tools checked as well, whatever the model picks. */
  tools: z.array(z.string().trim().min(1).max(256)).max(AGENT_DRY_RUN_TOOLS_MAX).optional(),
});

const STATUS: Readonly<Record<string, 404 | 409 | 429>> = {
  not_found: 404,
  rate_limited: 429,
};

/**
 * The builder's dry run (KOBE-1039, spec agent-builder 5.8, AB-6): `POST /:id/dry-run` with a
 * sample request answers which tools the saved draft would call for it and whether each would be
 * allowed, would ask or be refused, with the policy engine's reason. Nothing runs; one model call
 * (usage kind `agent_dry_run`, the member's budget) and one audit line. The same dry run as the
 * agent's `dry_run_agent_draft`, for a member who may edit the agent (team and personal agents;
 * gallery agents are edited in the Site console). Member sessions only: never a Kaiju MCP caller.
 */
export function mountAgentDryRun(app: Hono<{ Variables: TeamVariables }>, kit: AgentKit): void {
  const { visible, deps } = kit;
  app.post("/:id/dry-run", async (raw) => {
    const c = raw as Ctx;
    if (delegationOf(c) !== undefined)
      return c.json(
        {
          code: "member_session_required",
          message: "Dry runs start from the agent builder, by the member.",
        },
        403,
      );
    const agent = await visible(c);
    if (!agent || agent.scope === "gallery") return notFound(c);
    if (!agentAccess(actorOf(c), agent).edit)
      return c.json(
        { code: "forbidden", message: "Only people who may edit this agent can dry-run it." },
        403,
      );
    const body = await parseBody(c, memberDryRunSchema);
    if (!body) return invalidRequest(c, "Send a request (and optionally tools to check).");
    const out = await deps.agentDraftAgentTools.memberDryRun(
      { teamId: c.get("team").id, userId: c.get("user").id, role: c.get("team").role },
      { agent_id: agent.id, request: body.request, ...(body.tools ? { tools: body.tools } : {}) },
    );
    if (!out.ok) return c.json({ code: out.code, message: out.message }, STATUS[out.code] ?? 409);
    return c.json(out.result);
  });
}
