import { z } from "zod";
import { agentSlugSchema } from "@kaiju/agent-file";
import { agentStatus } from "@kaiju/db";
import {
  AGENT_FORK_NAME_MAX,
  AGENT_ORBIT_OVERRIDE_REASON_MAX,
  agentMemorySettingSchema,
} from "@kaiju/protocol";

export const agentIdSchema = z.uuid();

const creatableScope = z.enum(["team", "personal"]);

/** Meta next to the definition when a member creates (or imports) an agent. */
export const createMetaSchema = z
  .object({ scope: creatableScope, slug: agentSlugSchema.optional() })
  .strict();

/** Meta when a site admin creates (or imports) a gallery agent. */
export const galleryCreateMetaSchema = z.object({ slug: agentSlugSchema.optional() }).strict();

/**
 * Replacing a draft: slugs are immutable; `memory` sets the draft's memory setting (KOBE-1030,
 * Agent builder 5.1; null: as the current version), absent keeps it.
 */
export const updateMetaSchema = z
  .object({ memory: agentMemorySettingSchema.nullable().optional() })
  .strict();

/**
 * `POST /v1/agents/:id/fork` (KOBE-568, AR16): a fork is always a personal agent of the caller's;
 * a `scope` (older clients send one) is accepted and ignored with a warning. `name` renames the
 * copy (KOBE-571).
 */
export const forkSchema = z
  .object({
    scope: z.string().max(32).optional(),
    slug: agentSlugSchema.optional(),
    // The copy's display name (KOBE-571, the fork dialog); the source's name otherwise.
    name: z.string().trim().min(1).max(AGENT_FORK_NAME_MAX).optional(),
  })
  .strict();

export const agentStatusSchema = z.object({ status: z.enum(agentStatus.enumValues) }).strict();

export const listQuerySchema = z
  .object({
    scope: z.enum(["team", "personal", "gallery"]).optional(),
    /** Archived agents (KOBE-46) are left out unless asked for (inventory, KOBE-48). */
    include_archived: z.enum(["true", "false"]).optional(),
  })
  .strict();

/** A version number in a path or body (1 … 2^31-1, Postgres integer). */
export const versionNumberSchema = z.number().int().min(1).max(2_147_483_647);

/** `/:id/versions/:version` path parameter. */
export const versionParamSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .transform(Number)
  .pipe(versionNumberSchema);

/** `POST /:id/rollback`: republish this older version as the newest (D19). */
/**
 * What Publish and rollback may carry (KOBE-1033, Agent builder 5.9): a Site admin's override with
 * a reason, a request to run Orbit again after a result below the bar, and (gallery agents) the
 * Workspace to run Orbit in.
 */
const orbitChoices = {
  override: z
    .object({ reason: z.string().trim().min(1).max(AGENT_ORBIT_OVERRIDE_REASON_MAX) })
    .strict()
    .optional(),
  rerun: z.boolean().optional(),
  orbitTeamId: z.uuid().optional(),
  /**
   * The member saw the Orbit estimate and confirms the run (KOBE-1038, AB-20). Without it, a
   * request that would start Orbit is refused 409 `orbit_confirm_required` with the estimate.
   */
  confirmOrbit: z.literal(true).optional(),
};
export const publishBodySchema = z.object(orbitChoices).strict();
/** Run Orbit on vN (confirmed), or (a Site admin) override vN with a reason (KOBE-1033). */
export const versionCheckBodySchema = z
  .object({ override: orbitChoices.override, confirmOrbit: orbitChoices.confirmOrbit })
  .strict();
export const rollbackSchema = z.object({ version: versionNumberSchema, ...orbitChoices }).strict();

/** `POST /v1/agents/{id}/memory` (KOBE-646): the setting the new version gets (contract KOBE-377). */
export const agentMemoryBodySchema = z.object({ memory: agentMemorySettingSchema }).strict();

export const VERSION_PAGE_DEFAULT = 50;
export const VERSION_PAGE_MAX = 200;

/** `GET /:id/versions`: newest first; `before` continues from the previous page's last version. */
export const versionsQuerySchema = z
  .object({
    before: versionParamSchema.optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(VERSION_PAGE_MAX))
      .optional(),
  })
  .strict();
