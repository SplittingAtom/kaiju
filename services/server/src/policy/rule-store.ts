import { z } from "zod";
import {
  and,
  asc,
  eq,
  siteSettings,
  siteToolRules,
  sql,
  toolRules,
  withTeam,
  type AuditActor,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import {
  argPatternSchema,
  globSchema,
  rememberScopeSchema,
  type ArgPattern,
  type RememberScope,
  type RuleCovers,
} from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import type { PolicyRuleSource, PolicySettingsSource } from "./engine.js";
import { allowRuleScoped, isLiteralGlob } from "./patterns.js";
import { readTeamRememberLimits } from "./remember-limits-store.js";
import type { PolicyRule, RuleEffect, RuleScope } from "./rules.js";
import { ruleCovers } from "./rule-covers.js";
import { liveUserRule } from "./live-rule.js";
import {
  DEFAULT_POLICY_SETTINGS,
  PROMPT_SANDBOX_WRITES_KEY,
  type PolicySettings,
} from "./settings.js";

/** A stored rule as the admin API shows it (snake_case, like the protocol's `ToolRule`). */
export interface StoredRule {
  readonly id: string;
  readonly scope: "site" | "team" | "user";
  readonly scope_ref: string | null;
  readonly effect: RuleEffect;
  readonly tool_glob: string;
  readonly arg_pattern: ArgPattern | null;
  readonly note: string | null;
  readonly created_by: string;
  readonly created_at: string;
  readonly expires_at: string | null;
  /** User rules (KOBE-289): the remember scope and the thread or run a bound rule holds in. */
  readonly remember_scope?: RememberScope;
  readonly thread_id?: string;
  readonly run_id?: string;
  readonly last_used_at?: string | null;
  /** A team's allow rule for `save_shared_files` (KOBE-1212): what it covers, by its name now. */
  readonly covers?: RuleCovers;
}

export interface RuleFields {
  readonly tool_glob: string;
  readonly arg_pattern: ArgPattern | null;
  readonly note: string | null;
  readonly expires_at: string | null;
}

type SiteRow = typeof siteToolRules.$inferSelect;
type TeamRow = typeof toolRules.$inferSelect;

/**
 * Turns a stored row into an engine rule. Rows are validated on write, but a row that fails the
 * grammar on read (manual SQL, a future grammar change) fails closed: a bad allow rule is
 * dropped (as is an allow rule that isn't scoped to one tool or connector); a bad deny/ask rule keeps restricting — an unreadable arg pattern is ignored (the rule
 * covers every call of its tool) and an unreadable tool glob covers every tool.
 */
export function toPolicyRule(
  row: Pick<SiteRow, "id" | "effect" | "toolGlob" | "argPattern" | "expiresAt"> &
    Partial<
      Pick<
        TeamRow,
        "rememberScope" | "threadId" | "runId" | "createdAt" | "exactKeys" | "exactInput"
      >
    >,
  scope: RuleScope,
): PolicyRule | undefined {
  const glob = globSchema.safeParse(row.toolGlob);
  const args = row.argPattern === null ? undefined : argPatternSchema.safeParse(row.argPattern);
  const valid = glob.success && (args === undefined || args.success);
  if (row.effect === "allow") {
    const rule = { tool_glob: row.toolGlob, arg_pattern: row.argPattern };
    if (!valid || !allowRuleScoped(rule, scope)) return undefined;
  }
  if (row.effect === "allow" && scope === "user" && !isLiteralGlob(row.toolGlob)) return undefined;
  // A user rule's scope (KOBE-289) must be readable: an unknown one is dropped (it only allows).
  const remember = scope === "user" ? rememberScopeSchema.safeParse(row.rememberScope) : undefined;
  if (remember && !remember.success) return undefined;
  return {
    id: row.id,
    scope,
    effect: row.effect,
    tool_glob: glob.success ? glob.data : "*",
    ...(args?.success ? { arg_pattern: args.data } : {}),
    ...(row.expiresAt ? { expires_at: row.expiresAt.toISOString() } : {}),
    ...(remember?.success ? { remember_scope: remember.data } : {}),
    ...(row.threadId ? { thread_id: row.threadId } : {}),
    ...(row.runId ? { run_id: row.runId } : {}),
    ...(row.createdAt ? { created_at: row.createdAt.toISOString() } : {}),
    ...(row.exactKeys ? { exact_keys: true } : {}),
    ...(row.exactKeys && typeof row.exactInput === "string" ? { exact_input: row.exactInput } : {}),
  };
}

function compact<T>(values: readonly (T | undefined)[]): T[] {
  return values.filter((v): v is T => v !== undefined);
}

const notExpired = (
  column: typeof siteToolRules.expiresAt | typeof toolRules.expiresAt,
  now: Date,
) => sql`(${column} IS NULL OR ${column} > ${now.toISOString()}::timestamptz)`;

/**
 * Reads the rules for one decision: the site floor (site-wide) and, under the team's RLS,
 * the team's rules plus the acting user's own, and the team's remember limits. A user rule bound
 * to a thread or run is read only while that thread or run is live (`liveUserRule`); the engine
 * then checks it names the call's own thread or run.
 *
 * Call it (i.e. `PolicyEngine.decide`) outside any `withTeam` transaction: nested withTeam is
 * refused, which the engine turns into a fail-closed deny.
 */
export function createDbRuleSource(db: KaijuDb): PolicyRuleSource {
  return {
    async load(teamId, userId, now) {
      const [site, scoped] = await Promise.all([
        db.select().from(siteToolRules).where(notExpired(siteToolRules.expiresAt, now)),
        withTeam(db, teamId, async (tx) => {
          const rows = await tx
            .select()
            .from(toolRules)
            .where(
              and(
                sql`(${toolRules.scope} = 'team' OR (${toolRules.scope} = 'user' AND ${toolRules.userId} = ${userId}::uuid AND ${liveUserRule(now)}))`,
                notExpired(toolRules.expiresAt, now),
              ),
            );
          return { rows, limits: await readTeamRememberLimits(tx, teamId) };
        }),
      ]);
      const rows = scoped.rows;
      return {
        site: compact(site.map((r) => toPolicyRule(r, "site"))),
        team: compact(rows.filter((r) => r.scope === "team").map((r) => toPolicyRule(r, "team"))),
        user: compact(rows.filter((r) => r.scope === "user").map((r) => toPolicyRule(r, "user"))),
        remember_limits: scoped.limits.effective,
      };
    },
  };
}

const booleanSetting = z.enum(["true", "false"]).transform((v) => v === "true");

/** The site's policy switches; an unreadable stored value takes the stricter setting. */
export async function readPromptSandboxWrites(db: KaijuDb): Promise<PolicySettings> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, PROMPT_SANDBOX_WRITES_KEY));
  if (!row) return DEFAULT_POLICY_SETTINGS;
  const parsed = booleanSetting.safeParse(row.value);
  return { promptSandboxWrites: parsed.success ? parsed.data : true };
}

/** Policy switches from `site_settings`, cached for `ttlMs` (default 5 s) across decisions. */
export function createDbSettingsSource(db: KaijuDb, ttlMs = 5_000): PolicySettingsSource {
  let cached: { at: number; value: Promise<PolicySettings> } | undefined;
  return {
    get() {
      const now = Date.now();
      if (!cached || now - cached.at >= ttlMs) {
        const value = readPromptSandboxWrites(db);
        cached = { at: now, value };
        // A failed read is not cached: the next decision retries.
        value.catch(() => {
          if (cached?.value === value) cached = undefined;
        });
      }
      return cached.value;
    },
  };
}

export async function writePromptSandboxWrites(db: KaijuDb, value: boolean): Promise<void> {
  const text = String(value);
  await db.transaction(async (tx) => {
    await tx
      .insert(siteSettings)
      .values({ key: PROMPT_SANDBOX_WRITES_KEY, value: text })
      .onConflictDoUpdate({
        target: siteSettings.key,
        set: { value: text, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      action: "policy.settings.updated",
      target: { setting: "prompt_sandbox_writes", value },
    });
  });
}

/**
 * Audits a rule change (KOBE-15) by its policy metadata: never the note or the arg patterns. The
 * actor defaults to the request's signed-in user.
 */
export function auditRule(
  tx: KaijuTx,
  action: "policy.rule.created" | "policy.rule.updated" | "policy.rule.deleted",
  rule: StoredRule,
  teamId: string | null,
  actor?: AuditActor,
) {
  return recordAudit(tx, {
    action,
    teamId,
    ...(actor ? { actor } : {}),
    target: {
      ruleId: rule.id,
      scope: rule.scope,
      effect: rule.effect,
      toolGlob: rule.tool_glob,
      argPatternEntries: entryCount(rule.arg_pattern),
      expiresAt: rule.expires_at,
      ...(rule.remember_scope === undefined ? {} : { rememberScope: rule.remember_scope }),
      ...(rule.thread_id === undefined ? {} : { threadId: rule.thread_id }),
      ...(rule.run_id === undefined ? {} : { runId: rule.run_id }),
    },
  });
}

// --- Admin CRUD -------------------------------------------------------------------------------

function storedSite(row: SiteRow): StoredRule {
  return {
    id: row.id,
    scope: "site",
    scope_ref: null,
    effect: row.effect,
    tool_glob: row.toolGlob,
    arg_pattern: row.argPattern ?? null,
    note: row.note,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt?.toISOString() ?? null,
  };
}

function storedTeam(row: TeamRow): StoredRule {
  const remember = rememberScopeSchema.safeParse(row.rememberScope);
  return {
    id: row.id,
    scope: row.scope,
    scope_ref: row.scope === "team" ? row.teamId : row.userId,
    effect: row.effect,
    tool_glob: row.toolGlob,
    arg_pattern: row.argPattern ?? null,
    note: row.note,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt?.toISOString() ?? null,
    ...(row.scope === "user"
      ? {
          ...(remember.success ? { remember_scope: remember.data } : {}),
          ...(row.threadId ? { thread_id: row.threadId } : {}),
          ...(row.runId ? { run_id: row.runId } : {}),
          last_used_at: row.lastUsedAt?.toISOString() ?? null,
        }
      : {}),
  };
}

function columns(fields: RuleFields) {
  return {
    toolGlob: fields.tool_glob,
    argPattern: fields.arg_pattern,
    note: fields.note,
    expiresAt: fields.expires_at === null ? null : new Date(fields.expires_at),
  };
}

type Result<E> = { ok: true; rule: StoredRule } | { ok: false; error: E };
export type CreateResult = Result<"too_many_rules">;
export type UpdateResult = Result<"too_many_rules" | "not_found">;
/** `place_not_found`: an allow rule for saving names no folder or project here (KOBE-1212). */
export type CreateTeamResult = Result<"too_many_rules" | "place_not_found">;
export type UpdateTeamResult = Result<"too_many_rules" | "not_found" | "place_not_found">;

/** Caps per scope: rules, and `arg_pattern` entries across them (bounds evaluation work). */
export interface ScopeLimits {
  readonly rules: number;
  readonly argEntries: number;
}

function entryCount(argPattern: ArgPattern | null): number {
  return argPattern === null ? 0 : Object.keys(argPattern).length;
}

/** Serializes rule writes per scope so caps hold under concurrency. */
async function lockScope(tx: KaijuTx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

type ScopeRef =
  | { readonly table: "site" }
  | { readonly table: "team"; readonly teamId: string }
  | { readonly table: "user"; readonly teamId: string; readonly userId: string };

function scopeKey(ref: ScopeRef): string {
  if (ref.table === "site") return "kobe.site_tool_rules";
  if (ref.table === "team") return `kobe.tool_rules.team.${ref.teamId}`;
  return `kobe.tool_rules.user.${ref.teamId}.${ref.userId}`;
}

/** Rules and arg-pattern entries in a scope, optionally leaving one rule out (updates). */
async function scopeUsage(
  tx: KaijuTx,
  ref: ScopeRef,
  excludeId?: string,
): Promise<{ rules: number; entries: number }> {
  const exclude = excludeId ?? "00000000-0000-0000-0000-000000000000";
  const entries = sql`coalesce(sum((SELECT count(*) FROM jsonb_object_keys(r.arg_pattern))), 0)::int`;
  const where =
    ref.table === "site"
      ? sql`r.id <> ${exclude}::uuid`
      : ref.table === "team"
        ? sql`r.id <> ${exclude}::uuid AND r.scope = 'team'`
        : sql`r.id <> ${exclude}::uuid AND r.scope = 'user' AND r.user_id = ${ref.userId}::uuid`;
  const from = ref.table === "site" ? sql`site_tool_rules r` : sql`tool_rules r`;
  const result = await tx.execute<{ rules: number; entries: number }>(
    sql`SELECT count(*)::int AS rules, ${entries} AS entries FROM ${from} WHERE ${where}`,
  );
  const row = result.rows[0];
  return { rules: row?.rules ?? 0, entries: row?.entries ?? 0 };
}

/** Takes the scope lock and checks that adding `argPattern` (as a new or replacing rule) fits. */
export async function fitsScope(
  tx: KaijuTx,
  ref: ScopeRef,
  argPattern: ArgPattern | null,
  limits: ScopeLimits,
  replacingId?: string,
): Promise<boolean> {
  await lockScope(tx, scopeKey(ref));
  const usage = await scopeUsage(tx, ref, replacingId);
  return (
    usage.rules + 1 <= limits.rules && usage.entries + entryCount(argPattern) <= limits.argEntries
  );
}

const TOO_MANY = { ok: false, error: "too_many_rules" } as const;

export async function listSiteRules(db: KaijuDb): Promise<StoredRule[]> {
  const rows = await db
    .select()
    .from(siteToolRules)
    .orderBy(asc(siteToolRules.createdAt), asc(siteToolRules.id));
  return rows.map(storedSite);
}

export async function createSiteRule(
  db: KaijuDb,
  body: RuleFields & { effect: "deny" | "ask" },
  createdBy: string,
  limits: ScopeLimits,
): Promise<CreateResult> {
  return db.transaction(async (tx) => {
    if (!(await fitsScope(tx, { table: "site" }, body.arg_pattern, limits))) return TOO_MANY;
    const [row] = await tx
      .insert(siteToolRules)
      .values({ effect: body.effect, createdBy, ...columns(body) })
      .returning();
    if (!row) throw new Error("site floor rule insert returned no row");
    await auditRule(tx, "policy.rule.created", storedSite(row), null);
    return { ok: true, rule: storedSite(row) } as const;
  });
}

export async function updateSiteRule(
  db: KaijuDb,
  id: string,
  body: RuleFields & { effect: "deny" | "ask" },
  limits: ScopeLimits,
): Promise<UpdateResult> {
  return db.transaction(async (tx) => {
    if (!(await fitsScope(tx, { table: "site" }, body.arg_pattern, limits, id))) return TOO_MANY;
    const [row] = await tx
      .update(siteToolRules)
      .set({ effect: body.effect, ...columns(body) })
      .where(eq(siteToolRules.id, id))
      .returning();
    if (!row) return NOT_FOUND;
    await auditRule(tx, "policy.rule.updated", storedSite(row), null);
    return { ok: true, rule: storedSite(row) } as const;
  });
}

const NOT_FOUND = { ok: false, error: "not_found" } as const;

export async function deleteSiteRule(db: KaijuDb, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.delete(siteToolRules).where(eq(siteToolRules.id, id)).returning();
    if (!row) return false;
    await auditRule(tx, "policy.rule.deleted", storedSite(row), null);
    return true;
  });
}

export async function listTeamRules(db: KaijuDb, teamId: string): Promise<StoredRule[]> {
  return withTeam(db, teamId, async (tx) => {
    const rows = await tx
      .select()
      .from(toolRules)
      .where(eq(toolRules.scope, "team"))
      .orderBy(asc(toolRules.createdAt), asc(toolRules.id));
    return withCovers(tx, teamId, rows.map(storedTeam));
  });
}

async function withCovers(
  tx: KaijuTx,
  teamId: string,
  rules: readonly StoredRule[],
): Promise<StoredRule[]> {
  const coversOf = await ruleCovers(tx, teamId, rules);
  return rules.map((rule) => {
    const covers = coversOf(rule);
    return covers === undefined ? rule : { ...rule, covers };
  });
}

/** Whether an allow rule for saving names a folder or project this Workspace doesn't have. */
async function namesNoPlace(
  tx: KaijuTx,
  teamId: string,
  body: RuleFields & { effect: RuleEffect },
): Promise<boolean> {
  return (await ruleCovers(tx, teamId, [body]))(body)?.what === "deleted";
}

const NO_PLACE = { ok: false, error: "place_not_found" } as const;

export async function createTeamRule(
  db: KaijuDb,
  teamId: string,
  body: RuleFields & { effect: RuleEffect },
  createdBy: string,
  limits: ScopeLimits,
): Promise<CreateTeamResult> {
  return withTeam(db, teamId, async (tx) => {
    if (await namesNoPlace(tx, teamId, body)) return NO_PLACE;
    if (!(await fitsScope(tx, { table: "team", teamId }, body.arg_pattern, limits))) {
      return TOO_MANY;
    }
    const [row] = await tx
      .insert(toolRules)
      .values({ teamId, scope: "team", effect: body.effect, createdBy, ...columns(body) })
      .returning();
    if (!row) throw new Error("team rule insert returned no row");
    await auditRule(tx, "policy.rule.created", storedTeam(row), teamId);
    const [rule = storedTeam(row)] = await withCovers(tx, teamId, [storedTeam(row)]);
    return { ok: true, rule } as const;
  });
}

export async function updateTeamRule(
  db: KaijuDb,
  teamId: string,
  id: string,
  body: RuleFields & { effect: RuleEffect },
  limits: ScopeLimits,
): Promise<UpdateTeamResult> {
  return withTeam(db, teamId, async (tx) => {
    const ref = { table: "team", teamId } as const;
    if (await namesNoPlace(tx, teamId, body)) return NO_PLACE;
    if (!(await fitsScope(tx, ref, body.arg_pattern, limits, id))) return TOO_MANY;
    const [row] = await tx
      .update(toolRules)
      .set({ effect: body.effect, ...columns(body) })
      .where(and(eq(toolRules.id, id), eq(toolRules.scope, "team")))
      .returning();
    if (!row) return NOT_FOUND;
    await auditRule(tx, "policy.rule.updated", storedTeam(row), teamId);
    const [rule = storedTeam(row)] = await withCovers(tx, teamId, [storedTeam(row)]);
    return { ok: true, rule } as const;
  });
}

export async function deleteTeamRule(db: KaijuDb, teamId: string, id: string): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const [row] = await tx
      .delete(toolRules)
      .where(and(eq(toolRules.id, id), eq(toolRules.scope, "team")))
      .returning();
    if (!row) return false;
    await auditRule(tx, "policy.rule.deleted", storedTeam(row), teamId);
    return true;
  });
}

export { storedTeam };
