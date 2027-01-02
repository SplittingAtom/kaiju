import { defineDomain } from "./types.js";

/** Conversations, Runs & Streaming (KOBE-29–34), answer feedback (KOBE-275). */
export const conversations = defineDomain({
  team: [
    "threads",
    "thread_entries",
    "runs",
    "run_events",
    "events",
    "answer_feedback",
    "answer_feedback_history",
    // MCP Apps results of model calls (KOBE-438): they follow their thread.
    "thread_app_results",
    // The team's thread folders (KOBE-534, TF1); threads name theirs in folder_id.
    "thread_folders",
    // Branch labels on tree nodes (KOBE-543, CT9): they follow their thread and entry.
    "thread_branch_labels",
    // Which workspace files each thread read or wrote (KOBE-610, TFM): they follow their thread.
    "thread_file_links",
    // When each member last accessed a thread (KOBE-1226): only ever their own rows.
    "thread_visits",
    // Smart Starters (KOBE-893): generated chips, popular resources, members' opt-outs.
    "smart_starters",
    "smart_starter_resources",
    "smart_starter_opt_outs",
    // Context-aware starters (KOBE-1001): a member's cached chips and their own hide.
    "context_starter_cache",
    "context_starter_member_prefs",
    // The agent's ask_user questions to the run's member (KOBE-1167, AU-1): they follow their run.
    "agent_questions",
  ],
  siteWide: [],
  grants: {},
  teamReferencing: {},
});
