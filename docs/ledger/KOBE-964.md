# KOBE-964: SKB-4 Skill builder extras: trigger test, test to case, improve from failures, select and ask

- **Status:** merged (PRs #909, #910); earlier: in review (migration PR #909, feature PR stacked on it)
- **Branch / worktree:** `kobe-964-trigger-test-usage-migration` (migration),
  `kobe-964-skill-builder-extras` (feature) in `../Kaiju-wt964`
- **Depends on:** KOBE-961 (revisions, Undo), KOBE-962 (agent draft tools), KOBE-963 (builder tab);
  spec `docs/specs/skill-builder.md` §5 SB-13, §6.5

## Plan

1. Migration (own PR #909): `run_usage` kind `skill_trigger_test` (CHECKs widened NOT VALID, like
   0192/0276). No new table.
2. Trigger test: run-less server-call purpose, gateway label, estimate + run routes, builder UI.
3. Test exchange → eval case; Improve from failures; Ask Kaiju to change this; guide.

## Decisions

- **Trigger test = model judgement, not a real run.** Purpose `skill_trigger_test` (run-less, on
  the member's own budget lines through the gateway's reservation path, KOBE-564 recipe). Without
  the member's prompts one call writes 4 should-trigger + 4 near-miss prompts; a second call judges
  every prompt numbered and **unmarked** (never told which should fire). Team default model, never
  a fallback. Real trigger checks stay the evals' (`triggers` from recorded skill uses): **Add as
  eval cases** puts the prompts into `evals/cases.yaml`.
- **Spend pattern:** `GET …/trigger-test/estimate?prompts=n` → `{rev, calls, prompts, model,
costUsd}` (catalog prices × prompt sizes); `POST …/trigger-test` must echo `estimated
{rev, calls, prompts}`, else 409 `estimate_stale` with the new estimate (KOBE-962's eval rule).
  Rate 20 / 10 min per member, one in flight per member per replica; 502 `unreadable_reply` when
  the model's JSON doesn't judge every prompt once. Draft access is `visibleDraft` (edit rights).
  Not audited (writes nothing; spend is in `run_usage`), like test prompts.
- **Improve from failures and Ask Kaiju go through the composer, not a new write path.** The
  builder puts a scoped request into its conversation's composer (`session.composerInserts`, the
  path app messages and the HTML preview's "Send to agent" use: marked "From the skill builder",
  never sent by itself, never moving focus). The member sends it; the agent edits with
  `edit_skill_draft`, so each change is the existing agent revision with diff and Undo (and held
  edits, rev checks, policy all unchanged). The request names the draft id, file and fenced
  selection, or the failing case ids with their failed checks (judge detail cut at 300 chars, at
  most 10 cases), and asks not to edit the cases. Offered only beside a conversation (`ask` prop
  from the artifact column); not on the full Workbench page.
- **Test exchange → case:** "Save as eval case" on each answer of a skill test chat (context set
  only by the test pane, so ordinary chats show nothing); the form (Case id, Prompt, The skill
  should be used = Used-skill badge, judge rubric from the reply) appends through the editor
  (`addCases`: autosave at its rev, held during a turn). `appendCases` (protocol) gained an
  optional `judge`. Suggest trigger cases now uses the same `addCases`.
- Accessibility: visible-text labels; persistent `role=status` regions for results and sent
  requests; failures focus their alert (`ActionError`, stale-estimate notice); axe in tests.

- **Review (#909/#910):** #909 Prettier fixed. Server M1: the estimate is `POST …/estimate` with
  the prompts and answers `model` + `promptsHash` (sha256 of the prompts and marks); Run is stale
  unless rev, calls, count, model and hash all match, and the tester refuses if the default model
  changed between check and call (`model_changed` → 409 `estimate_stale`). M2: priced from real
  prompt lengths, written prompts at 500 chars. L: one-at-a-time stays per replica (comment: the
  rate limit and gateway reservations bound it across replicas; a DB lock would pin a connection
  for two model calls). Web M1: a selection counts only while its text is still in the file;
  only text areas count. M2: aria-disabled + guard. M3: focus back to the opener on send, Cancel
  and Add. M4: taken ids refused at the field (suggested id avoids them), error focused. M5:
  "…saved and held until the agent's turn ends" during a turn; a stopped editor shows its error.
  L: Improve names the eval and warns for an older revision or saved version; estimate errors in a
  persistent status region; 500-char limit checked in the browser. Composer prefill unchanged.

## Open questions (for Chris or the coordinator)

- The builder's requests wait in the message box for Send (as app messages do). If Chris wants
  "Ask Kaiju" to send at once, it is a one-line change in `SkillTab` (artifact-panel), but it
  would be the first column action that sends without the member's Send.
- Trigger test runs on the team default model; a model picker could follow if wanted.

## Docs

`agents/skills.md` (Overview/Files/Test/Evals bullets + new "Trigger test, test cases and asking
Kaiju"), `for-agents/working-in-a-sandbox.md` (requests from the skill builder), `whats-new.md`,
`docs/design/server-model-calls.md` (the purpose). Usage page label "Skill trigger tests".

## Evidence (acceptance criteria → test or command output)

- ac-1 trigger test: `services/server/src/skills/trigger-test/skill-trigger-test.db.test.ts`
  (estimate, two blind calls run-less on the member, own prompts in one call, estimate_stale,
  404/422, 502), `prompt.test.ts`; `packages/db/src/usage.db.test.ts` (kind shape);
  protocol `server-call.test.ts`; gateway `server-call.test.ts`; web
  `components/skills/builder/skill-builder-extras.test.tsx` (estimate, Run, Missed, stale focus, axe).
- ac-1 test → case: same web file (SaveCaseForm, taken id), `lib/skills/test-case.test.ts`.
- ac-1 improve / ask: same web file (composer request, refusal focused, not offered without a
  conversation, axe), `lib/skills/ask-kaiju.test.ts`.
