# KOBE-909: Two more places read the unpublished draft agent name (KOBE-905 follow-up)

- **Status:** merged (PR #836)
- **Branch / worktree:** `kobe-909-draft-names` in `../Kaiju-wt909`
- **Depends on:** KOBE-905 (PR #827; this branch builds on its helpers)

## Decisions

- `GET /v1/team/default-agent` options: the name comes from the version in effect
  (`defaultAgentOptions` in `services/server/src/agents/team-default.ts`). The runnable list's
  version read moved to `services/server/src/agents/version-details.ts` (`versionDetails`,
  `Published`) and both use it. An agent whose version can't be read is not offered, as in the
  runnable list. Only `name` was member-visible text in an option; slug and ids are not draft text.
- Memory query text (`readQueryContext` in `services/server/src/memory/items/run-memory.ts`): the
  agent name is the thread's pinned version's. A thread with no pinned version (a builder's test
  chat, which runs the draft) keeps the agent's own name, matching `pinnedAgentName`.
  `readQueryContext` is exported so the DB test can read the text.
- Icon clip (`versionIcon`): cut at grapheme boundaries with `Intl.Segmenter`, so a flag or a ZWJ
  sequence is kept whole or dropped; null when not even the first grapheme fits.
- Thread detail: when the pinned version can't be read (`agent_name` null), `agent_status` is null
  too, matching the schema's "null without one".
- Guide: no change. No label, control or wording changes; members just stop seeing unpublished
  names in the default-agent picker, and the memory query is not shown to anyone.

## Evidence

- ac-1: `services/server/src/agents/agents-runnable.db.test.ts` "the default-agent options a
  member can read show the published name, not a draft edit";
  `services/server/src/memory/memory-selection.db.test.ts` "uses the published name, not an
  unpublished draft edit" (and a test chat uses the draft's).
- ac-2: `services/server/src/agents/version-icon.test.ts` (flag, ZWJ, nothing fits);
  `agents-runnable.db.test.ts` "a pinned version that can't be read gives no name and no status".
