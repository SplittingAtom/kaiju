import { z } from "zod";
import { TEAM_ROLES, type TeamRole } from "@kaiju/db";
import { isReservedTeamSlug } from "../workspace-deletion/tombstone.js";

/** Mirrors the `teams_slug_format` check: names the namespace `<prefix><slug>` (≤ 63 chars). */
export const teamSlugSchema = z
  .string()
  .regex(
    /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/,
    "slug must be 1-32 lowercase letters, digits or hyphens, starting and ending alphanumeric",
  );

/**
 * A new Workspace's slug: never `deleted-…`, which only a deleted Workspace's tombstone takes
 * (KOBE-796, spec delete-workspace §5.14), so a new one can never block a tombstone's slug.
 */
export const newTeamSlugSchema = teamSlugSchema.refine((slug) => !isReservedTeamSlug(slug), {
  message: "slugs starting with deleted- are kept for deleted workspaces",
});

export const teamNameSchema = z.string().trim().min(1, "name is required").max(100);

export const teamRoleSchema = z.enum(TEAM_ROLES as [TeamRole, ...TeamRole[]]);

export const idSchema = z.uuid();

export const createTeamSchema = z
  .object({ slug: newTeamSlugSchema, name: teamNameSchema, adminUserId: idSchema })
  .strict();

export const renameTeamSchema = z.object({ name: teamNameSchema }).strict();

/**
 * `expectedRole` (KOBE-619): refuse with 409 `changed_since_approval` unless the member's role is
 * still this one, checked under the change's row lock (the Kaiju MCP tool sends the approved
 * before-state; the console may too).
 */
export const memberRoleSchema = z
  .object({ role: teamRoleSchema, expectedRole: teamRoleSchema.optional() })
  .strict();

/** A Site admin's Add (KOBE-638): existing users, one team role for all of them. */
export const addMembersSchema = z
  .object({ userIds: z.array(idSchema).min(1).max(50), role: teamRoleSchema })
  .strict();

export const activeTeamSchema = z.object({ teamId: idSchema }).strict();

export const siteRoleChangeSchema = z.object({ role: z.enum(["admin", "user"]) }).strict();

export const transferOwnershipSchema = z.object({ userId: idSchema }).strict();
