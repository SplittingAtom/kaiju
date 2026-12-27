# KOBE-965: SKB-5 Skill builder guide pages and gate1 browser spec

- **Status:** merged (PRs #912, #913)
- **Branch / worktree:** `kobe-965-skill-builder-docs` in `../Kaiju-wt965`
- **Depends on:** KOBE-961, 962, 963, 964 (all merged); spec `docs/specs/skill-builder.md` §8, §9

## Plan

1. Guide: make the four tickets' patches one story (ac-1).
2. Browser spec for gate1 (ac-2), typechecked and linted here; the coordinator runs it after the
   deploy with `~/.kobe-coord/browser-gate1.sh <repo> suite skill-builder`.

## Decisions

- `agents/skills.md` reordered: Where skills come from → **Build a skill in a conversation**
  (`/skill`, then the builder, the agent and you on one draft, trigger test and requests) →
  **Write a skill in the Workbench** (the full-width page) → manifest, review, promotion. Anchors
  linked from other pages kept (`#the-skill-builder-beside-the-chat`,
  `#the-agent-and-you-on-one-draft`, `#trigger-test-test-cases-and-asking-kaiju`). Duplicated
  paragraphs (rights, Undo/Restore, live updates) merged; added the baseline checkbox
  (**Compare with a no-skill baseline**, on by default, doubles the runs) and **Dismiss**.
- `whats-new.md`: the four per-ticket entries (and their four summary sentences) became one entry,
  "Build a skill with the agent, beside the chat".
- `getting-started/layout.md`: a paragraph on the skill builder tab in the artifact column (name,
  wand icon on the collapsed strip, how it opens); summary updated.
- `for-agents/working-in-a-sandbox.md`: "The draft, not a folder" bullet (draft tools replace the
  folder push; `save_skill_draft` stays for an existing folder; the card the member sees);
  summary mentions skill drafts.
- Every UI label checked against `apps/web/components/skills/**` and `components/chat/skill-*`.
- Spec keeps model spend small: one eval case written by the spec (`evals/cases.yaml`), baseline
  off, so the estimate says 1 run; the trigger test estimate is asserted, not run. Held edit:
  the agent edits then runs `bash sleep 90` (as files-refresh does) so the turn stays open.
  Absent things are counted (`toHaveCount(0)`), never `not.toContainText`.

## Open questions (for Chris or the coordinator)

- The spec needs bash without approval for the owner on gate1 (files-refresh relies on the same).

## Evidence (acceptance criteria → test or command output)

- ac-1: the four pages above; `pnpm verify` (docs checks) green.
- ac-2: `e2e/browser/tests/skill-builder.spec.ts`, test "a skill made in chat: builder opens,
  diff and Undo, held edit, trigger estimate, eval Run"; `npx tsc -p e2e/browser` and eslint
  clean. Gate1 run: pending the coordinator's deploy.
