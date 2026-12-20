import type { KaijuDb } from "@kaiju/db";
import { agentAccess } from "../agents/access.js";
import { runWithAuditContext } from "../audit/context.js";
import { agentDetail, versionDetail } from "../agents/http.js";
import type { AgentLocation } from "../agents/store.js";
import { publishAgent } from "../agents/versions.js";

/**
 * Publishes an agent's draft for a test that needs a published version as its setup, the way the
 * gallery seed and adopt publish: through `publishAgent`, not the Publish route. Since KOBE-1033
 * (Chris 2026-12-20) the route refuses a version that widens power or reaches a team or the site
 * on a site with no Orbit evaluator, and test apps have none. Tests of the route itself (the gate,
 * Dangerous mode, rate limits) keep calling it. The version carries an override check, so tests
 * may share it with rosters. The answer mirrors the route's 201 body.
 */
export async function publishVersion(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  publishedBy: string,
): Promise<{ readonly status: number; readonly json: any }> {
  // Audited as the publisher, as the route would (outside a request there is no actor).
  const actor = { kind: "user" as const, id: publishedBy };
  const result = await runWithAuditContext({ actor, ip: null, userAgent: null }, () =>
    publishAgent(db, location, agentId, {
      publishedBy,
      expectedRevision: undefined,
      // As a Site admin's override would leave it: test apps have no Orbit evaluator, and the
      // version may then be assigned, proposed, approved or adopted (Chris 2026-12-20).
      check: {
        status: "overridden",
        overrideBy: publishedBy,
        overrideReason: "Test setup: no Orbit evaluator",
        createdBy: publishedBy,
      },
    }),
  );
  if (!result.ok) return { status: 409, json: { code: result.error } };
  const { agent, version, skillsLeftOut } = result.value;
  const access = agentAccess({ userId: publishedBy, role: "team_admin" }, agent);
  return {
    status: 201,
    json: { agent: agentDetail(agent, access), version: versionDetail(version), skillsLeftOut },
  };
}
