import { and, eq, isNull } from "drizzle-orm";
import type { KaijuDb, KaijuTx } from "../client.js";
import { siteRoles, siteSettings, users } from "../schema/auth.js";
import { WORKSPACE_DELETION_RULES, type WorkspaceDeletionRule } from "../schema/teams.js";

/**
 * Workspace deletion (KOBE-788, spec delete-workspace §5.1, §5.2). The rules live in the
 * `teams_deletion_guard` trigger (migration `*_teams_deletion_guard.sql`); this module holds the
 * approval-rule Site setting and the default grace period.
 */

/** The `site_settings` key of the approval rule; the guard trigger reads it at each request. */
export const WORKSPACE_DELETION_RULE_KEY = "workspace_deletion_rule";
export const DEFAULT_WORKSPACE_DELETION_RULE: WorkspaceDeletionRule = "two_admins";
/**
 * The default grace period (Q1). A test install may shorten it at the database level
 * (`kaiju.workspace_deletion_grace`, see the guard migration), so never compute a date from this:
 * read the row's `delete_after`, which the guard sets at approval.
 */
export const WORKSPACE_DELETION_GRACE_DAYS = 30;

export { WORKSPACE_DELETION_RULES, type WorkspaceDeletionRule };

export function isWorkspaceDeletionRule(value: unknown): value is WorkspaceDeletionRule {
  return (WORKSPACE_DELETION_RULES as readonly unknown[]).includes(value);
}

/** The rule in force (default `two_admins`). */
export async function readWorkspaceDeletionRule(
  db: KaijuDb | KaijuTx,
): Promise<WorkspaceDeletionRule> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, WORKSPACE_DELETION_RULE_KEY));
  return isWorkspaceDeletionRule(row?.value) ? row.value : DEFAULT_WORKSPACE_DELETION_RULE;
}

/** The actor is not the active Site owner: only they change the rule (§5.2). */
export class WorkspaceDeletionRuleError extends Error {
  override readonly name = "WorkspaceDeletionRuleError";
  readonly code = "forbidden";
  constructor() {
    super("Only the Site owner can change who may delete a workspace.");
  }
}

export interface WorkspaceDeletionRuleChange {
  readonly previous: WorkspaceDeletionRule;
  readonly rule: WorkspaceDeletionRule;
  readonly changed: boolean;
}

/**
 * Sets the approval rule in `tx` when `actorId` is the active Site owner (else throws
 * WorkspaceDeletionRuleError). The caller records `governance.workspace_deletion_rule.changed`
 * in the same transaction when `changed`. A pending request keeps the rule it began under.
 */
export async function setWorkspaceDeletionRule(
  tx: KaijuTx,
  input: { readonly actorId: string; readonly rule: WorkspaceDeletionRule },
): Promise<WorkspaceDeletionRuleChange> {
  const [owner] = await tx
    .select({ id: siteRoles.userId })
    .from(siteRoles)
    .innerJoin(users, eq(users.id, siteRoles.userId))
    .where(
      and(
        eq(siteRoles.userId, input.actorId),
        eq(siteRoles.role, "owner"),
        isNull(users.deactivatedAt),
      ),
    );
  if (!owner) throw new WorkspaceDeletionRuleError();
  const [current] = await tx
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, WORKSPACE_DELETION_RULE_KEY))
    .for("update");
  const previous = isWorkspaceDeletionRule(current?.value)
    ? current.value
    : DEFAULT_WORKSPACE_DELETION_RULE;
  if (previous === input.rule && current) {
    return { previous, rule: input.rule, changed: false };
  }
  await tx
    .insert(siteSettings)
    .values({ key: WORKSPACE_DELETION_RULE_KEY, value: input.rule })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value: input.rule, updatedAt: new Date() },
    });
  return { previous, rule: input.rule, changed: previous !== input.rule };
}
