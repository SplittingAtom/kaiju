import { Hono } from "hono";
import type { Context } from "hono";
import { requestNamesTeam, requireTeam, type TeamVariables } from "../authz/middleware.js";
import { teamMemoryAllows, teamRoleAllows } from "../authz/permissions.js";
import { WORKSPACE_PENDING_DELETION, workspaceNotActiveBody } from "../authz/workspace-state.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, readJson } from "../http/request.js";
import { delegationOf } from "../kaiju-mcp/delegation.js";
import { curatesSite } from "../memory/preview/guard.js";
import {
  PreviewError,
  previewRunMemory,
  type PreviewDeps,
  type PreviewViewer,
} from "../memory/preview/preview.js";
import { previewSiteLayers } from "../memory/preview/site-layers.js";
import type { PreviewResult } from "../memory/preview/types.js";
import {
  PREVIEW_ERROR_STATUS,
  memoryPreviewRequestSchema,
  previewInputOf,
  viewpointOf,
  type MemoryPreviewRequest,
} from "../memory/preview/wire.js";
import { isWorkspaceSteward } from "../memory/stewards.js";
import { grantsOf } from "../skills/registry/grants.js";
import { issueText } from "./memory-items.js";

type Ctx = Context<{ Variables: TeamVariables }>;

/**
 * The Memory Workbench preview (KOBE-957, spec docs/specs/memory-workbench.md §4 MW-13..MW-16,
 * §5.2): what an agent would get from Memory for a prompt, and why each memory is or is not in it.
 * One route per place, each `POST .../preview` with `memoryPreviewRequestSchema`, answering the
 * engine's `PreviewResult`:
 *
 * - `/v1/memory/workbench` (My memory): any member, their own full view, in the active Workspace
 *   (the Workspace picker switches it). Never through an admin tool (MW-14: shared layers only).
 * - `/v1/team/memory/workbench` (Workspace console): Team admins and Workspace memory stewards;
 *   all members or one member, shared layers only (MW-7). Admin tool `team_memory_preview`.
 * - `/v1/site/memory/workbench` (Site console): Site admins and Site memory stewards; a Workspace
 *   they are a member of (MW-16; the active one by default, or `workspace_id`), or
 *   `site_layers_only` (MW-15). Admin tool `site_memory_preview`, in the run's Workspace only.
 *
 * Each is read-only (it records nothing) and counted against the member's preview limit inside the
 * engine, which also re-checks membership and the curator rule for shared views (`guard.ts`).
 */

function previewDeps(deps: ServerDeps): PreviewDeps {
  return { db: deps.database.db, blobs: deps.blobs, embeddings: deps.memoryEmbeddings };
}

async function viewerOf(deps: ServerDeps, c: Ctx): Promise<PreviewViewer> {
  const userId = c.get("user").id;
  return { userId, siteRole: c.get("siteRole"), grants: await grantsOf(deps.database.db, userId) };
}

async function readBody(c: Ctx): Promise<MemoryPreviewRequest | Response> {
  const raw: unknown = await readJson(c, undefined);
  const body = memoryPreviewRequestSchema.safeParse(raw);
  return body.success ? body.data : invalidRequest(c, issueText(body.error));
}

/** Runs the engine and maps its refusals (429 with `Retry-After`). */
async function answer(c: Ctx, run: () => Promise<PreviewResult>): Promise<Response> {
  try {
    return c.json(await run());
  } catch (err) {
    if (!(err instanceof PreviewError)) throw err;
    if (err.code === "workspace_pending_deletion")
      return c.json(
        workspaceNotActiveBody(err.workspaceState ?? null),
        WORKSPACE_PENDING_DELETION.status,
      );
    if (err.retryAfterSeconds !== undefined) c.header("Retry-After", String(err.retryAfterSeconds));
    return c.json({ code: err.code, message: err.message }, PREVIEW_ERROR_STATUS[err.code]);
  }
}

const forbidden = (c: Ctx, message: string) => c.json({ code: "forbidden", message }, 403);

/** Fields only the Site console takes. */
function siteOnlyFields(c: Ctx, body: MemoryPreviewRequest): Response | undefined {
  if (body.workspace_id !== undefined || body.site_layers_only !== undefined)
    return invalidRequest(c, "workspace_id and site_layers_only are for the Site console.");
  return undefined;
}

/** `/v1/memory/workbench` (My memory). */
export function memoryWorkbenchRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.post("/preview", requireTeam(deps), async (c) => {
    if (delegationOf(c) !== undefined)
      return forbidden(c, "An agent previews shared layers only, from the admin tools.");
    if (!teamRoleAllows(c.get("team").role, "team.chat"))
      return forbidden(c, "Your workspace role doesn't allow that.");
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const refused = siteOnlyFields(c, body);
    if (refused) return refused;
    if (body.viewpoint !== undefined && body.viewpoint.kind !== "self")
      return invalidRequest(c, "My memory shows your own view; shared views are in the consoles.");
    const viewer = await viewerOf(deps, c);
    const input = previewInputOf(body, c.get("team").id, { kind: "self" });
    return answer(c, () => previewRunMemory(previewDeps(deps), viewer, input));
  });
  return app;
}

/** `/v1/team/memory/workbench` (Workspace console). */
export function teamMemoryWorkbenchRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.post("/preview", requireTeam(deps), async (c) => {
    const team = c.get("team");
    const userId = c.get("user").id;
    const memorySteward = await isWorkspaceSteward(deps.database.db, team.id, userId);
    if (!teamMemoryAllows({ role: team.role, memorySteward }, "team.memory.curate"))
      return forbidden(c, "Only Team admins and memory stewards use the Workspace Workbench.");
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const refused = siteOnlyFields(c, body);
    if (refused) return refused;
    if (body.viewpoint?.kind === "self")
      return invalidRequest(c, "Your own view is in My memory; choose all members or a member.");
    const viewer = await viewerOf(deps, c);
    const input = previewInputOf(body, team.id, viewpointOf(body.viewpoint, ALL_MEMBERS));
    return answer(c, () => previewRunMemory(previewDeps(deps), viewer, input));
  });
  return app;
}

const ALL_MEMBERS = { kind: "all_members" } as const;

/**
 * The Workspace a Site console preview runs in: `workspace_id` (an admin tool: only the run's own),
 * else the request's active Workspace; undefined when there is none.
 */
async function siteWorkspace(
  deps: ServerDeps,
  c: Ctx,
  body: MemoryPreviewRequest,
): Promise<string | Response | undefined> {
  const delegation = delegationOf(c);
  if (body.workspace_id !== undefined) {
    if (delegation !== undefined && delegation.teamId !== body.workspace_id)
      return forbidden(c, "An admin tool previews the conversation's workspace only.");
    return body.workspace_id;
  }
  if (!(await requestNamesTeam(deps, c))) return undefined;
  let teamId: string | undefined;
  const refused = await requireTeam(deps)(c, async () => {
    teamId = c.get("team").id;
  });
  return teamId ?? refused ?? undefined;
}

/** `/v1/site/memory/workbench` (Site console). */
export function siteMemoryWorkbenchRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.post("/preview", async (c) => {
    const viewer = await viewerOf(deps, c);
    if (!curatesSite(viewer))
      return forbidden(c, "Only Site admins and Site memory stewards use the Site Workbench.");
    const body = await readBody(c);
    if (body instanceof Response) return body;
    if (body.viewpoint?.kind === "self")
      return invalidRequest(c, "Your own view is in My memory; choose all members or a member.");
    if (body.site_layers_only === true) {
      const extra = (
        ["workspace_id", "viewpoint", "agent", "project_id", "source_run_id"] as const
      ).filter((k) => body[k] !== undefined);
      if (extra.length > 0)
        return invalidRequest(
          c,
          `Site layers only takes a prompt and a budget, not ${extra.join(", ")}.`,
        );
      const input = {
        prompt: body.prompt,
        ...(body.budget_kib !== undefined ? { budgetKib: body.budget_kib } : {}),
      };
      return answer(c, () => previewSiteLayers(previewDeps(deps), viewer, input));
    }
    const teamId = await siteWorkspace(deps, c, body);
    if (teamId instanceof Response) return teamId;
    if (teamId === undefined)
      return invalidRequest(c, "Choose a workspace you are a member of, or Site layers only.");
    const input = previewInputOf(body, teamId, viewpointOf(body.viewpoint, ALL_MEMBERS));
    return answer(c, () => previewRunMemory(previewDeps(deps), viewer, input));
  });
  return app;
}
