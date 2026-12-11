import type { ErrorInfo } from "@kaiju/protocol";

/**
 * `run.failed` codes the server writes itself, each with the server's own message: text from a
 * sandbox is untrusted and is never shown to the user (only logged). Unknown codes become
 * `start_failed` (a start) or `model_error` (a model call, KOBE-41).
 */
export const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  account_inactive: "The run could not start: the account is deactivated or no longer in the team.",
  agent_unavailable: "The run could not start: the thread's agent version is not available.",
  // KOBE-323: a Workbench test chat runs only its draft, never the member's usual skills instead.
  skill_draft_unavailable:
    "This test chat's draft isn't available: it was deleted, or it is no longer shared with you.",
  skill_draft_personal_off:
    "This team has turned personal skills off, so only its Builders and Team admins can test drafts here.",
  skill_draft_declined:
    "This team declined a personal skill with exactly these files, so the draft can't be tested here.",
  skill_draft_changed:
    "The draft changed after you sent the message, so the run didn't start. Send it again to test the current draft.",
  // KOBE-451: the skill picked in the composer left the run's effective set before it started.
  skill_not_available:
    "The skill you picked isn't available to this agent any more, so the run didn't start. Remove it and send again.",
  agent_suspended:
    "This agent is suspended, so it can't start new runs. Ask your team admin to reactivate it, or start a conversation with another agent.",
  // KOBE-174: a scheduled run the budget refused at fire time (no retry; the next occurrence tries).
  budget_exhausted: "The scheduled run did not start: the budget is used up.",
  timeout: "Your workspace did not answer in time, so the run could not start.",
  // KOBE-192: the pod was not Ready within the wake timeout (volume, scheduling, image pull).
  // Deliberately generic: the cluster's reason is for site admins (audit log, server log).
  workspace_unavailable:
    "Your workspace could not be started because the cluster could not provide it. Ask your site admin to check the cluster, then try again.",
  // KOBE-733: the team's volume quota has no room for this member's workspace volume. Unlike
  // workspace_unavailable it names the cause: a team or site admin can act on it.
  workspace_quota_exhausted:
    "Your workspace could not be started because your team has used all of its workspace storage. Ask your team admin or site admin to free or raise the team's workspace quota, then try again.",
  // KOBE-739: the workspace volume's only copy was on a node that is gone; the web offers to
  // rebuild it from the last sync (member-confirmed).
  workspace_volume_lost:
    "Your workspace could not be started because the storage that held it is lost (the server it lived on has been gone too long). You can rebuild it from the last sync: changes made after the last sync are not recovered, even if that server comes back later.",
  // KOBE-739: that server is down, but not for the grace period yet (it may come back).
  workspace_volume_unreachable:
    "Your workspace could not be started because the server that holds its storage is not answering. It may come back with your files; if it stays down, Kaiju offers to rebuild the workspace from the last sync. Try again later.",
  // KOBE-739: a confirmed rebuild is still removing the old storage.
  workspace_rebuilding:
    "Your workspace is being rebuilt from the last sync. Send your message again in a few minutes.",
  // KOBE-789: the Workspace (team) is pending deletion or being deleted; nothing new runs there.
  workspace_not_active:
    "This workspace is scheduled for deletion, so nothing new can run in it. You can still read it and download your export.",
  // KOBE-636: the sandbox pod ended (evicted, killed) and the wake's one replacement failed too.
  sandbox_failed:
    "Your sandbox stopped (it may have run out of temporary space or memory) and could not be restarted. Your files in /workspace are kept. Send your message again; if this keeps happening, ask your site admin.",
  // KOBE-827: the sandbox agent could not move /workspace/.kobe at start (fixed text, never the
  // sandbox's own words).
  sandbox_start_failed:
    "Your sandbox could not start: its workspace folder could not be moved to the new name. Nothing was deleted; an admin can see the details.",
  thread_not_found: "The run could not start: the thread is not available to the workspace.",
  // KOBE-994: the run sent nothing for a long time (its events stopped, e.g. at a database
  // failover), so the server's sweep ended it.
  no_progress:
    "The run stopped making progress, so Kaiju ended it. Send your message again; if this keeps happening, ask your site admin.",
  start_lost: "The run could not start: the server that started it stopped. Send it again.",
  start_failed: "The run could not start in your workspace.",
  pi_rejected: "Your workspace refused the message (Pi could not take the prompt).",
  pi_unavailable: "Your workspace could not start Pi.",
  // KOBE-41: the agent's pinned model is not enabled for the team (user decision: fail, never
  // fall back); `agentModelNotEnabled(alias)` names the alias.
  agent_model_not_enabled:
    "This agent's model isn't enabled for your team. Ask your team admin to enable it.",
  // KOBE-41: the model gateway's answers, as kaiju-models reports them (`parseKaijuModelError`).
  model_not_configured:
    "No model is enabled for your team yet. Ask a team admin to enable one in the team's model settings.",
  model_not_enabled:
    "That model is not enabled for your team. Ask a team admin to enable it, or use the team's default model.",
  model_session_revoked:
    "Your workspace's model access was revoked. Reload the page and try again.",
  model_throttled: "The model is rate-limited right now. Wait a moment and try again.",
  model_unavailable: "The model gateway is unavailable right now. Try again in a moment.",
  model_error: "The model returned an error. Try again, or pick another model.",
  // KOBE-42: the gateway refused a model call because a budget is used up.
  model_budget_exhausted:
    "The model budget is used up, so the model call was refused. Ask your team admin about the budget.",
  // KOBE-259: the request's input alone exceeds a budget's limit: final, no retry.
  model_budget_too_small:
    "The request's input is larger than the whole budget, so the model call was refused. Ask your team admin to raise the budget, or start a new conversation with less context.",
  // KOBE-258: the last model step stopped at the model's output limit (`stopReason: "length"`).
  model_output_limit:
    "The model hit its output limit before it finished, so its reply is incomplete. Ask for a shorter answer, or for the work to be written to files in smaller steps.",
  // KOBE-258: the run's conversation entries could not be saved when it ended.
  entries_not_saved:
    "The run finished, but its messages could not be saved to the conversation, so they may be missing after a reload. If they are, send your message again.",
  // KOBE-82: the run has skills, but the workspace's agent is too old to load them.
  skills_unsupported:
    "Your workspace is running an older version that can't load this agent's skills. Ask your admin to upgrade it.",
  // KOBE-317: a run.start queued before the upgrade still lists the image's built-in skills; the
  // workspace is new and nothing needs upgrading: the member resends (the prompt is kept).
  queued_before_upgrade:
    "This message was queued while Kaiju was being upgraded and couldn't start. Send it again.",
  // A compaction run's end (KOBE-213); not a chat turn, so these are seen only in its events.
  compaction_failed: "The conversation could not be compacted.",
  nothing_to_compact: "There was nothing to compact.",
  compaction_interrupted: "The compaction stopped: your workspace was lost before it finished.",
  // A branch summary run's end (KOBE-548, CT11); seen only in its events, like a compaction's.
  summary_failed: "The branch could not be summarized.",
  nothing_to_summarize: "There was nothing to summarize on the branch left.",
  summary_limit: "This thread already has the most branch summaries it can carry.",
  branch_summary_interrupted:
    "The branch summary stopped: your workspace was lost before it finished.",
  runtime_tampered:
    "Another process in your workspace changed Pi's private runtime directory, so the run was stopped. Check what is running in your workspace and try again.",
};

/** The `agent_model_not_enabled` error naming the alias (catalog-validated; capped anyway). */
export function agentModelNotEnabled(alias: string): ErrorInfo {
  return {
    code: "agent_model_not_enabled",
    message: `This agent's model (${alias.slice(0, 128)}) isn't enabled for your team. Ask your team admin to enable it.`,
  };
}

/**
 * The `run.failed` error for a code, with the server's text; a code without a message of its own
 * keeps the code (the client may know it) and gets the fallback's text.
 */
export function failureInfo(code: string, fallback: "start_failed" | "model_error"): ErrorInfo {
  return { code, message: FAILURE_MESSAGES[code] ?? FAILURE_MESSAGES[fallback] ?? "" };
}

/**
 * `agent_model_not_enabled` for a model chosen in the thread (KOBE-44): the same code as an
 * agent's pin (the client and the runbook know it), worded for the person who chose it.
 */
export function threadModelNotEnabled(alias: string): ErrorInfo {
  return {
    code: "agent_model_not_enabled",
    message: `The model chosen for this conversation (${alias.slice(0, 128)}) isn't enabled for your team any more. Pick another model, or ask your team admin to enable it.`,
  };
}
