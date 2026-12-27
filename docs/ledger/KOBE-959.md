# KOBE-959: MWB-4 Memory Workbench guide pages and gate1 browser spec

- **Status:** merged (PRs #901, #902)
- **Branch / worktree:** `kobe-959-memory-workbench-docs` in `../Kaiju-wt959`
- **Depends on:** KOBE-956, KOBE-957, KOBE-958 (all on main)

## Plan

Spec docs/specs/memory-workbench.md §7, §8 item 4; labels from docs/ledger/KOBE-958.md and the
Workbench code (`apps/web/components/memory/workbench/`, `lib/memory/workbench-api.ts`).

## Decisions

- **Guide:** `memory.md` gains "Why did the agent get (or not get) this memory?" (composer, Why
  these memories?, results with a reason table, Details, Notes, Recall, Change, limits) and the
  Workbench tab in its intro and summary; `admin/team-admin.md` a Workbench paragraph under
  Workspace memories (Whose view, the hidden count sentence) and in the settings table;
  `admin/site-admin.md` the Workbench under Governance › Memory (Workspace picker, Site layers
  only keyword-only, pickers for the active workspace only); `admin/admin-from-a-conversation.md`
  already listed `team_memory_preview` / `site_memory_preview` (KOBE-957), now links to the
  memory.md section; `whats-new.md` an entry and summary item. Nothing for in-sandbox agents
  (MW-14): the memory.md section says agents have no Workbench tool.
- **Known limits stated:** active Workspace only; Site layers only is keyword-only; starting from
  a past message only through "Why these memories?"; 20 previews a minute.
- **Browser spec** `e2e/browser/tests/memory-workbench.spec.ts`: memories made through
  `/v1/memory/semantic/items` with unique words, archived in `finally`.
  1. a pinned personal memory is in Picked: Personal with the Pinned badge and "Can be picked
     because: pinned";
  2. a personal memory sharing no word with the prompt is under Not picked with "No word or
     meaning matched" and the "Not eligible: …" reason. The engine reads such a memory only
     through the vector leg (no keyword read finds it), so the test ticks Wait for meaning search
     and skips when the preview says meaning search was not used (no embedding model);
  3. Team console, Whose view › A member = member2: the hidden personal count rises by one after
     member2 saves a matching personal memory, and its text never shows.

## Open questions (for Chris or the coordinator)

- Test 2 depends on gate1's embedding model and on the far memory being among the 32 nearest of
  the owner's active personal memories (true unless the owner keeps many). If it flakes there, the
  check belongs in a DB test only (memory-preview.db.test.ts already covers it).

## Evidence (acceptance criteria → test or command output)

- ac-1: the pages above; `pnpm verify` (guide build, link checks) green.
- ac-2: open until the coordinator runs `npx playwright test memory-workbench` on gate1 after the
  deploy. Typecheck (`tsc -p e2e/browser`) and lint pass.
