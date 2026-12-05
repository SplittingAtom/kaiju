import { Hono, type Context } from "hono";
import { smartStarterChipSchema, smartStarterChipsSchema } from "@kaiju/protocol";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, notFound, param, parseBody } from "../http/request.js";
import { readChips } from "../smart-starters/chips.js";
import {
  createAdminStarter,
  deleteAdminStarter,
  readPreview,
  setHidden,
  type CurationResult,
} from "../smart-starters/curation.js";
import type { RefreshFailure } from "../smart-starters/refresh.js";
import {
  readOptedOut,
  readWorkspaceSmartStarters,
  setOptedOut,
  setWorkspaceSmartStarters,
} from "../smart-starters/settings.js";

export const workspaceBodySchema = z.strictObject({ enabled: z.boolean() });
export const optOutBodySchema = z.strictObject({ opted_out: z.boolean() });
/** An admin's own starter (SSD5): the chip text and, optionally, other text for the composer. */
export const adminStarterBodySchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(500).optional(),
});
export const hiddenBodySchema = z.strictObject({ hidden: z.boolean() });

/** A refresh that wrote nothing: status and a message for the admin (KOBE-896). */
export const REFRESH_FAILURES: Readonly<
  Record<RefreshFailure, { readonly status: 409 | 429 | 502 | 503; readonly message: string }>
> = {
  inactive: {
    status: 409,
    message: "Smart Starters are off: turn them on first (and the site must allow them).",
  },
  busy: {
    status: 429,
    message: "A refresh started less than 5 minutes ago. Try again in a few minutes.",
  },
  no_carrier: {
    status: 409,
    message: "No active Workspace admin could carry the model call.",
  },
  no_model: { status: 409, message: "The Workspace has no default model to write starters." },
  budget: {
    status: 409,
    message:
      "The Workspace or Site budget is at 80 % or more, so the refresh was skipped. The previous starters stay.",
  },
  unavailable: {
    status: 503,
    message: "Server model calls are not configured on this site, so starters cannot be written.",
  },
  call_failed: {
    status: 502,
    message: "The model call failed. The previous starters stay; try again later.",
  },
  unreadable_reply: {
    status: 502,
    message: "The model's reply could not be read. The previous starters stay; try again later.",
  },
};

const CURATION_REFUSALS = {
  not_found: { status: 404, message: "No such starter in this Workspace." },
  not_generated: {
    status: 409,
    message: "Only generated suggestions are hidden; delete your own starter instead.",
  },
  not_admin: {
    status: 409,
    message: "Generated suggestions are hidden, not deleted.",
  },
  too_many: {
    status: 409,
    message: "A Workspace keeps at most 4 starters of its own: delete one first.",
  },
} as const;

/**
 * Smart Starters settings of the active Workspace (`/v1/team/smart-starters`, KOBE-893, spec
 * docs/specs/smart-starters.md SS2). `GET /`: the Workspace switch with the Site setting (any
 * member). `PUT /`: Workspace admins (`team.models.manage`, as follow-ups: the feature spends the
 * Workspace's model budget); refused while the Site forbids the feature; audited. `GET/PUT
 * /opt-out`: the caller's own opt-out in this Workspace (any member; audited). `GET /chips`: the
 * caller's chips for the new-conversation screen (any member; KOBE-895, at most 4, filtered to
 * what the caller can open; empty while the feature is off).
 *
 * Curation (KOBE-896, Workspace admins, `team.models.manage`, audited): `GET /preview` (every
 * starter with counts, the resources and the last refresh), `POST /refresh` (Refresh now: one
 * on-demand refresh, the admin as the call's carrier, the Workspace pays; one per 5 minutes),
 * `POST /starters` (an admin starter), `PUT /starters/:id/hidden`, `DELETE /starters/:id`.
 */
export function smartStartersRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) =>
    c.json(await readWorkspaceSmartStarters(db, c.get("team").id)),
  );

  app.put("/", requireTeamPermission("team.models.manage"), async (c) => {
    const body = await parseBody(c, workspaceBodySchema);
    if (!body) return invalidRequest(c, "Send enabled (true or false).");
    const out = await setWorkspaceSmartStarters(db, c.get("team").id, body.enabled);
    if (!out.ok) {
      return c.json(
        {
          code: out.code,
          message: "Smart Starters are turned off for this site: ask a site admin to allow them.",
        },
        409,
      );
    }
    return c.json(out.settings);
  });

  app.get("/preview", requireTeamPermission("team.models.manage"), async (c) =>
    c.json(await readPreview(db, c.get("team").id)),
  );

  app.post("/refresh", requireTeamPermission("team.models.manage"), async (c) => {
    const outcome = await deps.smartStarters.refresh(c.get("team").id, {
      trigger: "on_demand",
      requestedBy: c.get("user").id,
    });
    if (outcome.ok) {
      const { ok: _ok, ...counts } = outcome;
      return c.json(counts);
    }
    const refusal = REFRESH_FAILURES[outcome.reason];
    return c.json({ code: `refresh_${outcome.reason}`, message: refusal.message }, refusal.status);
  });

  const curated = (c: Context, out: CurationResult, status: 200 | 201 = 200) => {
    if (out.ok) return c.json(out.starter, status);
    const refusal = CURATION_REFUSALS[out.code];
    return c.json({ code: out.code, message: refusal.message }, refusal.status);
  };
  const curator = (c: Context<{ Variables: TeamVariables }>) => ({
    teamId: c.get("team").id,
    userId: c.get("user").id,
  });

  app.post("/starters", requireTeamPermission("team.models.manage"), async (c) => {
    const body = await parseBody(c, adminStarterBodySchema);
    if (!body)
      return invalidRequest(c, "Send label (1-80 characters) and optionally prompt (1-500).");
    const out = await createAdminStarter(db, curator(c), {
      label: body.label,
      prompt: body.prompt ?? body.label,
    });
    return curated(c, out, 201);
  });

  app.put("/starters/:id/hidden", requireTeamPermission("team.models.manage"), async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return notFound(c, "not_found", CURATION_REFUSALS.not_found.message);
    const body = await parseBody(c, hiddenBodySchema);
    if (!body) return invalidRequest(c, "Send hidden (true or false).");
    return curated(c, await setHidden(db, curator(c), id.data, body.hidden));
  });

  app.delete("/starters/:id", requireTeamPermission("team.models.manage"), async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return notFound(c, "not_found", CURATION_REFUSALS.not_found.message);
    return curated(c, await deleteAdminStarter(db, curator(c), id.data));
  });

  app.get("/chips", requireTeamPermission("team.read"), async (c) => {
    const chips = await readChips(db, { teamId: c.get("team").id, userId: c.get("user").id });
    // One chip that fails the contract is dropped, never the whole answer (KOBE-895 review).
    const valid = chips.filter((chip) => smartStarterChipSchema.safeParse(chip).success);
    return c.json(smartStarterChipsSchema.parse({ chips: valid }));
  });

  app.get("/opt-out", requireTeamPermission("team.read"), async (c) =>
    c.json({ opted_out: await readOptedOut(db, c.get("team").id, c.get("user").id) }),
  );

  app.put("/opt-out", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, optOutBodySchema);
    if (!body) return invalidRequest(c, "Send opted_out (true or false).");
    const optedOut = await setOptedOut(db, c.get("team").id, c.get("user").id, body.opted_out);
    return c.json({ opted_out: optedOut });
  });

  return app;
}
