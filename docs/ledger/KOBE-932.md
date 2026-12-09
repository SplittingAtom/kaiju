# KOBE-932: Scheduler exports no traces when tracing is set in the Site console

- **Status:** in review (PR #888)
- **Branch / worktree:** `kobe-932-scheduler-tracing` in `../Kaiju-wt932`
- **Depends on:** KOBE-643 (PR #852)

## Plan

The scheduler follows the setting the way the MCP proxy and the model gateway do: it asks the
server's internal route `GET /internal/v1/telemetry/config` every 30 s with its own internal key
and applies the answer to the controller it already built. The envelope key stays with the API
server only.

## Decisions

- **Direct caller, not relay.** The scheduler already holds the Helm headers (`telemetry.headersSecret`
  in its env) and dials the collector itself; as a direct caller it gets the console's header
  values from the server, the same exposure as the MCP proxy and the gateway. Relay would make
  Helm-only tracing depend on the server's internal listener; direct keeps the Helm values in force
  at start and whenever the server cannot be reached.
- **Own key:** generated Secret `<release>-scheduler-internal` (`telemetry.schedulerInternalKeySecret`),
  held by the server (`KAIJU_SCHEDULER_INTERNAL_KEY`) and the scheduler (`KAIJU_OTEL_CONFIG_KEY`)
  only; offline renders require it like the other generated Secrets.
- **NetworkPolicy:** `kaiju-not-from-sandboxes` admits the scheduler's pods on the internal port
  8082; the test pins the exact caller list (mcp-proxy, egress-proxy, model-gateway, scheduler).
  The scheduler has no egress policy, so nothing else is needed to reach the server or a collector.
- **Fallback:** without `KAIJU_OTEL_CONFIG_URL`/`KEY` (not a chart install) the scheduler keeps the
  KOBE-643 database path (`schedulerTracing`).
- **Distinct caller keys (review hardening):** the server's config refuses to start when any two
  of `KAIJU_MCP_PROXY_INTERNAL_KEY`, `KAIJU_EGRESS_PROXY_INTERNAL_KEY` (git + relay),
  `KAIJU_MODEL_GATEWAY_INTERNAL_KEY`, `KAIJU_SCHEDULER_INTERNAL_KEY` are equal (names only in the
  error); a direct key equal to the relay key would give the relay caller the headers. The routes
  key is excluded (the server's own key towards the proxy, defaults to the MCP key). The chart's
  generated keys are separate `randAlphaNum 48` values, so they cannot collide in practice. Test:
  `core/config.test.ts` "refuses to start when two internal callers share a key".
- `@kaiju/telemetry` gains `followServerTelemetry(controller, env, options)`; `startTelemetry`
  uses it, behaviour unchanged. Neither logs the key or the answer (status only).

## Docs

- `docs/tracing.md`: scheduler note rewritten (follows the console via the server; key rotation;
  fallback), callers lists updated.
- `docs/guide/admin/site-admin.md` (Observability): the scheduler is listed among the services.
- `docs/install.md` upgrade note (new Secret, port 8082 for the scheduler); `docs/backup-restore.md`
  Secrets table and loops (test `backup-secrets` requires it).

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- **ac-1:** `services/server/src/tracing/scheduler-tracing.test.ts` "exports with the headers
  sealed in the Site console…": the scheduler path reads the server route (in-process), exports a
  `schedule.fire` span to a fake HTTP collector with the console's sealed header, service
  `kaiju-scheduler`.
- **ac-2:** same test: the scheduler is built with `envelope: undefined`; the log lines contain
  neither the header value nor the key. Chart test `telemetry.test.ts` asserts the scheduler's env
  has no envelope key and only server and scheduler hold `kaiju-scheduler-internal`.
- **ac-3:** `scheduler-tracing.test.ts` "follows a switch-off and a Helm lock" and "without the
  server's URL and key, keeps reading the database"; chart tests (all 37 files) pass;
  `docs/tracing.md` updated.
