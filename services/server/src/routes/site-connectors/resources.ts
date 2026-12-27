import { Hono } from "hono";
import { z } from "zod";
import { resourceTemplateDefinitionText } from "@kaiju/db";
import type { AuthVariables } from "../../auth/session.js";
import {
  reviewConnectorResources,
  reviewResourceTemplate,
  setResourcesEnabled,
} from "../../connectors/resource-store.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import { idSchema, notFound, type ConnectorKit } from "./shared.js";

/**
 * A connector's resources (KOBE-1119, RS-1; spec connector-resources §4.1): the Site admin's
 * switch "Let agents read this connector's resources" (CR-1, off by default) and the review of
 * its resource templates, each approved or disabled by the hash of the definition the admin saw
 * (CR-2). Listed and drift-checked by the refresh (and Re-probe). Site admins
 * (`site.connectors.manage`, checked by the parent router), like connector tool approval.
 */
export const resourcesSwitchSchema = z.strictObject({ enabled: z.boolean() });

export const templateReviewSchema = z.strictObject({
  template_id: z.uuid(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  decision: z.enum(["approve", "disable"]),
});

const REVIEW_MESSAGES = {
  stale: "That template changed again since you reviewed it. Review it again.",
  not_pending: "That template is not waiting for this decision.",
} as const;

export function connectorResourceRoutes(kit: ConnectorKit): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const { db } = kit;

  app.get("/:id/resources", async (c) => {
    const id = param(c, "id", idSchema);
    const review = id.success ? await reviewConnectorResources(db, id.data) : undefined;
    if (!review) return notFound(c);
    return c.json({
      enabled: review.enabled,
      listed: review.listed,
      skipped: review.skipped,
      templates: review.templates.map((t) => ({
        id: t.id,
        uri_template: t.uriTemplate,
        state: t.state,
        definition: t.definition,
        // What View diff compares (KOBE-1042 SourceDiff): the pinned and the proposed text.
        definition_text:
          t.definition === null ? null : resourceTemplateDefinitionText(t.definition),
        hash: t.hash,
        proposed:
          t.proposed === null
            ? null
            : {
                definition: t.proposed.definition,
                definition_text: resourceTemplateDefinitionText(t.proposed.definition),
                hash: t.proposed.hash,
              },
        approved_at: t.approvedAt,
        listed_at: t.listedAt,
      })),
    });
  });

  app.put("/:id/resources", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return notFound(c);
    const input = await parseBody(c, resourcesSwitchSchema);
    if (!input) return invalidRequest(c, "Send enabled (true or false).");
    const enabled = await setResourcesEnabled(db, id.data, input.enabled);
    if (enabled === undefined) return notFound(c);
    return c.json({ enabled });
  });

  app.post("/:id/resource-templates/review", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return notFound(c);
    const input = await parseBody(c, templateReviewSchema);
    if (!input) {
      return invalidRequest(
        c,
        "Send template_id, hash (of the definition you reviewed) and decision (approve or disable).",
      );
    }
    const result = await reviewResourceTemplate(
      db,
      id.data,
      { templateId: input.template_id, hash: input.hash, decision: input.decision },
      c.get("user").id,
    );
    if (result.ok) return c.json({ template_id: input.template_id, state: result.state });
    if (result.error === "not_found") {
      return c.json({ code: "not_found", message: "That connector has no such template." }, 404);
    }
    return c.json({ code: result.error, message: REVIEW_MESSAGES[result.error] }, 409);
  });

  return app;
}
