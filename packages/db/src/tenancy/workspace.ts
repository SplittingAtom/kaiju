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
    // Shared folders attached to projects and conversations (KOBE-1208).
    "project_attached_folders",
    "thread_attached_folders",
    // What each member has seen of a shared folder (KOBE-1207): only ever their own rows.
    "folder_visits",
    // The Workspace Rail's open sections per member (KOBE-1129, WR-3).
    "workspace_rail_layouts",
  ],
  siteWide: [],
  grants: {},
  teamReferencing: {},
});
