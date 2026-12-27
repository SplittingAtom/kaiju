import { defineDomain } from "./types.js";

/** Workspace Features (KOBE-53–57). */
export const workspace = defineDomain({
  team: [
    "artifacts",
    "artifact_versions",
    "files",
    "team_storage_quotas",
    "memory_docs",
    "memory_doc_versions",
    "team_memory_settings",
    "projects",
    "project_members",
    "project_files",
    // Workspaces commits (KOBE-577, CM1).
    "project_commits",
    "project_tree_entries",
    "project_checkouts",
    // The Workspace Rail's open sections per member (KOBE-1129, WR-3).
    "workspace_rail_layouts",
  ],
  siteWide: [],
  grants: {},
  teamReferencing: {},
});
