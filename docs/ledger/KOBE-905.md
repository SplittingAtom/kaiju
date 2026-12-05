# KOBE-905: Runnable agents list shows the agent name (and other fields) from the unpublished draft

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-905-runnable-published` in `../Kaiju-wt905`
- **Depends on:** KOBE-901 (merged, #820)

## Plan

1. `GET /v1/agents/runnable`: name and description from the current published version's
   frontmatter, next to icon, model and starters (KOBE-901 already did those).
2. Thread detail `agent_name` and the hover card `agent_name`: from the thread's pinned version.
3. Icon length: confirm the save-side cap, add a clip on read.

## Decisions

- Every member-visible field of a runnable agent now comes from the version in effect
  (`services/server/src/agents/runnable.ts`, `versionDetails`). An agent whose version row can't
  be read (or has no string name) is left out of the list instead of falling back to the draft.
- Agents with no published version were already not runnable (`canPinAgent` +
  `currentVersion !== null`); unchanged, still covered by "hides … unpublished …".
- Thread detail and hover card: `agent_name` is the pinned version's name
  (`pinnedVersionDisplay` + `pinnedAgentName` in `services/server/src/agents/version-icon.ts`,
  one query for name and icon). A builder's test thread pins no version (it runs the draft), so it
  keeps the agent's own name. Consequence: a thread pinned to an older version shows that
  version's name until it moves (e.g. a thread on the gallery agent's v1 "Kobe" still says "Kobe"
  after the rename republished it as "Kaiju"); `gallery-kaiju-rename.db.test.ts` updated with that.
- Icon cap: saving already refused an icon over 48 UTF-16 units (`AGENT_FILE_LIMITS.icon` in
  `@kaiju/agent-file`, enforced by `validateAgentDefinition` on create/update/import); now tested.
  On read `versionIcon` clips a longer stored value to the cap at a whole code point.
- Guide: no change. No UI label, control or wording changes; members simply stop seeing
  unpublished text. `docs/guide/agents/agents.md` already says a draft is tried with Test chat and
  Publish creates the version conversations use, which this now matches for the picker too.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/agents/agents-runnable.db.test.ts` "member-visible fields come from
  the published version (KOBE-905)": a draft edit of name, description, starters and icon does not
  show in the runnable list, thread detail or hover card until published; after publishing the
  list shows it and the thread (still on v1) keeps v1's name. A description removed in the draft
  stays until published.
- ac-2: same file, "refuses an icon longer than the cap on save" (create and update, 400);
  `services/server/src/agents/version-icon.test.ts` (clip on read, no split surrogate pair).
