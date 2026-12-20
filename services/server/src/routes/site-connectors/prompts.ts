import { Hono } from "hono";
import { z } from "zod";
import { CONNECTOR_PROMPT_NAME_PATTERN } from "@kaiju/db";
import type { AuthVariables } from "../../auth/session.js";
import { reviewConnectorPrompt, reviewConnectorPrompts } from "../../connectors/prompt-store.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import { idSchema, notFound, type ConnectorKit } from "./shared.js";

/**
 * A connector's prompts (KOBE-988, MCP-6): the Site admin's review. Listed and drift-checked by
 * the refresh (and Re-probe); each definition is approved or rejected by its hash. Only approved
 * prompts can be offered, and only in Workspaces whose admins enabled them.
 */
export const reviewSchema = z.strictObject({
  name: z.string().regex(CONNECTOR_PROMPT_NAME_PATTERN),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  decision: z.enum(["approve", "reject"]),
});

const REVIEW_MESSAGES = {
  stale: "That prompt changed again since you reviewed it. Review it again.",
  not_pending: "That prompt is not waiting for review.",
} as const;

export function connectorPromptRoutes(kit: ConnectorKit): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const { db } = kit;

  app.get("/:id/prompts", async (c) => {
    const id = param(c, "id", idSchema);
    const review = id.success ? await reviewConnectorPrompts(db, id.data) : undefined;
    if (!review) return notFound(c);
    return c.json({
      skipped: review.skipped,
      prompts: review.prompts.map((p) => ({
        name: p.name,
        state: p.state,
        definition: p.definition,
        hash: p.hash,
        proposed: p.proposed,
        reviewed_at: p.reviewedAt,
        listed_at: p.listedAt,
      })),
    });
  });

  app.post("/:id/prompts/review", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return notFound(c);
    const input = await parseBody(c, reviewSchema);
    if (!input) {
      return invalidRequest(c, "Send name, hash (of the definition you reviewed) and decision.");
    }
    const result = await reviewConnectorPrompt(db, id.data, input, c.get("user").id);
    if (result.ok) return c.json({ name: input.name, state: result.state });
    if (result.error === "not_found") {
      return c.json({ code: "not_found", message: "That connector has no such prompt." }, 404);
    }
    return c.json({ code: result.error, message: REVIEW_MESSAGES[result.error] }, 409);
  });

  return app;
}
