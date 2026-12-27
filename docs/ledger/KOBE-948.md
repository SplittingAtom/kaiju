# KOBE-948: System health: a not-configured check is shown as Not configured and left out of the overall status

- **Status:** merged (PR #877)
- **Branch / worktree:** `kobe-948-not-configured` in `../Kaiju-wt948`
- **Depends on:** KOBE-928 (SH-1), KOBE-929 (SH-2, #872), KOBE-930 (SH-3, #873). Before KOBE-931 (SH-4).

## Plan

Add a fifth check status `not_configured` to the engine, the stored enum and the web type; leave
it out of every summary; switch the SH-2/SH-3 answers that were `unknown` (or green) only because
a feature is not set up.

## Decisions

- Chris 2026-12-08 (binding): a check for a feature that is not set up answers `not_configured`
  with a short reason (its label); listed, never counted in the overall or card status. A probe
  that cannot answer stays `unknown`.
- Chris 2026-12-08 (binding): node names may appear in check output (Site admins only), even
  IP- or hostname-shaped; the hygiene scan allows them, other hosts/IPs/URLs/raw errors stay
  forbidden.
- Engine (`services/server/src/system-health/checks.ts`): `CHECK_STATUSES` in severity order
  `not_configured < green < unknown < yellow < red`, exported `STATUS_RANK`, `compareStatus`
  (worst first, not_configured last) for SH-4's sorting, `countsTowardStatus`, `SummaryStatus`
  (a summary is never not_configured). `worstStatus` skips not_configured; nothing counted (no
  checks, or none set up) stays `unknown` as before. New `cardStatuses()` gives each card's status
  by the same rule (SH-4 renders it).
- Storage: migration `0282_system_health_not_configured.sql` widens the two CHECK constraints;
  the runner keeps the label in `reason` for not_configured as for unknown.
- Checks switched to not_configured (reason = label):
  - `node_disk`, `clock_skew`, `metrics_scrape`: "Prometheus not configured" (D1's DiskPressure
    red still wins for node_disk); unreachable/refused/bad answer stay unknown.
  - `workspace_volumes`: "Prometheus not configured; no volume Pending" (Pending still yellow).
  - `longhorn` (check off), `object_store` (no S3), `pg_replication` + `backup_age` (no CNPG
    source and `systemHealth.cnpg` unset: "External Postgres or CNPG reads off"; set up but no
    reader, i.e. no Kubernetes access: unknown "Not visible to Kaiju" (review of #877, via the
    `cnpgExpected` source); forbidden/not found/read errors stay unknown),
    `mail` (no SMTP), `tls_expiry` (public URL not https), `sso` (stub until KOBE-626/631,
    reason "Single sign-on check not available yet", true with or without SSO; review of #877).
  - Were green, now not_configured: `audit_forwarding` with no destination ("No forwarding
    destination set"), `embeddings` with no model set. Both are features not set up; left green
    they would look like a passing check.
  - Left unknown on purpose: "Not visible to Kaiju" (no Kubernetes access/reader, missing source
    in a process), `mcp_proxy`/`egress_proxy` without a probe (the chart always sets the MCP proxy
    URL; no egress probe means no sandbox runtime), `audit_chain`/`background_jobs` without a
    source, stale results.
- Node names: confirmed that the KOBE-929 hostile-source scan never exercised them (hostile Node
  objects never parse as ready, so `node_allocation`/`node_images` answered "No ready nodes
  listed"). The scan now takes the fixture's node names (must be valid DNS-1123 subdomains) and
  removes whole-name matches before scanning; a test runs both checks with a hostname-shaped and
  an IPv4-shaped node name and pins that other hosts, IPs, URLs, errors and a node name embedded
  in a longer host still trip it.
- Web: `CheckStatus` gains `not_configured`; the Site home tile shows it as "Not configured" with
  a dashed-circle icon, muted, and any status it does not know (old/new pods in a rollout or a
  rollback) as Unknown instead of crashing (`system-health-tile.test.tsx`). The OpenAPI response description says it is never counted.
- Protocol: the status is not in `packages/protocol` (web has its own admin API types), so no
  contract PR is needed.
- Guide: `docs/guide/admin/site-admin.md` (System health tile) now lists Not configured, says
  what it means and that it is left out of the overall. The System health page itself is SH-4's
  (`/docs/admin/system-health`), which should describe the state per check. No What's new entry:
  SH-4 adds the page and its release note.

## Open questions (for Chris or the coordinator)

- `embeddings` and `audit_forwarding` moved from green to not_configured (not in the brief's
  list); revert if Chris wants them green.
- Decided (coordinator, review of #877, by Chris's rule): `tls_expiry` on an http public URL stays
  not_configured (TLS not set up = not configured).

## Evidence (acceptance criteria → test or command output)

- ac-1: `checks.test.ts` (worstStatus leaves not_configured out, status rank, compareStatus,
  cardStatuses); `system-health.db.test.ts` (stored with reason and transitions, enum refuses
  other values).
- ac-2: per-check tests updated in `checks/storage/*.test.ts`, `checks/data/data.test.ts`,
  `checks/security/security.test.ts`, `checks/services/services.test.ts`, `checks/sh3.db.test.ts`
  (not set up -> not_configured; unreachable/forbidden -> unknown).
- ac-3: `fresh-site.db.test.ts` runs every registered check against a fresh database and a
  healthy fake cluster with no optional feature: exactly the 13 checks above are not_configured,
  all others green, overall and every card green.
- Hygiene: `output-hygiene.test.ts` "node names in check output (KOBE-948)".
