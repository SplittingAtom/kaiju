import {
  agentOwnershipOpenApiPaths,
  agentRosterOpenApiPaths,
  agentRosterOpenApiSchemas,
} from "./agent-roster.js";
import { approvalsOpenApiPaths, approvalsOpenApiSchemas } from "./approvals.js";
import { brandingOpenApiPaths, brandingOpenApiSchemas } from "./branding.js";
import { compactOpenApiPaths, compactOpenApiSchemas } from "./compact.js";
import { branchSummaryOpenApiPaths, branchSummaryOpenApiSchemas } from "./branch-summary.js";
import { contextOpenApiPaths, contextOpenApiSchemas } from "./context.js";
import { egressAccessOpenApiPaths, egressAccessOpenApiSchemas } from "./egress-access.js";
import { evalCasesOpenApiPaths, evalCasesOpenApiSchemas } from "./eval-cases.js";
import { feedbackOpenApiPaths, feedbackOpenApiSchemas } from "./feedback.js";
import { markersOpenApiPaths, markersOpenApiSchemas } from "./markers.js";
import { modelsOpenApiPaths, modelsOpenApiSchemas } from "./models.js";
import {
  notebookVariablesOpenApiPaths,
  notebookVariablesOpenApiSchemas,
} from "./notebook-variables.js";
import { pendingOpenApiPaths, pendingOpenApiSchemas } from "./pending.js";
import { projectCommitsOpenApiPaths, projectCommitsOpenApiSchemas } from "./project-commits.js";
import { runsOpenApiPaths, runsOpenApiSchemas } from "./runs.js";
import { semanticMemoryOpenApiPaths, semanticMemoryOpenApiSchemas } from "./semantic-memory.js";
import { siteSsoSettingsOpenApiPaths, siteSsoSettingsOpenApiSchemas } from "./site-sso-settings.js";
import { threadsOpenApiPaths, threadsOpenApiSchemas } from "./threads.js";
import { threadFoldersOpenApiPaths, threadFoldersOpenApiSchemas } from "./thread-folders.js";
import { threadFileLinksOpenApiPaths, threadFileLinksOpenApiSchemas } from "./thread-file-links.js";
import { connectorTaskOpenApiPaths, connectorTaskOpenApiSchemas } from "./connector-tasks.js";
import { usageOpenApiPaths, usageOpenApiSchemas } from "./usage.js";
import {
  catalogOpenApiPaths,
  catalogOpenApiResponses,
  catalogOpenApiSchemas,
  catalogOpenApiTags,
} from "./catalog/index.js";
import { mergePaths, mergeSchemas } from "./catalog/build.js";
import {
  teamDefaultAgentOpenApiPaths,
  teamDefaultAgentOpenApiSchemas,
} from "./team-default-agent.js";

/**
 * The server's OpenAPI 3.1 document, written to `services/server/openapi.json` by
 * `pnpm --filter @kaiju/server openapi` (generated, not committed; CI keeps it as the `openapi`
 * artifact, KOBE-815) and checked by `document.test.ts`. Areas add their paths and schemas here (one line each). It covers
 * every route of the member and admin API on the user-facing listener (`coverage.test.ts`, KOBE-727):
 * fully described areas here, the rest at summary level from `catalog/`; what is left out on
 * purpose is in `undocumented-allowlist.ts`.
 */
export function openApiDocument(): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Kaiju API",
      version: "0.0.0",
      description:
        "Team-scoped routes act on the session's active team (spec D9); send X-Kaiju-Team on " +
        "changes. Errors are `{code, message}`. Authentication is the Better Auth session cookie.\n\n" +
        "An agent acting for its member through a Kaiju tool can't change anything under " +
        "/v1/projects, /v1/threads, /v1/workspace, /v1/approvals, /v1/me/approvals, " +
        "/v1/team/policy and /v1/site/policy: 403 `member_session_required`.\n\n" +
        "Coverage: every route of the member and admin API is listed. Operations marked " +
        "`x-kaiju-detail: summary` (tagged by area) document their summary and path parameters " +
        "only; their request and response bodies are not described yet. The rest are fully " +
        "described; a response schema marked `x-kaiju-untyped` lists the fields the route sends " +
        "without a schema in code. Not listed on purpose: health probes, Better Auth's own " +
        "`/api/auth/*` handler, SCIM provisioning (`/v1/scim/v2`, see the SCIM specification), " +
        "OAuth redirect and client-metadata endpoints, the web app's telemetry beacon, and the " +
        "sandbox-facing and internal listeners, which are not reachable from outside the cluster.",
    },
    tags: catalogOpenApiTags(),
    paths: mergePaths(
      {
        ...threadsOpenApiPaths(),
        ...threadFoldersOpenApiPaths(),
        ...runsOpenApiPaths(),
        ...pendingOpenApiPaths(),
        ...markersOpenApiPaths(),
        ...compactOpenApiPaths(),
        ...branchSummaryOpenApiPaths(),
        ...contextOpenApiPaths(),
        ...notebookVariablesOpenApiPaths(),
        ...approvalsOpenApiPaths(),
        ...usageOpenApiPaths(),
        ...modelsOpenApiPaths(),
        ...feedbackOpenApiPaths(),
        ...evalCasesOpenApiPaths(),
        ...brandingOpenApiPaths(),
        ...agentRosterOpenApiPaths(),
        ...agentOwnershipOpenApiPaths(),
        ...projectCommitsOpenApiPaths(),
        ...teamDefaultAgentOpenApiPaths(),
        ...egressAccessOpenApiPaths(),
        ...threadFileLinksOpenApiPaths(),
        ...connectorTaskOpenApiPaths(),
        ...semanticMemoryOpenApiPaths(),
        ...siteSsoSettingsOpenApiPaths(),
      },
      catalogOpenApiPaths(),
    ),
    components: {
      schemas: mergeSchemas(
        {
          ...threadsOpenApiSchemas(),
          ...threadFoldersOpenApiSchemas(),
          ...runsOpenApiSchemas(),
          ...pendingOpenApiSchemas(),
          ...markersOpenApiSchemas(),
          ...compactOpenApiSchemas(),
          ...branchSummaryOpenApiSchemas(),
          ...contextOpenApiSchemas(),
          ...notebookVariablesOpenApiSchemas(),
          ...approvalsOpenApiSchemas(),
          ...usageOpenApiSchemas(),
          ...modelsOpenApiSchemas(),
          ...feedbackOpenApiSchemas(),
          ...evalCasesOpenApiSchemas(),
          ...brandingOpenApiSchemas(),
          ...agentRosterOpenApiSchemas(),
          ...projectCommitsOpenApiSchemas(),
          ...teamDefaultAgentOpenApiSchemas(),
          ...egressAccessOpenApiSchemas(),
          ...threadFileLinksOpenApiSchemas(),
          ...connectorTaskOpenApiSchemas(),
          ...semanticMemoryOpenApiSchemas(),
          ...siteSsoSettingsOpenApiSchemas(),
        },
        catalogOpenApiSchemas(),
      ),
      responses: catalogOpenApiResponses(),
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "better-auth.session_token" },
      },
    },
    security: [{ session: [] }],
  };
}
