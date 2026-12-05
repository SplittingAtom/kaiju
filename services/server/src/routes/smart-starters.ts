import { Hono } from "hono";
import { smartStarterChipSchema, smartStarterChipsSchema } from "@kaiju/protocol";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";
import { readChips } from "../smart-starters/chips.js";
import {
  readOptedOut,
  readWorkspaceSmartStarters,
  setOptedOut,
  setWorkspaceSmartStarters,
} from "../smart-starters/settings.js";

export const workspaceBodySchema = z.strictObject({ enabled: z.boolean() });
export const optOutBodySchema = z.strictObject({ opted_out: z.boolean() });

/**
 * Smart Starters settings of the active Workspace (`/v1/team/smart-starters`, KOBE-893, spec
 * docs/specs/smart-starters.md SS2). `GET /`: the Workspace switch with the Site setting (any
 * member). `PUT /`: Workspace admins (`team.models.manage`, as follow-ups: the feature spends the
 * Workspace's model budget); refused while the Site forbids the feature; audited. `GET/PUT
 * /opt-out`: the caller's own opt-out in this Workspace (any member; audited). `GET /chips`: the
 * caller's chips for the new-conversation screen (any member; KOBE-895, at most 4, filtered to
 * what the caller can open; empty while the feature is off).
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
