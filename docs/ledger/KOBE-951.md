# KOBE-951: System health SH-4 follow-ups from the #878 review

- **Status:** in review (PR #879)
- **Branch / worktree:** `kobe-951-sh4-followups` in `../Kaiju-wt951`
- **Depends on:** KOBE-931 (#878, on main)

## Plan

1. `testOverrideInput` refuses `{"thresholds": {}}` and a check with no keys (400, not a 500 from
   the audit schema's `min(1)`).
2. Expiry: the runner calls `expiredOverride(now)` (the handle's `expireTestOverride`) at the start
   of every pass; it locks the `site_settings` row, deletes an expired override, audits it
   (`site.system_health.test_override` with `minutes: 0, expired: true`, system actor, check ids
   only) and returns the checks it named, which run in that pass whatever their schedule. The
   forced red row clears within one runner tick (30 s) of expiry.
3. Refresh: `countRateLimitHit` then, when no pass ran (inside the window or the runner lock busy
   on another replica), `refundRateLimitHit`; the counter thus counts passes that ran.
4. Tighten-only (`assertTightensOnly`): each value compared with Helm's; a smaller number is
   tighter except `LARGER_IS_TIGHTER` (`tls_expiry.daysYellow/daysRed`); equal is allowed;
   looser answers 400 naming the paths only.

## Decisions

- Item 2 (coordinator): re-run on expiry and audit it, no values in the audit. One optional
  audit field `expired` (literal true) instead of a new action; doc row updated.
- Item 4 (coordinator): tighten only; loosening refused with 400. The gate1 browser spec sets
  `pg_connections` shares to 0.0001 (tighter), so it is unaffected.
- runner.ts change kept to one option and two lines in `pass()` (KOBE-949 follows).
- A new threshold where a larger number is tighter must be added to `LARGER_IS_TIGHTER`
  (comment says so); today only `tls_expiry`.

## Docs

- `docs/guide/admin/system-health.md` Refresh: a press that runs nothing does not start the 30 s.
- `docs/install.md` `testOverrides.enabled`: at least one threshold, tighten only, expiry re-run
  and audit. `charts/kaiju/values.yaml` comment: tighten only. `docs/audit-log.md` regenerated.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- ac-1: `site-system-health.db.test.ts` "refuses what the Helm override would refuse" (`{}` and
  `{pg_connections: {}}` → 400); `test-override.test.ts` `testOverrideInput`.
- ac-2: `site-system-health.db.test.ts` "re-runs the checks it named when it expires, and audits
  that" (red row green after one tick, row gone, audit `expired: true`, actor system, once only);
  "leaves an override in force alone".
- ac-3: `site-system-health.db.test.ts` "uses the window only when a pass runs".
- ac-4: `test-override.test.ts` `assertTightensOnly`; db test loosened `shareRed: 0.99` → 400.
