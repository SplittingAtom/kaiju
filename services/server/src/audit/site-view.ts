import type { AuditSearchWall } from "@kaiju/db";

/**
 * The Site audit view of Workspace events (KOBE-666, Gate C decision 3; SM20): `/v1/site/audit`
 * and its export are inside the Site wall. An event that belongs to a Workspace (`teamId` set)
 * shows the Site only the metadata keys on {@link SITE_VIEW_TARGET_KEYS}, an allow-list. Thread,
 * entry, run, pass, candidate, tool-call and approval ids, the person-via-agent record (thread,
 * run, tool call) and other thread-derived fields ({@link SITE_HIDDEN_TARGET_KEYS}) are dropped,
 * and so is any key nobody classified: a new event field stays hidden from the Site until it is
 * added here (`site-view.test.ts` fails until every declared key is classified). SIEM forwarding
 * sends this view too (KOBE-676). The Workspace's own audit log (`/v1/team/audit`) keeps the full
 * record; the hash chain covers the stored row, not this view. Site-level events (`teamId` null) are shown as stored.
 */

/** Metadata keys of Workspace events the Site audit view shows (no thread-derived ids or counts). */
export const SITE_VIEW_TARGET_KEYS: ReadonlySet<string> = new Set([
  // Workspace git (KOBE-760/761/763): which connection, host, organization and repository, the
  // credential's kind (never the credential), levels, codes and counts; the commit email choice.
  "connectionId",
  "host",
  "organization",
  "repository",
  "gitService",
  "credentialKind",
  "previousCredentialKind",
  "accessLevel",
  "previousAccessLevel",
  "excessPermissions",
  "repositories",
  "stage",
  "failure",
  "setting",
  "value",
  "access",
  // KOBE-762 git tool writes: the host's ids, number and link of what an agent created (the
  // link names the repository and number only; titles and bodies are never recorded).
  "hostRepoId",
  "hostId",
  "number",
  "url",
  // KOBE-656 app link opens: the app template's ui:// URI (the host is listed above).
  "uri",
  // KOBE-993 Skills QuickSetup changes: part of a move, the skill made at the target, whether a
  // kaiju.skill.yaml was generated (skill metadata, nothing from conversations).
  "move",
  "targetSkillId",
  "manifestGenerated",
  // KOBE-988 connector prompts: which Site-approved prompts (connector-defined names) a
  // Workspace offers, which one a member used and how many arguments (never values or text).
  "commands",
  "command",
  "arguments",
  // KOBE-642 app write grants: the app's ui:// URI and the tool's pinned risk hints.
  "templateUri",
  "annotations",
  "on",
  // Convert to repo (KOBE-765): the attempt, its step and flags, the repository record and the
  // host's id and head; never the project's or repository's name, paths or messages.
  "conversionId",
  "carryHistory",
  "useExisting",
  "repositoryId",
  "headSha",
  "step",
  "repositoryCreated",
  "leftOnHost",
  // Commit to a Repo (KOBE-767): the mode, the git commit and Kaiju's copy of it, whether a pull
  // request was opened (or joined) and whether a direct commit fell back to one; never the
  // message, paths or branch name.
  "mode",
  "commitSha",
  "opened",
  "fallback",
  "kobeCommitId",
  // Repo mirror (KOBE-766): the repository record a Repo was linked to before a relink; the
  // previous mirror commit a refresh dropped (an id, like `commitId`).
  "previousRepositoryId",
  "prunedCommitId",
  "sweptCommits",
  // KOBE-1032 agent scenarios: which scenarios and run, the versions compared, counts, the
  // estimate and the cost (never a prompt, title or reply).
  "scenarioIds",
  "scenarioRunId",
  "compareVersion",
  "executions",
  "estimateUsd",
  "estimateMinutes",
  "passed",
  "failed",
  "errors",
  "costUsd",
  // KOBE-733 sandbox.volume_proof: whether the shutdown proof was accepted.
  "accepted",
  // KOBE-733 sandbox.volume_reclaimed: the configured dormancy period.
  "dormantDays",
  // KOBE-739 sandbox.volume_rebuilt: when the workspace last synced; whether an admin confirmed.
  "lastSyncedAt",
  "byAdmin",
  // KOBE-739 sandbox.volume_rebuilt evidence: the node that held the volume, when first seen down.
  "node",
  "firstSeenAt",
  // KOBE-741 retention.table_swept: which table (a fixed name, never content).
  "table",
  "acknowledged",
  "active",
  "actorKind",
  "added",
  "addsRemoved",
  "adminUserId",
  "agentId",
  "agentVersion",
  "aggregated",
  "alias",
  "appResults",
  "approvalFailure",
  "approveAll",
  "area",
  "argPatternEntries",
  "attackSuccessRate",
  "attempts",
  "authorKind",
  "baseSeq",
  "batch",
  "blobs",
  "blobsQueued",
  "boundTeamId",
  "buildersMayInstallCatalog",
  "buildersMayPromote",
  "bundleHash",
  "by",
  "bytes",
  "bytesDown",
  "bytesUp",
  // Context-aware starters (KOBE-1001): a count of expired cached answers; which sample call.
  "cached",
  "call",
  "candidates",
  "candidatesExpired",
  "cap",
  "cause",
  "change",
  "changed",
  "coEdited",
  "commitId",
  "commits",
  "complete",
  "confirmed",
  "conflictId",
  "conflicts",
  "connections",
  "connectorId",
  // KOBE-1019 connector skill installs and opt-outs: the connector's Site-wide name (a label).
  "connectorName",
  "count",
  "created",
  "credential",
  // KOBE-1119: a connector resource read's URI scheme and the read cap in force (no URI).
  "scheme",
  "maxBytes",
  "dailyUsd",
  "dailyVolume",
  "decision",
  // Workspace deletion (KOBE-788): end of the grace period and objects deleted (counts).
  "deleteAfter",
  // KOBE-790 (review L4): the reasons site admins wrote for a request and a cancel.
  "requestReason",
  "cancelReason",
  // Team skill lifecycle (KOBE-996): the Catalog skill concerned, by id and name.
  "catalogSkillId",
  "defaultSkillInstalled",
  "deleted",
  // Context-aware starters (KOBE-1001): a count of cached answers deleted with the switch.
  "deletedCached",
  // Smart Starters (KOBE-893): counts of derived chips and resource rows, never their text.
  "deletedResources",
  "deletedStarters",
  // KOBE-896 team.smart_starter_curated: the starter's id only, never its wording.
  "starterId",
  "deprecated",
  "disabled",
  "dismissals",
  "docs",
  "domain",
  "draftId",
  "draftRevision",
  // KOBE-961 skill.draft.restored: the revision put back and whether by Undo (numbers, a flag).
  "restoredFrom",
  "undo",
  // KOBE-1034 agent.dry_run: the tool names a draft would call by policy outcome (names of
  // built-in and pinned connector tools, never the request or any input).
  "allowed",
  "asked",
  "refused",
  // KOBE-1036 agent.suggestion.*: the kind of name a member's repeated setup shares (skill,
  // connector, tool), how many of their memories it rests on, and their answer to the offer (never
  // the name, tags or memory text).
  "topicKind",
  "itemCount",
  "answer",
  // KOBE-1030 agent.draft.owner_switched: the scope and slug a personal draft had before it
  // became team-owned (agent metadata, nothing from conversations).
  "fromScope",
  "fromSlug",
  "dropped",
  "durationMinutes",
  "durationMs",
  "editAccess", // KOBE-1201: a shared folder open to contributors, or to chosen people
  "edited",
  "effect",
  "effectiveAt",
  "enabled",
  "enforcementPoint",
  "evalFrom", // KOBE-991 skill.promoted: whether the scorecard's eval ran the version or a draft
  "evalId",
  "evalRunId", // KOBE-991 skill.promoted: the eval run (not a thread or run) whose scorecard left
  "event",
  "events",
  "exactOnly",
  "expiresAt",
  "exposure",
  "extractorVersion",
  "failures",
  "fields",
  "fileCount",
  "fileId",
  "files",
  // KOBE-972 audit.exported: whether the download was narrowed by filters (never which ones).
  "filtered",
  "findings",
  "findingsSha256",
  "fixtures",
  "flagged",
  "forkedFrom",
  "forkedFromVersion",
  "format",
  "frameType",
  "from",
  "fromAgentId",
  "fromState",
  "fromUserId",
  "fromVersion",
  "grantId",
  "headerNames",
  "headersRemoved",
  "historyKeep",
  "hidden",
  "idleMinutes",
  "importedFrom",
  "includeInactive",
  "internal",
  "invitationId",
  "invitedBy",
  "isDefault",
  "itemId",
  "items",
  "kept",
  "kind",
  "learnEnabled",
  "learningModelAlias",
  "legalHold",
  "limit",
  "maxAttackSuccessRate",
  "maxDurationSeconds",
  "maxMountedPerMember",
  "maxObjects",
  "mcpTools",
  "memberChoicesDropped", // KOBE-992 skill.team.deleted: how many member choices went (a count)
  "memberDefault",
  "memberSiteCredentials",
  "membersMayAddCatalog",
  "memoriesEnabled",
  "memory",
  "memoryDocId",
  "memoryEnabled",
  "memoryItems",
  "model",
  "modelAlias",
  "modified",
  "monthlyUsd",
  "monthlyVolume",
  "name",
  "notified",
  "object",
  "objects",
  // KOBE-1001 mcp.context_starters_sample: table, view or item, never the object's name.
  "objectKind",
  "offerToAll",
  "op",
  "optedOut",
  "origin",
  "outcome",
  "parent",
  "partial",
  "passes",
  "pattern",
  "period",
  "periodStart",
  "pinMode",
  "pinModeFrom",
  "pinned",
  "pinnedVersion",
  "pod",
  "podReason",
  "policy",
  "port",
  "previous",
  "previousAgentId",
  "previousId",
  "previousLearningModelAlias",
  "previousVersion",
  "projectId",
  "projectMemoryEnabled",
  "proposalId",
  "proposals",
  "proposalsExpired",
  "proposerId",
  "provider",
  "providerId",
  "queuePaused",
  "queued",
  "reason",
  "reasonGiven",
  "reasonSha256",
  "recipientUserId",
  "recipients",
  "registryVersionId",
  "remember",
  // KOBE-1033 Agent builder Orbit gate: a version's check status, whether it widened power, its
  // reach as counts, why an eval ran, Orbit scores and the Site minimum, and a Site admin's own
  // override reason (agent metadata and the Site's decision, nothing from conversations).
  "check",
  "widened",
  "reach",
  "requestedFor",
  // KOBE-1038: how many agent scenarios an Orbit run graded (a count).
  "scenarioCount",
  "score",
  "minimum",
  "overrideReason",
  "rememberScope",
  "removed",
  "replicaId",
  "repropose",
  "requestId",
  "requested",
  "requests",
  "requestsPerMinute",
  "resources",
  "retainUntil",
  "restoredSeq",
  "revertedSeq",
  "revision",
  "risk",
  "role",
  "roles",
  "roster",
  "round",
  "rows",
  "rule",
  "ruleId",
  "ruleScope",
  "ruleSetVersion",
  "rules",
  "runKind",
  "runningFrom",
  "runningTo",
  "runs",
  "sandboxId",
  "scheduleId",
  "scope",
  "scopes",
  "scrubbed",
  // KOBE-1208: true or false.
  "attachToNew",
  // KOBE-1210: archived or back (true or false), and how many projects had a deleted shared folder.
  "archived",
  "attachedProjects",
  "selfApproved",
  "semver",
  "seq",
  "sha256",
  "shared",
  "sharedId",
  "siteMemoriesEnabled",
  "siteProposalsEnabled",
  "sizeBytes",
  "skillId",
  "skipped",
  "slug",
  "source",
  "sourceProjectId", // KOBE-1205 project.created: the project a shared folder was copied from (an id)
  "spent",
  "starters",
  "startedFrom",
  "status",
  "stored",
  "subjectUserId",
  "suggestions",
  "suggestionsExpired",
  "supersededBy",
  "suppressed",
  "teamAdmins",
  "templateSha256",
  "thinkingMax",
  "threads",
  "to",
  "toUserId",
  "toVersion",
  "tombstones",
  "tool",
  "toolGlob",
  "tools",
  "topics",
  "treeEntries",
  "trigger",
  "truncated",
  "uncommittedWorkingCopies",
  "unit",
  "upgraded",
  "userId",
  "verdict",
  "version",
  "versionRule",
  "versions",
  "via",
  "violation",
  "visibility",
  "volumeDeleted",
  "volumeKept",
  "warnings",
  "wasActive",
  "wasArchived", // KOBE-992 skill.team.deleted: whether the skill was archived (a flag)
  "wasInterrupted",
  "watermarks",
  "what", // KOBE-848: which run-pane tab the agent read (output, log, variables)
  "workingCopies",
  "workspaceMemoriesEnabled",
  "workspaces",
  // KOBE-986 mcp.elicitation.answered: how a connector's input request was answered (enums) and
  // the member who answered (a user id, like userId); never the request or the answer.
  "action",
  "answeredBy",
  "decidedBy",
]);

/**
 * Keys of Workspace events the Site never sees: they name a thread or something inside one (entry,
 * run, learning pass, candidate, suggestion from a candidate, tool call, approval, artifact, eval
 * case drawn from a conversation, thread folder) or describe one thread's content (entry and
 * summary counts, skill hints). `viaAgent` is the person-via-agent record (thread, run, tool call).
 */
export const SITE_HIDDEN_TARGET_KEYS: ReadonlySet<string> = new Set([
  "threadId",
  "threadIds", // KOBE-902 thread.bulk_trashed (its `count` is shown)
  "sourceThreadId",
  "fromThreadId",
  "runId",
  "retryOfRunId",
  // KOBE-987 parked connector tasks: Kaiju's id of a conversation's task, and the run it resumed.
  "taskRef",
  "resumedRunId",
  "passId",
  "candidateId",
  "suggestionId",
  "toolCallId",
  "approvalId",
  // KOBE-986: a connector's input request inside a run (like an approval).
  "elicitationId",
  // KOBE-1169: an agent's question inside a run (like an approval), and how many it asked and
  // the member answered (one card's content).
  "questionId",
  "questions",
  "answered",
  "artifactId",
  "caseId",
  "entries",
  "summarised",
  "replied",
  "skillHints",
  "focused",
  "fromConversation",
  "folderId",
  "parentId",
  "folders",
  "viaAgent",
  // KOBE-763 egress.git_push: the branch and tag names a member pushed are their own labels for
  // their work (like thread folder names); the Site sees that a push happened, not what it named.
  "refs",
  "refsTruncated",
  // KOBE-1119 (CR-9): the SHA-256 of a URI an agent read in a conversation (like a tool input).
  "uriSha256",
  // KOBE-762: a hash of the run and the tool input, so a retried git write acts once.
  "callDigest",
  // KOBE-642 app write grants: the before/after grant ids repeat `grantId`; generic key names
  // other events may use for content, so they stay with the Workspace's own log.
  "before",
  "after",
]);

/** Allowed keys an action still hides (a shared key name that carries thread-derived text there). */
export const SITE_HIDDEN_BY_ACTION: Readonly<Record<string, readonly string[]>> = {
  // A thread folder's name is the member's own label for their conversations.
  "thread_folder.created": ["name"],
  "thread_folder.deleted": ["name"],
  // KOBE-972: a rename's old and new names are folder names too (`from`/`to` mean ids elsewhere).
  "thread_folder.renamed": ["from", "to"],
  // Chris, 2026-12-14 (KOBE-972 review): a skill draft can be named from a conversation, and a
  // tool call's reason is free text about one; the Workspace's own log keeps both.
  "skill.draft.created": ["name"],
  "mcp.tool_call": ["reason"],
  // KOBE-1119: decided like a tool call (its reason stays with the Workspace's own log).
  "mcp.resource_read": ["reason"],
  "mcp.resource_list": ["reason"],
  // Chris, 2026-12-15: a team skill's old and new names on a rename, like draft names.
  "skill.team.renamed": ["from", "to"],
};

interface AuditEventLike {
  readonly action: string;
  readonly teamId: string | null;
  readonly target: Record<string, unknown>;
}

/**
 * Keys that can carry what a member wrote or named (KOBE-972 review): a Workspace event shows one
 * of them to the Site only when this review list names the action and the key. A new event, or a
 * new such key on an event, fails `site-view.test.ts` until someone checks that the value is an
 * enum, an id or a label the Site may see, and adds it here (or hides it per action above).
 */
export const SITE_CONTENT_KEYS: ReadonlySet<string> = new Set([
  "name",
  "from",
  "to",
  "value",
  "reason",
  "requestReason",
  "cancelReason",
]);

/** Reviewed: the content-like keys each Workspace action shows the Site (enums, ids, labels). */
export const SITE_SHOWN_CONTENT_BY_ACTION: Readonly<Record<string, readonly string[]>> = {
  "agent_question.resolved": ["reason"],
  "approval.rejected": ["reason"],
  "audit.exported": ["from", "to"],
  "egress.connection": ["from", "reason", "to"],
  "egress.git_push": ["reason"],
  "git.connection.test_failed": ["reason"],
  "git.repo.host_state_changed": ["from", "to"],
  "git.settings.updated": ["value"],
  "governance.break_glass.revoked": ["reason"],
  "governance.workspace_deletion.cancelled": ["cancelReason", "requestReason"],
  "governance.workspace_deletion.denied": ["requestReason"],
  "governance.workspace_deletion.halted": ["reason"],
  "governance.workspace_deletion.requested": ["requestReason"],
  "governance.workspace_deletion.withdrawn": ["requestReason"],
  "identity.member.role_changed": ["from", "to"],
  "identity.team.created": ["name"],
  "identity.team.renamed": ["name"],
  "mcp.app_call": ["reason"],
  "mcp.app_card_dropped": ["reason"],
  "mcp.app_grant.cleared": ["reason"],
  "mcp.app_grant.granted": ["name"],
  "mcp.app_grant.revoked": ["name"],
  "mcp.connector.prompt_used": ["name"],
  "mcp.connector.prompts_team_changed": ["name"],
  "mcp.connector.resources_team_changed": ["name"],
  "mcp.connector.team_changed": ["name"],
  "mcp.context_starters_sample": ["reason"],
  "mcp.elicitation.answered": ["reason"],
  "mcp.grant.added": ["name"],
  "mcp.grant.refresh_failed": ["name", "reason"],
  "mcp.grant.refused": ["name", "reason"],
  "mcp.grant.removed": ["name", "reason"],
  "mcp.grant.replaced": ["name"],
  "mcp.kobe.team_level_changed": ["from", "to"],
  "mcp.list_refused": ["reason"],
  "memory.pass.failed": ["reason"],
  "project.attach_to_new_changed": ["reason"],
  "project.checkout_discarded": ["reason"],
  "project.created": ["from"], // KOBE-1205: my_files or project, never a name
  "project.edit_access_changed": ["from", "to"],
  "project.member_role_changed": ["from", "to"],
  "project.save_mode_changed": ["from", "to"],
  "project.visibility_changed": ["from", "to"],
  "quick_setup.change": ["from", "name", "to"],
  "retention.eval_cases_purged": ["reason"],
  "retention.memory_learning_purged": ["reason"],
  "retention.memory_purged": ["reason"],
  "retention.purged": ["reason"],
  "retention.semantic_memory_purged": ["reason"],
  "retention.skill_drafts_purged": ["reason"],
  "run.cancelled": ["reason"],
  "sandbox.agent_draft_refused": ["reason"],
  "sandbox.artifact_refused": ["reason"],
  "sandbox.destroyed": ["reason"],
  "sandbox.file_share_refused": ["reason"],
  "sandbox.memory_refused": ["reason"],
  "sandbox.project_file_refused": ["reason"],
  "sandbox.skill_draft_refused": ["reason"],
  "sandbox.token_rejected": ["reason"],
  "sandbox.volume_proof": ["reason"],
  "sandbox.volume_rebuild_refused": ["reason"],
  "sandbox.volume_rebuilt": ["reason"],
  "sandbox.web_search_refused": ["reason"],
  "skill.catalog.blocked": ["name"],
  "skill.catalog.copied_to_workbench": ["name"],
  "skill.catalog.configured": ["name"],
  "skill.catalog.pin_moved": ["from", "name", "to"],
  "skill.catalog.removed": ["name"],
  "skill.catalog.rolled_back": ["from", "name", "to"],
  "skill.catalog.team_request_dismissed": ["name"],
  "skill.catalog.team_requested": ["name"],
  "skill.catalog.unblocked": ["name"],
  "skill.connector.added": ["name", "reason"],
  "skill.connector.name_conflict": ["name"],
  "skill.connector.opted_in": ["name"],
  "skill.connector.opted_out": ["name"],
  "skill.connector.removed": ["name", "reason"],
  "skill.default.applied": ["name"],
  "skill.default.restored": ["name"],
  "skill.enablement.changed": ["name"],
  "skill.exported": ["name"],
  "skill.manifest.generated": ["from"],
  "skill.member_add.added": ["name"],
  "skill.member_add.changed": ["name"],
  "skill.member_add.removed": ["name"],
  "skill.rescan.suspended": ["reason"],
  "thread.filed": ["from", "to"],
  "thread.model_changed": ["from", "to"],
  "thread.moved": ["from", "to"],
  "thread.sharing_changed": ["from"],
  "thread_folder.moved": ["from", "to"],
  "workspace.upload_refused": ["reason"],
  "workspace.upload_scan_refused": ["reason"],
};

/**
 * What a Site audit search (`q`, KOBE-972) may match in a Workspace event: the same allow-list,
 * so a search can never find an event by a value the view hides.
 */
export const SITE_SEARCH_WALL: AuditSearchWall = {
  visibleKeys: SITE_VIEW_TARGET_KEYS,
  hiddenByAction: SITE_HIDDEN_BY_ACTION,
};

/** The target as the Site audit view shows it (as stored for Site-level events). */
export function siteViewTarget(e: AuditEventLike): Record<string, unknown> {
  if (e.teamId === null) return e.target;
  const extra = SITE_HIDDEN_BY_ACTION[e.action] ?? [];
  return Object.fromEntries(
    Object.entries(e.target).filter(([k]) => SITE_VIEW_TARGET_KEYS.has(k) && !extra.includes(k)),
  );
}

/** The event with its target as the Site audit view shows it. */
export function siteViewEvent<E extends AuditEventLike>(e: E): E {
  return e.teamId === null ? e : { ...e, target: siteViewTarget(e) };
}
