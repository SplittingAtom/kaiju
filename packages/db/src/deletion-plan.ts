/**
 * Workspace deletion plan registry (KOBE-792, DW-5; spec docs/specs/delete-workspace.md §5.7, D8).
 *
 * Every team table maps to exactly one entry: deleted by a step in batches (`batch-delete`), by a
 * step with its own logic (`custom`), or removed by another table's deletion (`purged-by`: an
 * FK cascade, or the same statement as its purger). `deletion-plan.test.ts` fails when a team
 * table has no entry; `deletion-plan.db.test.ts` checks the order against the FK graph in
 * pg_constraint and runs the plan on a Workspace seeded with every probe fixture.
 *
 * The job itself (DW-6) runs the steps in `DELETION_STEPS` order inside `withTeam(teamId)` while
 * the Workspace is in state `deleting`; the immutable guards let its DELETEs through then
 * (migration 0267, `kobe_team_deleting`). Steps before and after the table steps (freeze check,
 * Kubernetes, site-level settlement, verification) own no team table and are not listed here.
 *
 * Order differs from the spec's list in one place: files, artifacts and file memory go before the
 * threads, because `files.run_id` and `artifact_versions.run_id` reference runs with NO ACTION and
 * `memory_docs.project_id` references projects with RESTRICT (the FK test enforces it).
 */
import type { SiteWideTable, TeamTable } from "./tenancy.js";

/** The table steps, in the order the deletion job runs them. */
export const DELETION_STEPS = [
  "memberships",
  "files",
  "threads",
  "projects",
  "semantic-memory",
  "agents-skills",
  "schedules-notifications",
  "scratchspace",
  "usage-budgets",
  "settings",
  "object-storage",
] as const;
export type DeletionStep = (typeof DELETION_STEPS)[number];

interface PlanNote {
  /**
   * Set when the table references itself with NO ACTION or RESTRICT: why batches stay safe (or
   * what the step must do). The FK test fails on an unacknowledged or stale self-reference.
   */
  readonly selfReference?: string;
}

/** The step deletes the table's rows in bounded batches. */
export interface BatchDelete extends PlanNote {
  readonly kind: "batch-delete";
  readonly step: DeletionStep;
  /** Position inside the step (unique per step). */
  readonly order: number;
}

/** The step deletes the table with its own logic (an existing purge module, queued keys, ...). */
export interface CustomDelete extends PlanNote {
  readonly kind: "custom";
  readonly step: DeletionStep;
  readonly order: number;
  /** Tables removed in the same statement (keys that point both ways with NO ACTION). */
  readonly deletes?: readonly TeamTable[];
  readonly note: string;
}

/** Removed when `by` is deleted: through a NOT NULL cascade path, or in `by`'s statement. */
export interface PurgedBy extends PlanNote {
  readonly kind: "purged-by";
  readonly by: TeamTable;
  readonly via: "cascade" | "statement";
}

export type TablePlan = BatchDelete | CustomDelete | PurgedBy;

const batch = (step: DeletionStep, order: number, more: PlanNote = {}): BatchDelete => ({
  kind: "batch-delete",
  step,
  order,
  ...more,
});
const cascade = (by: TeamTable, more: PlanNote = {}): PurgedBy => ({
  kind: "purged-by",
  by,
  via: "cascade",
  ...more,
});

/** Typed as a Record over TeamTable: a team table without an entry fails to compile. */
export const DELETION_PLAN: Readonly<Record<TeamTable, TablePlan>> = {
  // 2. Memberships and access; team_members last, so the authz middleware refuses everyone after.
  team_invitations: batch("memberships", 1),
  connector_grants: batch("memberships", 2), // members' sealed keys; no upstream revoke (D13)
  team_egress: batch("memberships", 3), // sealed injected headers
  git_connections: batch("memberships", 4), // sealed host credentials (Workspace git)
  model_gateway_keys: batch("memberships", 5),
  run_tokens: batch("memberships", 6),
  budget_reservations: batch("memberships", 7),
  team_members: batch("memberships", 8),

  // Files, artifacts, uploads, file memory (blob keys queued in retention_blob_deletions).
  files: batch("files", 1),
  artifacts: batch("files", 2),
  artifact_versions: cascade("artifacts"),
  memory_docs: batch("files", 3),
  memory_doc_versions: cascade("memory_docs"),

  // 3. Threads: purgeThreads with { kind: "team" } cascades the thread's rows.
  threads: {
    kind: "custom",
    step: "threads",
    order: 1,
    note: "purgeThreads({ kind: 'team' }) in batches; blob keys queued",
  },
  thread_entries: cascade("threads", {
    selfReference:
      "parent_id stays inside its thread (the key carries thread_id): a thread's entries go in one statement",
  }),
  runs: cascade("threads", {
    selfReference:
      "retry_of_run_id names a run of the same thread: a thread's runs go in one statement",
  }),
  run_events: cascade("runs"),
  answer_feedback: cascade("threads"),
  answer_feedback_history: cascade("threads"),
  thread_app_results: cascade("threads"),
  thread_branch_labels: cascade("threads"),
  thread_file_links: cascade("threads"),
  // When a member last accessed the thread (KOBE-1226); also goes with the membership.
  thread_visits: cascade("threads"),
  approvals: cascade("threads"),
  sandbox_commands: cascade("threads"),
  sandbox_run_leases: cascade("threads"),
  sandbox_eval_connections: cascade("threads"),
  thread_connectors_off: cascade("threads"),
  thread_attached_folders: cascade("threads"),
  // App write grants (KOBE-642) go with the team's connector enablement.
  app_tool_grants: cascade("team_connectors"),
  memory_dismissals: cascade("threads"),
  memory_learning_watermarks: cascade("threads"),
  run_skipped_actions: cascade("runs"),
  mcp_elicitations: cascade("runs"),
  agent_questions: cascade("runs"),
  policy_answered_calls: cascade("runs"),
  run_memory_items: cascade("runs"),
  run_portable_memory_items: cascade("runs"),
  run_site_memory_items: cascade("runs"),
  events: batch("threads", 2),

  // 4. Projects with Repo state from Workspace git; project objects queued (project-key rule).
  git_conversions: batch("projects", 1),
  git_repositories: batch("projects", 2),
  git_repository_commits: cascade("git_repositories"),
  git_commit_branches: cascade("git_repositories"),
  projects: {
    kind: "custom",
    step: "projects",
    order: 3,
    note: "by id, queueing each project's object keys; members, files, commits, tree entries, checkouts and working copies cascade",
  },
  project_members: cascade("projects"),
  project_files: cascade("projects"),
  project_commits: cascade("projects"),
  project_tree_entries: cascade("projects"),
  project_checkouts: cascade("projects"),
  project_attached_folders: cascade("projects"),
  git_working_copies: cascade("projects"),

  // 6. Semantic memory (versions and embeddings go with their items).
  memory_learning_passes: batch("semantic-memory", 1),
  memory_candidates: cascade("memory_learning_passes"),
  memory_proposals: batch("semantic-memory", 2),
  memory_project_suggestions: batch("semantic-memory", 3),
  memory_reminders: batch("semantic-memory", 4),
  memory_stewards: batch("semantic-memory", 5),
  semantic_memory_items: batch("semantic-memory", 6, {
    selfReference:
      "superseded_by: the step deletes leaf-first (only items no remaining item points at)",
  }),
  semantic_memory_item_versions: cascade("semantic_memory_items"),

  // 7. Agents and skills; hold-copy tables after the tables whose triggers copy into them.
  agent_eval_cases: batch("agents-skills", 1),
  agent_eval_case_history: batch("agents-skills", 2),
  orbit_evals: batch("agents-skills", 3),
  skill_eval_runs: batch("agents-skills", 4),
  skill_eval_results: cascade("skill_eval_runs"),
  // Agent builder scenario runs (KOBE-1032): no key to the agent; results go with their run.
  agent_scenario_runs: batch("agents-skills", 4.5),
  agent_scenario_results: cascade("agent_scenario_runs"),
  skill_drafts: batch("agents-skills", 5),
  skill_draft_files: cascade("skill_drafts"),
  skill_draft_revisions: cascade("skill_drafts"),
  skill_draft_blobs: cascade("skill_drafts"),
  skill_draft_queued_edits: cascade("skill_drafts"),
  // Also keyed to its conversation, which the threads step removes first (cascade).
  skill_draft_thread_told: cascade("threads"),
  skill_draft_history: batch("agents-skills", 6),
  skill_draft_file_history: batch("agents-skills", 7),
  skill_promotion_requests: batch("agents-skills", 8),
  team_skill_requests: batch("agents-skills", 9),
  team_skill_installs: batch("agents-skills", 10),
  team_skill_optouts: batch("agents-skills", 11),
  team_skill_blocks: batch("agents-skills", 12),
  member_skill_enablements: batch("agents-skills", 13),
  // Goes with the git connection (memberships step), so nothing is pushed after that.
  team_skill_backups: cascade("git_connections"),
  team_skill_backup_versions: cascade("team_skill_backups"),
  team_skill_reviews: batch("agents-skills", 14),
  team_skill_settings: batch("agents-skills", 15),
  team_agent_roster: batch("agents-skills", 16),
  agent_transfers: batch("agents-skills", 17),
  team_agent_suspensions: batch("agents-skills", 18),
  team_skill_versions: batch("agents-skills", 19),
  team_skills: batch("agents-skills", 20),
  team_agents: {
    kind: "custom",
    step: "agents-skills",
    order: 21,
    deletes: ["team_agent_versions"],
    note: "an agent and its versions in one statement: current_version and agent_id point both ways with NO ACTION",
  },
  team_agent_versions: { kind: "purged-by", by: "team_agents", via: "statement" },
  // A team agent's scenarios (KOBE-1032) go with their agent.
  team_agent_scenarios: cascade("team_agents"),
  // Agent builder draft state (KOBE-1030) goes with its agent.
  team_agent_draft_revisions: cascade("team_agents"),
  team_agent_draft_blobs: cascade("team_agents"),
  team_agent_draft_held_changes: cascade("team_agents"),
  // Keyed to its conversation (no key to the agent), which the threads step removes first.
  agent_draft_thread_told: cascade("threads"),
  // The Orbit check of each version (KOBE-1033) goes with its version.
  team_agent_version_checks: cascade("team_agent_versions"),

  // 8. Schedules and notifications.
  schedules: batch("schedules-notifications", 1),
  notifications: batch("schedules-notifications", 2),
  notification_emails: cascade("notifications"),

  // 9. Scratchspace rows (the sandboxes themselves were destroyed in the freeze check).
  workspace_moves: batch("scratchspace", 1),
  workspace_sync_conflicts: batch("scratchspace", 2),
  workspace_files: batch("scratchspace", 3),
  workspace_file_hold_history: batch("scratchspace", 4),
  workspace_file_versions: batch("scratchspace", 5),
  workspace_blobs: batch("scratchspace", 6),
  workspace_sync: batch("scratchspace", 7),
  sandbox_connections: batch("scratchspace", 8),
  sandboxes: batch("scratchspace", 9),

  // 10. Usage and budgets (tombstone totals computed first, §5.14).
  run_usage: batch("usage-budgets", 1),
  model_spend_daily: batch("usage-budgets", 2),
  team_budgets: batch("usage-budgets", 3),
  team_models: batch("usage-budgets", 4),

  // 11. Settings.
  tool_rules: batch("settings", 1),
  egress_requests: batch("settings", 2),
  egress_request_notifications: cascade("egress_requests"),
  team_connectors: batch("settings", 3),
  team_storage_quotas: batch("settings", 4),
  team_memory_settings: batch("settings", 5),
  team_eval_settings: batch("settings", 6),
  team_retention: batch("settings", 7),
  thread_folders: batch("settings", 8),
  // Smart Starters (KOBE-893): derived chips and counts; opt-outs go with the membership.
  smart_starters: batch("settings", 9),
  smart_starter_resources: batch("settings", 10),
  smart_starter_opt_outs: cascade("team_members"),
  // Context-aware starters (KOBE-1001): generated chip text only; the hide goes with the membership.
  context_starter_cache: batch("settings", 11),
  context_starter_member_prefs: cascade("team_members"),
  // The Workspace Rail's open sections (KOBE-1129): a member's own layout goes with the membership.
  workspace_rail_layouts: cascade("team_members"),
  // What a member has seen of each shared folder (KOBE-1207); also goes with the folder.
  folder_visits: cascade("team_members"),
  // Parked connector tasks (KOBE-987): ids and states only; a deleted thread only clears thread_id.
  connector_tasks: batch("settings", 12),

  // 12. Object storage: drain the release queue the earlier steps filled, then the prefixes.
  retention_blob_deletions: {
    kind: "custom",
    step: "object-storage",
    order: 1,
    note: "drained by the bounded deleter before both prefixes are swept (DW-7)",
  },
};

/**
 * NO ACTION keys between two tables of one purge, satisfied because both rows go in the same
 * statement (checked at its end). The FK test fails on an unlisted or stale one.
 */
export const SAME_STATEMENT_EDGES: readonly {
  readonly child: TeamTable;
  readonly parent: TeamTable;
  readonly reason: string;
}[] = [
  {
    child: "threads",
    parent: "thread_entries",
    reason: "leaf_entry_id names an entry of the same thread, which cascades with it",
  },
  {
    child: "projects",
    parent: "project_commits",
    reason: "head_commit_id names a commit of the same project, which cascades with it",
  },
  {
    child: "project_checkouts",
    parent: "project_commits",
    reason: "the key carries project_id: checkout and base commit cascade with the same project",
  },
  {
    child: "semantic_memory_items",
    parent: "semantic_memory_item_versions",
    reason:
      "current_version is deferred and names a version of the same item, which cascades with it",
  },
  {
    child: "team_agents",
    parent: "team_agent_versions",
    reason: "current_version: the agent step deletes the agent and its versions in one statement",
  },
  {
    child: "team_agent_versions",
    parent: "team_agents",
    reason: "agent_id: the agent step deletes the agent and its versions in one statement",
  },
  {
    child: "skill_draft_queued_edits",
    parent: "skill_draft_blobs",
    reason: "the key carries draft_id: a queued edit and its content cascade with the same draft",
  },
  {
    child: "team_agent_draft_revisions",
    parent: "team_agent_draft_blobs",
    reason: "the key carries agent_id: a revision and its prompt text cascade with the same agent",
  },
  {
    child: "team_agent_draft_held_changes",
    parent: "team_agent_draft_blobs",
    reason:
      "the key carries agent_id: a held change and its prompt text cascade with the same agent",
  },
];

/** What happens to a site-wide row that references the Workspace (§2.2, §5.10, D3). */
export interface SiteReferencePlan {
  readonly disposition: "keep" | "delete" | "clear" | "settle";
  /** The job step that acts on it: the site-level settlement (KOBE-796), or none (kept as is). */
  readonly step: "memberships" | "settlement" | null;
  readonly note: string;
}

export const SITE_REFERENCE_PLAN: Readonly<Partial<Record<SiteWideTable, SiteReferencePlan>>> = {
  audit_log: { disposition: "keep", step: null, note: "append-only; every row kept (D15)" },
  legal_holds: { disposition: "keep", step: null, note: "never deleted; points at the tombstone" },
  break_glass_grants: {
    disposition: "keep",
    step: "settlement",
    note: "open grants revoked in a site admin's name (KOBE-796), rows kept",
  },
  site_memory_proposals: {
    disposition: "settle",
    step: "settlement",
    note: "open ones withdrawn or expired, decided ones kept (Q6); RESTRICT holds via the tombstone",
  },
  session_active_teams: {
    disposition: "clear",
    step: "settlement",
    note: "cleared (a session then starts in another membership, or in none)",
  },
  user_last_teams: {
    disposition: "clear",
    step: "settlement",
    note: "cleared (a new session then starts in another membership, or in none)",
  },
  sso_access_mappings: {
    disposition: "delete",
    step: "settlement",
    note: "site configuration naming a team role; audited",
  },
  budget_alerts: { disposition: "keep", step: null, note: "insert-only history" },
  connector_skill_optout_summary: {
    disposition: "delete",
    step: "settlement",
    note: "the Workspace's line in the Site admin's opt-out summary (KOBE-1027); no audit",
  },
  site_skill_settings: {
    disposition: "keep",
    step: null,
    note: "names the Registry team, which cannot be deleted (D18)",
  },
};

/**
 * How the deletion settles a uuid column naming a Workspace under another name than a team
 * table's own `team_id` (KOBE-1096, review CR-6): such columns carry no key to `teams`, so
 * neither the FK graph nor the site-reference check sees them. `catalog.db.test.ts` fails on any
 * uuid column ending in `team_id` that is neither here nor in {@link NOT_TEAM_REFERENCES}.
 *
 * - `delete`: a team table's column that names the row's own Workspace; the row goes with it.
 * - `clear`: set to NULL (with `alsoClears`) by the site-level settlement, and checked by the
 *   verification, so no live row keeps pointing at the deleted Workspace.
 * - `keep`: left as is. It then names the tombstone (the `teams` row is never deleted, D3), and
 *   the note says why that is right.
 */
export interface TeamColumnPlan {
  readonly settlement: "delete" | "clear" | "keep";
  /** Columns of the same row set to NULL with it (`clear` only). */
  readonly alsoClears?: readonly string[];
  readonly note: string;
}

export const TEAM_ID_COLUMN_PLAN: Readonly<Record<`${string}.${string}`, TeamColumnPlan>> = {
  "team_agent_version_checks.eval_team_id": {
    settlement: "delete",
    note: "a team agent's eval runs in the agent's own Workspace: the check goes with its version",
  },
  "site_agents.builder_team_id": {
    settlement: "clear",
    alsoClears: ["builder_run_id"],
    note: "the team of the run holding a personal or gallery draft (KOBE-1030); that run is gone, so the hold is released",
  },
  "site_agents.bound_team_id": {
    settlement: "keep",
    note: "a fork of team content stays bound to its Workspace (AR8): clearing it would make the fork runnable anywhere; bound to the tombstone it runs nowhere",
  },
  "site_agent_version_checks.eval_team_id": {
    settlement: "keep",
    note: "an immutable record of how a version was let out (KOBE-1033), never read to reach the eval; it names the tombstone, as the audit log does",
  },
  "site_memory_proposals.from_team_id": {
    settlement: "keep",
    note: "the proposing Workspace; open proposals are withdrawn, every row kept (SITE_REFERENCE_PLAN)",
  },
  "site_skill_settings.registry_team_id": {
    settlement: "keep",
    note: "names the Registry team, which cannot be deleted (D18)",
  },
};

/** uuid columns ending in `team_id` that name no Workspace to settle, each with the reason. */
export const NOT_TEAM_REFERENCES: Readonly<Record<`${string}.${string}`, string>> = {
  "skill_default_syncs.after_team_id":
    "a cursor: a position in team id order, never looked up; a tombstone's id is still a valid position",
  "connector_skill_syncs.after_team_id":
    "a cursor: a position in team id order, never looked up; a tombstone's id is still a valid position",
};

/** The `clear` entries of {@link TEAM_ID_COLUMN_PLAN}, as table, column and companions. */
export function teamColumnsToClear(): readonly {
  readonly table: string;
  readonly column: string;
  readonly alsoClears: readonly string[];
}[] {
  return Object.entries(TEAM_ID_COLUMN_PLAN)
    .filter(([, p]) => p.settlement === "clear")
    .map(([key, p]) => {
      const [table = "", column = ""] = key.split(".");
      return { table, column, alsoClears: p.alsoClears ?? [] };
    });
}

/** The table whose deletion removes `table` (itself unless purged-by). */
export function deletionRoot(table: TeamTable): TeamTable {
  const seen = new Set<TeamTable>();
  let current = table;
  for (;;) {
    const plan = DELETION_PLAN[current];
    if (plan.kind !== "purged-by") return current;
    if (seen.has(current)) throw new Error(`deletion plan: purged-by cycle at ${current}`);
    seen.add(current);
    current = plan.by;
  }
}

/** [step index, order] of the statement that removes `table`. */
export function deletionPosition(table: TeamTable): readonly [number, number] {
  const plan = DELETION_PLAN[deletionRoot(table)];
  if (plan.kind === "purged-by") throw new Error(`deletion plan: ${table} has no step`);
  return [DELETION_STEPS.indexOf(plan.step), plan.order];
}

export interface DeletionSequenceEntry {
  readonly table: TeamTable;
  readonly step: DeletionStep;
  readonly plan: BatchDelete | CustomDelete;
}

/** The tables the steps delete themselves, in run order. */
export function deletionSequence(): readonly DeletionSequenceEntry[] {
  const out: DeletionSequenceEntry[] = [];
  for (const [table, plan] of Object.entries(DELETION_PLAN) as [TeamTable, TablePlan][]) {
    if (plan.kind !== "purged-by") out.push({ table, step: plan.step, plan });
  }
  return out.sort(
    (a, b) =>
      DELETION_STEPS.indexOf(a.step) - DELETION_STEPS.indexOf(b.step) ||
      a.plan.order - b.plan.order,
  );
}
