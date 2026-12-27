# KOBE-962: SKB-2 Agent skill draft tools; skill-creator in the current thread

- **Status:** merged (PR #906)
- **Branch / worktree:** `kobe-962-skill-draft-tools` in `../Kaiju-wt962`
- **Depends on:** KOBE-961 (draft revisions, held edits, `agent_told_rev`), spec
  `docs/specs/skill-builder.md` sections 5 (SB-8, SB-11, SB-14, SB-D2) and 6.1, 6.4

## Plan

1. Protocol (additive): capability `skill_draft_tools`, five built-in tools, wire frames
   `skill.draft_tool` / `skill.draft_tool_result` (1 MiB cap like `policy.check`), kaiju-tools
   op `skill.draft_tool`, `run.start.skill_draft_changes` (SB-10 delivery).
2. Server: gate spec (consume allowance, audited refusals), `skills/drafts/agent-tools/`
   (run check, read, edit, test prompt, eval estimate, case suggestions, SB-10 changes), policy
   (inputs, ask-on-write exemption for edit/test, never in eval runs), run start note + told mark.
3. Sandbox agent: tools in kaiju-tools (fenced answers), broker, capability, env flag, the
   start-of-run note.
4. skill-creator 1.4.0; `/skill` in the current thread; chat cards; guide.

## Decisions

- No migration: `agent_told_rev` (0286) carries SB-10; revisions per turn reuse the 0287 rows.
- **One revision per agent turn:** `recordTurnRevision` replaces the head revision when it is the
  same run's (not a restore) with one at the new rev holding both changes (summaries joined).
  Rows stay immutable (delete + insert; the 0287 guard covers UPDATE only). Also used by
  `save_skill_draft`. Nothing can come between inside a turn: member edits are held, Undo waits.
- **Rev check:** `edit_skill_draft` needs the rev it read; stale answers `applied: false`,
  `status: stale_revision` plus the current text of the paths it named (as a result, not an
  error, so the model gets the files). Changes are applied in memory and the whole resulting set
  is checked with `startFilesProblem` (limits, path rules) before writing (the #904 M1 rule).
- **Locks:** another run's active turn → `agent_turn`; the edit marks this run as holding the
  draft (`markAgentSave`: `agent_run_id`, `agent_files` = the new set, `synced_rev`).
- **Who/where (SB-D2):** server re-checks every call: run is the member's own active `message`
  run on that thread; never in a skill eval or a Workbench test chat thread (policy also denies in
  eval runs); drafts via `visibleDraft`/`canEdit` (own; shared for Builders/Team admins).
  Creating needs `team.personal.create`. Rate limits: edits 300/10 min, tests 20/10 min, reads
  and previews the preview rate.
- **Policy:** read/estimate/suggest are `read`; edit/test are `write` in
  `PROMPT_EXEMPT_KAIJU_TOOLS` (no prompt in ask-on-write; deny/ask rules and ask-all apply).
- **SB-14:** `run_skill_draft_eval` returns only the server's estimate (`status:
awaiting_member`). The chat card under the call (`SkillEvalCard`) re-reads the draft name and
  estimate from the server as the member and starts the eval only on **Run** (existing route).
  `test_skill_draft` makes a fresh Workbench test chat (Kaiju agent, draft scanned by
  `prepareTestChat`), submits as the member through the orchestrator, waits ≤ 120 s, else
  answers `test_run_id` to read later.
- **SB-10 delivery:** `run.start.skill_draft_changes` for agents with the capability (never eval
  sandboxes): drafts of the thread (started from it, or changed by one of its runs' agents) with
  member revisions after `agent_told_rev` (else the agent's last revision from this thread):
  paths (added/edited/deleted, diffed between revisions) and summaries, never content. Marked
  told on acceptance (like KOBE-492); `read_skill_draft`/`edit_skill_draft` mark told too and
  return `member_changes`. The agent fences the note (nonce) in the start-of-run note.
- **Untrusted output:** every tool answer is fenced as untrusted data in the extension; the
  server's fixed guidance keys (`note`, `next`, …) are shown outside as `Kaiju:` lines.
- Results stay under 48 KiB (fd-4 reply line is 64 KiB): file text is dropped last-first and
  listed in `omitted`.
- Case suggestions moved from the web to `@kaiju/protocol/skill-evals` so the tool and the Eval
  tab suggest the same cases.
- `/skill`: own thread → the request goes into this thread's composer (unsent); a read-only
  thread keeps the KOBE-322 new-thread path. "Builder opens after the first save": the draft
  exists after the agent's first `edit_skill_draft` and the chat shows the Skill draft card
  (Open in Workbench); auto-opening the column tab is SKB-3's (`skill:<draftId>`).
- Opus security review (no HIGH): M1 the agent edits only the member's **own** drafts (the
  ask-on-write exemption rests on "private"); a teammate's shared draft can be read but is
  co-edited in the builder only (`forbidden`). L2 eval-suite issues are counted, never quoted
  (they name draft paths). L3 `test_run_id` reads are rate limited. Not done: L3 the wait does
  not stop early when the parent run ends (bounded 120 s, one in-flight slot); L4 the eval card
  takes the draft id from the call's input (the member still sees the server's name and
  estimate and clicks Run); L5 "told" is per draft, not per (draft, thread).
- PR #906 review (coordinator, MEDIUM): what runs is what was estimated. The estimate answers the
  draft `rev`; `POST …/evals` takes optional `estimated: {rev, executions}` and refuses a draft
  that moved on with 409 `estimate_stale`; the chat card sends it and, refused, shows the new
  estimate for a second click. Tests `skill-eval-estimated.db.test.ts`, `skill-eval-card.test.tsx`.
  LOW "told per draft, not per thread": needs a table or column (a migration), so left for
  KOBE-963.
- Protocol change is additive (new capability, frames, optional field) and stays in this PR.

## Open questions (for Chris or the coordinator)

- Should the agent co-edit a teammate's shared draft when the member asks (SB-15)? Refused for
  now (review M1); it would need an approval prompt for that case.
- L4/L5 above: a server-recorded eval card event and per-thread "told" are cheap follow-ups.

- SKB-3 should auto-open the `skill:<draftId>` tab from the `skill.draft_saved` record with
  `created: true` (the server already records it for `edit_skill_draft`).
- A Skill draft card is shown under every `edit_skill_draft` call; SKB-3 may want to show it only
  for the first save of a turn.

## Docs

`agents/skills.md` (Make a skill from this in the same conversation; the agent on the draft,
tests, evals wait for Run), `for-agents/working-in-a-sandbox.md` (tool rows + Skill drafts),
`whats-new.md`, audit row `sandbox.skill_draft_refused`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/skills/drafts/agent-tools/agent-tools.db.test.ts` (create early,
  read, patch at rev, stale rev answers files, patch_failed, one revision per turn, replay and
  capability refusals, other member's draft, held edit → `run.start.skill_draft_changes` → told);
  protocol `skill-draft-agent-tools.test.ts`; sandbox-agent `skill-draft-agent-tools.test.ts`,
  `skill-draft-tool-broker.test.ts`, `draft-changes-context.test.ts`,
  `kaiju-tools.skill-draft-tools.real-pi.test.ts`.
- ac-2: same DB file ("evals wait for the member"): no `skill_eval_runs` row from the tool, test
  prompt runs at once in a test chat, refused inside it; policy cases in
  `evaluate.cases-early.test-helpers.ts`; web `skill-eval-card.test.tsx`.
- ac-3: `kaiju-packages.test.ts` (skill-creator 1.4.0 uses the tools, starts early), web
  `skill-in-thread.test.tsx`.
