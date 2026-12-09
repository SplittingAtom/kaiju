# KOBE-673: recall({query}) ranks saved memories with the vector leg too (Gate D finding)

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-673-recall-vectors` in `../Kaiju-wt673`
- **Depends on:** KOBE-664 (duplicate, merged: commit bff7cc2d8)

## Plan

1. Check what is left after KOBE-664, which this ticket duplicates (Hadron link).
2. Cover what has no test yet; no new code path unless a gap shows.

## Decisions

- **Already built by KOBE-664.** `recallItems` (`services/server/src/memory/items/recall-items.ts`)
  reads keyword rows in the run's team transaction, then outside it embeds the query through
  `MemoryEmbeddings.recallVector` (the `memory_embed` server-call token naming the run, paid by
  the run's member in the run's Workspace; never a sandbox token), reads the vector leg
  (`readVectorRows`, `storedVectorModelsParam`), merges (`mergeVectorRows`) and ranks with the
  selector's code (`recallCandidates` → `toCandidates`/`rankVectors` relative to the best
  similarity; `rankRecall` → `relevanceScore`). Read-only; no write path added. Wired in
  production (`deps.ts` → `sandbox-wire/wire.ts` → `memory/agent.ts`).
- **The one untested branch:** keyword-only recall when pgvector (or the embedding columns) is
  missing while a Site model is set. `usableModel()` already returns undefined then; this ticket
  adds a unit test for it. The test passed on first run (characterisation of existing behaviour,
  so no RED step was possible).
- **KOBE-667 (Site picker search):** untouched; the shared helpers (`readVectorRows`,
  `mergeVectorRows`, `recallCandidates`, `rankRecall`) stay as they are and reusable.
- **Docs:** no change. The guide already describes hybrid recall since KOBE-664
  (`docs/guide/memory.md` Search by meaning / recall; `docs/guide/for-agents/working-in-a-sandbox.md`
  Memory: recall). Behaviour does not change in this ticket.

## Open questions (for Chris or the coordinator)

- KOBE-673 can be closed as a duplicate of KOBE-664; this PR only adds the pgvector-missing test.

## Evidence (acceptance criteria → test or command output)

- Paraphrase found with vectors; keywords alone without an embedder, on budget refusal, gateway
  error, no Site model: `services/server/src/memory/memory-vectors.db.test.ts` "recall({ query })
  finds a paraphrase with no shared word…" (11/11 passed on the dev Postgres, pgvector 0.8.7).
- `memory_embed` claims (run, member, team): same db test.
- No pgvector / no columns: `services/server/src/memory/embeddings/service.test.ts` "asks for
  nothing without pgvector, even with a Site model set (KOBE-673)" (17/17 passed).
