# KOBE-956: MWB-1 Memory Workbench engine: previewRunMemory shared with the run path

- **Status:** merged (PR #898); earlier: in review (draft PR)
- **Branch / worktree:** `kobe-956-memory-preview-engine` in `../Kaiju-wt956`
- **Depends on:** KOBE-955 (spec `docs/specs/memory-workbench.md`, approved 2026-12-09)

## Plan

Engine only (routes/MCP are KOBE-957, UI KOBE-958, guide MWB-4).

- `memory/items/run-memory.ts`: one shared `pickSemantic(tx, who, input)` (lane read, vector
  merge, `toCandidates` + `rankVectors`, `selectRunMemory`) now behind `buildRunSemantic`,
  `readRunCandidates` and the preview; `queryContextText` (pure) shared by `readQueryContext`
  and the new `freshQueryContext`; `readLaneCandidates` for lanes a run would not read. Runs: no
  behaviour change (existing selection, vectors, recall, site-wall suites green).
- `memory/preview/`: `previewRunMemory(deps, viewer, input)` (preview.ts), pure verdicts and score
  parts (verdicts.ts), its own reads (reads.ts), notes (notes.ts), vector leg with status
  (vectors.ts), recall (recall.ts), types (types.ts).
- `MemoryEmbeddings.previewVector` (run-less `memory_embed`, paid by the viewer); `readVectorRows`
  takes an optional lane list; `readAgentMemory` (agent's current published version);
  `readIndexDoc` / `indexOf` exported from `memory/agent.ts`.
- Rate limit: `OPERATION_LIMITS.memoryPreview` (20/min per member, Postgres) and
  `admitMemoryPreview(db, userId)` for the routes; refusal via `rateLimited(...)`.

## Decisions

- **Viewpoint (MW-7).** `self` reads all four lanes as the viewer's own (exactly a run of
  theirs). `all_members` / `member` read only Policy, `team`, `site` (and project notes the viewer
  may open); the vector leg and the archived/superseded read get the same lane list, so no
  personal or portable row (of anyone, the viewer included) is selected. Hidden layers are
  counts only (`readHiddenCounts`: active personal items, portable items of Workspace members,
  personal `MEMORY.md` files). `member` must be a Workspace member; viewer too.
- **Source message (MW-9)** = a message run id of a thread the viewer owns (not deleted); the
  prompt is the composer's text, the context is `readQueryContext` on that run (title, two earlier
  user messages on its branch, sticky from the run before). With a source, its thread's project is
  used and, when no agent is chosen, the thread's agent setting (`readRunMemoryPlan`).
- **Agent (MW-12)**: current published version's setting and name; archived, unpublished, or
  another person's personal Site agent = `agent_not_found`. Routes still check who may use it.
- **Rendered block** (coordinator: no service→service dependency): the sandbox's renderer and cap
  (`semanticContextText`, headers, `semanticCapBytes`) moved to
  `packages/protocol/src/semantic-memory/render.ts` with the fence helpers it uses (`fence.ts`,
  browser-safe: TextEncoder instead of Buffer); the sandbox's `memory/semantic-context.ts` now
  re-exports them, the server imports them, so sandbox and preview share one function (exact text,
  sandbox-cap verdict by construction). kaiju-tools' `memory-fence.ts` stays a dependency-free copy
  (the Pi extension ships alone); `memory-fence-parity.test.ts` pins both give the same output.
  Nonce shown as zeros (a sandbox derives its own per thread).
- **Placement**: preview assumes a current agent (`agentPlaces: true`). `tool_only` picks get the
  extra verdict `placement`; `stable_plus_delta` is shown as an epoch start (picks = held set).
- **Not eligible** only appears for vector-leg rows: the keyword read selects eligible rows only
  (unchanged run SQL), so an item with no word and no meaning match is not a candidate at all.
- **Vectors (MW-D2)**: run deadline 45 ms by default (usually `over_time_budget`, since the run
  path's prefetch does not exist here); `waitForVectors` waits 3 s + 1 s. Statuses: used,
  not_needed, no_model, no_pgvector, over_time_budget, failed. Recall (MW-D1) reuses the same query
  vector rows (same text, same model, same lanes).
- **Limit pin**: `operation-limits.db.test.ts` pins `memoryPreview: [20, 1]` (spec MW-D2).
- **Docs**: no guide change in this ticket (engine only, nothing a member sees yet); MWB-4 writes
  the guide. `docs/rate-limits.md` gets its row with the routes (KOBE-957).

## Open questions (for Chris or the coordinator)

- MW-15 "Site layers only" (no Workspace) is not in the engine: every preview needs a Workspace
  for `withTeam()`. KOBE-957 can add it (Site switches + Policy + Site lane) if wanted.

## Evidence (acceptance criteria → test or command output)

- ac-1: `memory/preview/verdicts.test.ts` (score parts = `memoryScore`, eligibility, every
  verdict incl. placement and sandbox cap, bytes, delivery order); DB: rendered block, notes
  (200-line file, topics), recall, budget used.
- ac-2: `memory-preview.db.test.ts` "parity" (from a message and fresh, keywords) and the
  not-eligible test (with the run's own vector leg on the same query vector): same items, order.
- ac-3: "shared views read no personal or portable memory…": no id/statement of any personal or
  portable item or personal note in the whole JSON answer for `all_members` and `member`; counts
  3/2/2 and 1/1/1; strangers refused; another member's message refused.
- ac-4: budget override 4 vs 16 KiB, 3 and 17 refused; agent `notes_only` / `off` keep Policy
  only (verdict `agent_setting`, notes on/off); `admitMemoryPreview` 20 then refused.
- Also green: memory-selection, memory-vectors, memory-recall-items, agent-memory-setting,
  site-wall-probe, memory, memory-selection-perf, operation-limits DB suites; `src/memory` units.
