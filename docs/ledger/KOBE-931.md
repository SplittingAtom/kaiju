# KOBE-931: System health SH-4: page, notifications, admin MCP and docs

- **Status:** in review (PR #878, stacked on #877 / `kobe-948-not-configured`)
- **Branch / worktree:** `kobe-931-system-health-page` in `../Kaiju-wt931`
- **Depends on:** KOBE-928, 929, 930 (on main), KOBE-948 (#877, `not_configured`)

## Plan

Page API + page, Refresh with a Site-wide limit, attention card, `kaiju_site_system_health`,
guide pages of spec §9, test-only threshold override for the gate1 browser spec.

## Decisions

- **Routes** under `/v1/site/system-health` (the existing `/v1/site/health` is KOBE-811's ingress
  notice): `GET /` (page body), `GET /details`, `POST /refresh`, and the test override. All
  `site.health.view`; the override also `site.settings.manage`.
- **Viewing runs no check**: the body is read from `system_health_latest` + transitions. Rows the
  runner has not written yet read `unknown` "Not checked yet". Each row carries its 96-cell strip
  (`history`), not a map keyed by check id (the web client camelizes keys).
- **Refresh**: `hitRateLimit` bucket `system-health-refresh:site`, 1 per 30 s for the whole Site
  (`kobe_rate_limits`, shared by replicas). Inside the window it answers the latest results with
  `refreshed: false`. Allowed: `SystemHealthRunner.refresh()` under the same advisory lock re-runs
  every fast check and slow ones ≥ 2 min old (spec §5.3); if another replica holds the lock nothing
  runs (`refreshed: false`).
- **Runner handle** (`system-health/handle.ts`): built in `startup/server.ts`, passed to the app and
  the jobs; the system-health job attaches its runner and sources. Without one (scheduler, tests)
  Refresh runs nothing and Details say "Not visible to Kaiju".
- **Details** are read on the serving replica from the runner's cached sources (Kube reads cached
  15 s, 3 s bound), loaded only when the Compute card's Details disclosure opens. Node: ready,
  pressures, Kaiju's CPU/memory request share (D3), root disk from Prometheus when a sample names
  the node (`node`/`nodename` label), else "—". Service: ready of desired, **restarts since pod
  start** (not "in 24 h": the restart memory only keeps an hour), image tags. No details column in
  the DB (no migration).
- **Attention card** `system_health_problems` (category attention, `site.health.view`): count of
  current red rows (stale rows read unknown, never counted), `oldestAt` = oldest `changed_at`. No
  email (D5).
- **Admin MCP** `site_system_health` (`kaiju_site_system_health`): read, `site.health.view`, returns
  overall status + per check id/card/status/label/value/checked_at; no Refresh tool.
- **Test-only threshold override (ac-5)**: chart `systemHealth.testOverrides.enabled` (default
  false) → `KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES=true`. Then `PUT /v1/site/system-health/test-override`
  `{thresholds: {<check>: {<key>: n}}, minutes: 1-15}` (default 10) stores one `site_settings` row
  (`system_health.test_override`), validated exactly like the Helm override over the Helm
  thresholds in force, re-runs only the named checks at once, audited
  `site.system_health.test_override {checks, minutes}`; `DELETE` clears (audited `minutes: 0`) and
  re-runs them. It expires by itself (a dead spec leaves no lasting red). Off: routes 404 and the
  runner never reads the row (D7 holds on real installs). **The spec uses**
  `pg_connections {shareYellow: 0.0001, shareRed: 0.0001}` (DB-only, deterministic).
- **Status colours**: the shared `health-status.tsx` uses the `status-*` tokens (the old tile used
  `text-console-success/warning`, which do not exist).
- **axe**: `axe-core` (MPL-2.0, dev-only) added to `apps/web`; the page test runs WCAG 2.1 A/AA
  rules in jsdom (colour contrast off there: no layout).

## Docs

New `docs/guide/admin/system-health.md` (every check with an anchor = its `docs` link, pinned by
`system-health/docs-anchors.test.ts`); `site-admin.md` (System list, tile links to the page, attention
table row); `admin-from-a-conversation.md` (the tool); `reference/troubleshooting.md` (symptom →
check table); `admin/metrics.md`, `docs/metrics.md`; `docs/install.md` System health section
(values, RBAC, `pg_read_all_stats`, test override).

## Open questions (for Chris or the coordinator)

- gate1 needs `systemHealth.testOverrides.enabled: true` in its values for ac-5 (test install).
- "Its page" in ac-5: `pg_connections` has no console page (`href: null`), so the spec follows the
  row's Guide link. A check with a console page (`node_allocation` → Teams) would depend on
  cluster reads.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/admin/site/system-health-page.test.tsx` (cards, grouping, not
  configured last, Refresh + limit message, polling, Details, axe);
  `services/server/src/routes/site-system-health.db.test.ts`; `system-health/page.test.ts`.
- ac-2: `admin-attention.db.test.ts` (System health problems), `attention.test.tsx`.
- ac-3: `kaiju-mcp-site.db.test.ts` (`site_system_health` permission + reads limit; contract).
- ac-4: guide pages above; `SYSTEM_HEALTH_HREF = "/admin/site/health"` (admin-summary db test).
- ac-5: `e2e/browser/tests/system-health.spec.ts` (coordinator runs it on gate1 after deploy).
