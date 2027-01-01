import { ALL_PRIVILEGES, defineDomain } from "./types.js";

/** Agents, Skills, Gallery & Orbit (KOBE-45–52), shared eval cases (KOBE-276). */
export const agents = defineDomain({
  team: [
    "team_agents",
    "team_agent_versions",
    "team_skills",
    "team_skill_versions",
    "team_agent_suspensions",
    "team_skill_reviews",
    "team_skill_settings",
    "team_eval_settings",
    "orbit_evals",
    "agent_eval_cases",
    "agent_eval_case_history",
    // The Site Skills Catalog in teams (KOBE-311).
    "team_skill_installs",
    "team_skill_optouts",
    // Where the Workspace backs its own skills up to, and what was pushed (KOBE-1194).
    "team_skill_backups",
    "team_skill_backup_versions",
    "team_skill_blocks",
    "member_skill_enablements",
    // Workbench drafts (KOBE-320).
    "skill_drafts",
    "skill_draft_files",
    "skill_draft_history",
    "skill_draft_file_history",
    // Draft revisions, their content and queued builder edits (KOBE-961).
    "skill_draft_revisions",
    "skill_draft_blobs",
    "skill_draft_queued_edits",
    // What the agent in each conversation was told of a draft's changes (KOBE-963).
    "skill_draft_thread_told",
    // Skill eval runs and their executions (KOBE-325).
    "skill_eval_runs",
    "skill_eval_results",
    // Builders' Promote to Site requests (KOBE-333).
    "skill_promotion_requests",
    // Members' Request for team of a catalog skill (KOBE-338).
    "team_skill_requests",
    // Personal agents assigned to a team's roster (KOBE-565).
    "team_agent_roster",
    // Offers of a personal agent to another member of the team (KOBE-568).
    "agent_transfers",
    // Agent builder scenarios (KOBE-1032): team agents' scenarios, and every scenario run and
    // execution result (team data of the Workspace that paid).
    "team_agent_scenarios",
    "agent_scenario_runs",
    "agent_scenario_results",
    // Agent builder (KOBE-1030): team agents' draft revisions, their prompt texts, held changes,
    // and what the agent in each conversation was told of a draft's changes.
    "team_agent_draft_revisions",
    "team_agent_draft_blobs",
    "team_agent_draft_held_changes",
    "agent_draft_thread_told",
    // Agent builder (KOBE-1033): the Orbit check of each published team agent version.
    "team_agent_version_checks",
  ],
  siteWide: [
    "skill_blocklist",
    "site_agents",
    "site_agent_versions",
    "personal_skills",
    "personal_skill_versions",
    "personal_skill_scans",
    "gallery_agent_scores",
    "skill_hash_checks",
    // The Site Skills Registry and Catalog (KOBE-311).
    "registry_skills",
    "registry_maintainers",
    "registry_versions",
    "registry_review_events",
    "registry_tags",
    "registry_skill_tags",
    "site_grants",
    "site_skill_settings",
    // Rescans on a scanner rule-set change (KOBE-313).
    "skill_rescan_runs",
    // Default sync jobs (KOBE-314).
    "skill_default_syncs",
    // Catalog usage aggregates per closed window (KOBE-339).
    "skill_usage_snapshots",
    // Site drafts of catalog skills (KOBE-495).
    "site_skill_drafts",
    "site_skill_draft_files",
    // Skills Repos and what the last check found in them (KOBE-1188).
    "skill_repos",
    "skill_repo_entries",
    "skill_repo_rejections",
    "skill_repo_pushes",
    // The Catalog's backup to git: its token and whether the repository is public (KOBE-1193).
    "skill_backup",
    // Personal agents assigned to the site roster (KOBE-565).
    "site_agent_roster",
    // Agent builder scenarios (KOBE-1032): personal and gallery agents' scenarios, beside
    // site_agents.
    "site_agent_scenarios",
    // Agent builder (KOBE-1030): personal and gallery agents' draft revisions, prompt texts and
    // held changes, beside site_agents.
    "site_agent_draft_revisions",
    "site_agent_draft_blobs",
    "site_agent_draft_held_changes",
    // Agent builder (KOBE-1033): the Orbit check of each personal and gallery agent version.
    "site_agent_version_checks",
  ],
  // Agent suggestions from memory (KOBE-1036): one row per member, the offer throttle and opt-out
  // only (no memory text, no team data). A user table since KOBE-1097 (review CR-7): only the
  // member's own row, under withUser().
  user: ["agent_suggestion_state"],
  grants: {
    // Personal and gallery agents (KOBE-45): the server confines personal rows to their owner and
    // gallery writes to site admins. Only `agent_transfers` references them with a cascade
    // (KOBE-568): deleting a never-published personal agent drops its transfer offers, nothing else.
    site_agents: ALL_PRIVILEGES,
    // Published versions (KOBE-46) are immutable: append and read only (a trigger backs this up).
    site_agent_versions: ["SELECT", "INSERT"],
    // Personal skills (KOBE-78): the server confines rows to their owner. Versions are immutable.
    personal_skills: ALL_PRIVILEGES,
    personal_skill_versions: ["SELECT", "INSERT"],
    // Scans of personal versions (KOBE-80): written with the version, read at run start.
    // Rescans on a rule-set change (KOBE-313) update them in place.
    personal_skill_scans: ["SELECT", "INSERT", "UPDATE"],
    // Published gallery scores (KOBE-94): append and read only.
    gallery_agent_scores: ["SELECT", "INSERT"],
    // The blocklist (KOBE-81): the server lets only site admins add or remove rows (no UPDATE).
    skill_blocklist: ["SELECT", "INSERT", "DELETE"],
    // What each stored skill hash is under the package contract (KOBE-310): written once, never
    // changed (the recompute is idempotent: ON CONFLICT DO NOTHING).
    skill_hash_checks: ["SELECT", "INSERT"],
    // The Registry (KOBE-311): catalog skills and versions change state but are never deleted
    // (archived, retired); review events are append-only; tags retire rather than go away.
    registry_skills: ["SELECT", "INSERT", "UPDATE"],
    registry_maintainers: ["SELECT", "INSERT", "DELETE"],
    registry_versions: ["SELECT", "INSERT", "UPDATE"],
    registry_review_events: ["SELECT", "INSERT"],
    registry_tags: ["SELECT", "INSERT", "UPDATE"],
    registry_skill_tags: ["SELECT", "INSERT", "DELETE"],
    // Skill reviewer grants (SK22): given and taken by the Owner or a Site admin.
    site_grants: ["SELECT", "INSERT", "DELETE"],
    // One seeded row: read and changed, never added or removed.
    site_skill_settings: ["SELECT", "UPDATE"],
    // One row per rule set, updated as the rescan runs; kept as the record.
    skill_rescan_runs: ["SELECT", "INSERT", "UPDATE"],
    // One row per Default sync job, updated as it runs; kept as the record.
    skill_default_syncs: ["SELECT", "INSERT", "UPDATE"],
    // One row per closed usage window, written once; the job purges windows older than two.
    skill_usage_snapshots: ["SELECT", "INSERT", "DELETE"],
    // Site drafts (KOBE-495): Site admins only (the server decides); deleted once published or
    // discarded, their files with them. No team data behind them.
    site_skill_drafts: ALL_PRIVILEGES,
    site_skill_draft_files: ALL_PRIVILEGES,
    // Skills Repos (KOBE-1188): Site admins only (the server decides). The Site one is seeded by its
    // migration, a topic tag's comes and goes with its address; the checks rewrite the entries.
    skill_repos: ALL_PRIVILEGES,
    skill_repo_entries: ALL_PRIVILEGES,
    skill_repo_rejections: ALL_PRIVILEGES,
    skill_repo_pushes: ALL_PRIVILEGES,
    skill_backup: ALL_PRIVILEGES,
    // The site roster (KOBE-565): references to personal agents with a version rule; entries
    // change state and are removed by site admins and owners (the server decides). No team data.
    site_agent_roster: ALL_PRIVILEGES,
    // Agent builder scenarios (KOBE-1032): the server confines personal agents' rows to their
    // owner and gallery agents' to site admins, as for site_agents; created, edited, reordered and
    // removed; they go with their agent (cascade). No team data.
    site_agent_scenarios: ALL_PRIVILEGES,
    // Agent builder (KOBE-1030): the server confines personal rows to their owner and gallery
    // rows to site admins, as for site_agents. Revisions are appended, squashed (deleted, and the
    // oldest kept one's count and summary updated; a trigger refuses any other change) and moved
    // to the team tables by Make team-owned; prompt texts are written once and swept; held
    // changes are replaced and removed.
    site_agent_draft_revisions: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    site_agent_draft_blobs: ["SELECT", "INSERT", "DELETE"],
    site_agent_draft_held_changes: ALL_PRIVILEGES,
    // Orbit checks of versions (KOBE-1033): appended, never changed (a trigger refuses UPDATE too);
    // deleted only with their version.
    site_agent_version_checks: ["SELECT", "INSERT", "DELETE"],
  },
  teamReferencing: {
    site_skill_settings:
      "registry_team_id names the existing team that runs site-side reviews and evals (SK21); ON DELETE SET NULL leaves the Registry not ready",
  },
});
