# KOBE-643: Site console: configure tracing without Helm, with Test connection

- **Status:** in review (PR #852)
- **Branch / worktree:** `kobe-643-tracing-settings` in `../Kaiju-wt643`
- **Depends on:** none (no migration: the setting is one `site_settings` row, key `tracing`)

## Plan

- `@kaiju/telemetry`: `createTelemetryController` (reload: shut the provider down, start a new
  one), `startTelemetry` (proxies/gateway poll `GET /internal/v1/telemetry/config` every 30 s),
  `collector-egress.ts` (allowed list, endpoint check, pinned socket lookup), switching score sink.
- Server: `tracing/` (setting in force, update plan, probe, 30 s sync), `routes/site-tracing.ts`
  (`GET/PUT /v1/site/tracing`, `POST /test`), `routes/internal-telemetry.ts` (three caller keys),
  sandbox wire reads the tracing state per frame, sealed-key start check covers the headers.
- Chart: `telemetry.locked`, `telemetry.allowedEgress`, `telemetry.gatewayInternalKeySecret`;
  `KAIJU_OTEL_ALLOWED_EGRESS`/`_LOCKED`/`_CONFIG_URL`/`_CONFIG_KEY`; egress rules on the server,
  mcp-proxy, egress-proxy and model-gateway policies; gateway → server 8082.
- Web: Site console → System → Observability.

## Decisions

- Proxies and the gateway pull the config (header values included) from the server's internal
  listener with their own keys (mcp and egress keys exist; new generated gateway key). Push to
  replicas behind a Service cannot reach every replica; the proxies hold no envelope key.
- Headers belong to their endpoint (as connector site keys go stale on a URL change): changing the
  endpoint without new headers drops them; Helm headers apply only to Helm's endpoint.
- Helm's own `telemetry.endpoint` is exempt from the allowed list (operator-wired, often an
  in-cluster Service a CIDR cannot express); every other endpoint is checked at save and pinned at
  connect (DNS rebinding). Always-denied ranges (loopback, link-local, metadata) never pass.
- Scheduler holds no envelope key: it follows the setting only on the Helm endpoint with Helm
  headers, otherwise off (never exports somewhere the setting did not say).
- First save stores the whole setting; later Helm changes do not override it unless locked.
- Audit `site.tracing.updated`: on/off, `capture`, endpoint host:port, header change + names
  (field `capture`, not `captureContent`: the audit guard forbids content-named fields).
- Coordinator review (binding): the egress proxy gets no collector egress; it relays OTLP through
  `POST /internal/v1/telemetry/relay/v1/traces` (egress key only, 4 MiB, rate-capped) and its
  config answer has no header values. Gateway keeps direct egress + headers (trade-off and key
  rotation documented in docs/tracing.md). Capture switched off drops content from spans still
  queued in the old exporter.
- Note (review nit 4): an IP-literal endpoint is checked against the list at save only (Node
  skips the socket lookup for a literal, so the pinned lookup never runs); a literal cannot
  rebind, and NetworkPolicy blocks anything outside the rendered rules.

## Open questions (for Chris or the coordinator)

- Should the scheduler get the server's envelope key (or an internal channel) so it follows a
  console endpoint with console headers too? Today it is off in that case (documented).
- ac-5 gate1 check against an external collector: needs a collector VM and `telemetry.allowedEgress`
  in gate1 values (not done here: no gate1 changes in this ticket).

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/routes/site-tracing.db.test.ts` (view, sealed write-only headers,
  audit without values), `apps/web/components/admin/site/observability-page.test.tsx`.
- ac-2: `services/server/src/tracing/probe.test.ts` (ok, 401, 5xx, redirect, refused, address,
  DNS/TLS/timeout classification; no header echo); route test for `POST /test`.
- ac-3: `packages/telemetry/src/controller.test.ts` (switch endpoint/headers, off stops export),
  `remote.test.ts` (proxies follow the server), `services/server/src/tracing/runtime.ts` 30 s sync;
  `routes/internal-telemetry.test.ts`.
- ac-4: `tracing/update.test.ts` (lock, allowed list, Helm endpoint exempt),
  `packages/telemetry/src/collector-egress.test.ts` (rebinding), `charts/kaiju/tests/telemetry.test.ts`.
- ac-5: tests above; docs `docs/tracing.md#site-console`, guide `admin/site-admin.md#observability`,
  `whats-new.md`, `install.md` upgrade note, `backup-restore.md` Secret row. gate1 check open.
