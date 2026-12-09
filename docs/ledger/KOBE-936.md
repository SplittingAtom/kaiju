# KOBE-936: Connectors: a tool whose upstream annotations change is never flagged for re-approval

- **Status:** in review (PR #884)
- **Branch / worktree:** `kobe-936-annotation-pin` in `../Kaiju-wt936`
- **Depends on:** KOBE-101/102 (pinning, drift), KOBE-642 (app write grants)

## Plan

Binding decision (Chris, 2026-12-09): annotations become part of the tool pin; an
annotation-only upstream change flags the tool for Site-admin re-approval like a changed input
schema; until re-approved the approved annotations stay in force; re-approval with changed
annotations clears the tool's KOBE-642 grants; no mass re-approval on upgrade.

## Decisions

- **What the pin covers.** `toolHash` (`services/server/src/connectors/pin.ts`) now hashes
  `{name, description, inputSchema, annotations[, ui]}`. The annotations are hashed as Kaiju
  stores them (`pinnedToolAnnotationsSchema`: `title`, `readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`; unknown keys dropped, since nothing reads them), and
  `annotations` is always present (`{}` when none). Always present matters: with "only when
  non-empty", a live tool with no annotations would hash exactly like a pre-936 pin of the same
  tool with `readOnlyHint: true`, and dropping the hint would go unnoticed.
- **Rollout: lazy re-hash on refresh, no migration.** Existing pins carry the old hash
  (`legacyToolHash`, the pre-936 formula, kept only to recognize them). In `applyDrift`
  (`drift.ts`), when the live hash differs from the stored one, the stored hash equals the
  legacy hash of the live name/description/schema/ui **and** the stored (approved) annotations
  equal the live ones field by field, the entry silently takes the new hash (no `changed`, no
  drift audit, refresh reports `unchanged`). If the annotations differ, it drifts as usual.
  The same check refreshes a pending proposal's hash without re-reporting it, and composes with
  the KOBE-433 template adoption for `pin_version` 1 snapshots (annotations must match there
  too). Why not alternatives:
  - a SQL data migration cannot recompute RFC 8785 canonical JSON hashes, and recomputing in a
    one-off server job is the same code as the lazy path with more moving parts;
  - storing approved annotations separately adds a column (and a migration PR) for data the
    snapshot already holds: `annotations` on every entry has always been the approved ones
    (drift keeps the approved entry; `proposed` is read only by the review UI);
  - bumping `pin_version` to bound the adoption needs a migration (check `IN (1, 2)`) and buys
    nothing: the adoption only fires when the approved content equals the live content exactly,
    so it is a no-op semantically and stays safe forever. A new-format hash never equals a
    legacy one (the `annotations` key is always there), so a tool pinned after 936 never takes
    the legacy path.
  - So **no schema change**: one PR, no migration PR.
- **ac-2 (approved annotations stay in force).** Already structural: a drifted entry keeps its
  approved fields and is never offered or callable (catalog, policy gate, proxy, app calls); only
  the review reads `proposed`. Tested at unit and DB level.
- **ac-3 (grants cleared).** KOBE-642's `staleReason` already voids a grant whose stored
  annotations differ from the pinned ones, and the approve route sweeps after re-approval. What
  was missing was the drift itself; the new DB test covers the annotation-only path end to end.
- **ac-4 (reason shown).** Review cards now say "Changed: risk hints" (or description, input
  schema, app template, visibility) via `changedParts`/`changedPartsText` in
  `apps/web/lib/admin/api/site/connectors.ts`; the panel intro lists what counts as a change.

## Docs

- `docs/guide/admin/site-admin.md`: new **Tools awaiting approval** bullet (what the pin covers,
  "Changed: risk hints", approved hints stay in force, upgrade flags nothing unless hints changed).
- `docs/guide/admin/team-admin.md`, `docs/guide/building-mcp-apps.md`: an annotation change
  disables the tool until re-approved.
- `docs/guide/whats-new.md`: section + summary line.
- No for-agents change: agents never see drifted tools or the review.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- ac-1: `pin.test.ts` "annotations are part of the pin (KOBE-936)"; `drift.test.ts` "drifts an
  annotation-only change…"; `apps/app-grants.db.test.ts` "an annotation-only change is flagged
  on refresh…" (refresh → `drifted`, review shows approved vs live annotations).
- ac-2: same DB test (snapshot keeps approved annotations; read-only claim and grant both refused
  while drifted, no upstream call); `drift.test.ts`.
- ac-3: same DB test (`appGrantsCleared: 1`, `mcp.app_grant.cleared` reason `tool_changed`).
- ac-4: `connectors-page.test.tsx` "says a tool whose risk hints alone changed…",
  `connector-tool-changes.test.ts`; guide pages above.
- Rollout: `drift.test.ts` "adopts the new hash of an older pin silently…", "drifts an older pin
  whose annotations changed…", "refreshes an older pending proposal's hash…"; DB test
  `connectors.db.test.ts` "an upgrade re-hashes pins made before KOBE-936…"; `connector-templates.db.test.ts` HIGH-1 now writes the G10 hash explicitly (fresh pins use the new format).
