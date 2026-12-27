# KOBE-859: OpenTelemetry JS SDK 2.x -> 3.x and exporter-trace-otlp-http 0.223 -> 0.301

- **Status:** merged (PR #771)
- **Branch / worktree:** `group-177-kobe-859-otel3` in `../Kobe-g177`
- **Replaces:** Dependabot PRs #551 (`@opentelemetry/core` 2.12.0 -> 3.1.1) and #637
  (`@opentelemetry/exporter-trace-otlp-http` 0.223.0 -> 0.301.2); close both once this lands.
- **Migrations / endpoints:** none.

## What moved

Only `packages/telemetry` depends on OpenTelemetry directly (used by server/scheduler, mcp-proxy,
egress-proxy and model-gateway). All of its `@opentelemetry/*` packages are now one generation:

| Package                                                   | Before         | After                                                          |
| --------------------------------------------------------- | -------------- | -------------------------------------------------------------- |
| `@opentelemetry/api`                                      | ^1.9.0 (1.9.1) | ~1.10.0 (1.10.0; core 3.x needs `>=1.10.0 <1.11.0`; review L2) |
| `@opentelemetry/core`, `resources`, `context-async-hooks` | ^2.0.0         | ^3.1.1                                                         |
| `@opentelemetry/sdk-metrics`                              | 2.12.0         | 3.1.1                                                          |
| `@opentelemetry/sdk-trace-base`, `sdk-trace-node`         | ^2.0.0         | removed upstream -> `@opentelemetry/sdk-trace` ^3.1.1          |
| `@opentelemetry/exporter-trace-otlp-http`                 | ^0.223.0       | 0.301.2                                                        |
| `@opentelemetry/exporter-prometheus`                      | 0.223.0        | 0.301.2                                                        |
| `@opentelemetry/semantic-conventions`                     | ^1.30.0        | dropped: never imported (still installed transitively, 1.43.0) |

`pnpm why` afterwards: Kaiju's services get exactly one copy of each 3.x package. The other
copies in the lockfile are not ours to move: `assistant-cloud` (pulled by `@assistant-ui/react`,
web only, unused by Kaiju) brings its own 2.x/0.200 trace exporter stack, which needs
`@opentelemetry/api <1.10`, so `api@1.9.1` stays for it; drizzle-orm, better-auth, next and vitest
take `api` as an optional peer and pnpm resolved them to that 1.9.1, so it ships in the web image
(Next.js loads it) and better-auth's copy loads in the server. Not forced: an override would break
assistant-cloud's peer range. A 1.9 API reading the global tracer provider registered by the 1.10
API is accepted (same major, newer minor), exactly as before; that is how better-auth's own spans
reached the exporter (review M1, below).

## ac-1 Breaking changes and what Kaiju changed

From the upstream 3.0.0 / 3.1.x changelog, the experimental 0.300.0 / 0.301.x changelog and
`doc/3.x/migration-guide.md`:

1. **`@opentelemetry/sdk-trace-base` and `@opentelemetry/sdk-trace-node` removed**, replaced by
   `@opentelemetry/sdk-trace`. Changed every import in `packages/telemetry/src` (`init.ts`,
   `content.ts`, `relay.ts`, `run-trace.ts`, `index.ts` re-export of `InMemorySpanExporter`,
   four tests). `RandomIdGenerator`, `IdGenerator`, `ReadableSpan`, `SpanExporter` and
   `InMemorySpanExporter` kept their names.
2. **`NodeTracerProvider` gone (`BasicTracerProvider` -> `TracerProvider`)**, and its
   `register()` with it. `init.ts` builds a `TracerProvider`; it already registered the
   `AsyncLocalStorageContextManager`, the W3C propagator and the provider by hand, as the guide
   now recommends, so nothing else changed.
3. **`SimpleSpanProcessor` / `BatchSpanProcessor` take an options object**
   (`new BatchSpanProcessor({ exporter })`). Updated in `init.ts`.
4. **The provider and the batch processor read no `OTEL_*` variables any more**
   (`OTEL_TRACES_SAMPLER[_ARG]`, `OTEL_BSP_*`, `OTEL_SPAN_*_LIMIT`, `OTEL_ATTRIBUTE_*_LIMIT`).
   Kaiju never set or documented them (its configuration is `KAIJU_OTEL_*` and the chart's
   `telemetry.*`); defaults are unchanged (parent-based always-on sampler, 512/5 s/2048 batches).
   Documented in `docs/tracing.md` for anyone who set them through extra env. The OTLP exporter
   still reads `OTEL_EXPORTER_OTLP_*`, but Kaiju passes URL and headers explicitly as before.
5. **Complex attribute values (API 1.10, OTEP 4485): spans now accept objects, maps, `null` and
   mixed arrays** where 2.x silently dropped them, and `Attributes` values are typed `unknown`.
   Kaiju's metadata-only rule relied on that drop as a backstop, so `ContentGuardExporter`
   (`content.ts` `filterAttributes`, applied to own and relayed spans) now drops any value that is
   not a primitive or a homogeneous primitive array (`isSimpleAttributeValue` from core), under
   every key. New test in `spans.test.ts`; it fails without the guard. Metric attributes are
   unaffected (the registry only ever passes string labels).
6. **Minimum Node.js `>=22.15.0`** for every package but `api`/`semantic-conventions`. The
   services run Node 24 (`engines >=24`, `services/Dockerfile`); the sandbox image (Node 22) does
   not ship `@kaiju/telemetry`. Nothing to change.
7. **Dual CJS/ESM builds with an `exports` map; deep imports and `<pkg>/package.json` no longer
   resolve.** Kaiju imports package roots only. Nothing to change.
8. **`exporter-prometheus`: binds `localhost` by default and no longer reads
   `OTEL_EXPORTER_PROMETHEUS_HOST/PORT`.** The KOBE-854 registry constructs it with
   `preventServerStart: true` and serves `/metrics` from its own listener, so neither applies;
   the `PrometheusSerializer` constructor is unchanged. Metrics suites green unchanged.
9. **`core`: `getTimeOrigin`, `otperformance`, `_globalThis`, `unrefTimer` removed; `sdk-trace`:
   `forceFlushTimeoutMillis` removed; `context-async-hooks`: `AsyncHooksContextManager` removed;
   `api-logs` folded into `api`; jaeger propagator/exporter, opentracing/opencensus shims removed;
   sdk-node and instrumentation API changes; `OTLPExporterNodeConfigBase` moved.** None used by
   Kaiju (grep). Nothing to change.

## Review fixes (`~/.kobe-coord/review-2026-11-20/review-g177.md`)

- **M1 (older than the bump): exception events and status messages bypassed the content guard.**
  better-auth 1.7 traces every endpoint and adapter call by default and, on an error, records the
  exception and sets the status message to `err.message`; a failed drizzle query's message is
  `Failed query: <sql>\nparams: <values>` (emails, session tokens), exported with capture off.
  Fixed twice: `ContentGuardExporter` now also filters event and link attributes, and with capture
  off replaces `exception.message` / `exception.stacktrace` and the status message with
  `[redacted]`, keeping `exception.type` (capture on: kept, truncated to 4096); and `createAuth()`
  passes `experimental: { instrumentation: { enabled: false } }`, since better-auth's spans were
  never in the documented span set. Tests: `content.test.ts` reproduces the failed-query span
  (fails on the old guard), `auth/auth-no-tracing.test.ts` pins the better-auth switch (fails
  without it). `auth.db.test.ts` still green.
- **L1: `api` 1.9.1 listed dev-only though it ships.** The inventory's production walk skipped
  every peer; it now follows a peer that no importer provides (pnpm resolved it for that package,
  so it is linked next to it), with a fixture test in `lockfile.test.ts`. `api` 1.9.1 is now
  shipped by web and the services. Conservative side effect: other such peers are now listed as
  shipped too (assistant-cloud's optional 2.x OpenTelemetry stack and protobufjs for web, `kysely`,
  `react`/`react-dom` 19.3.0 for the server through better-auth's peers, `@types/node` and
  `undici-types` for web). The lockfile cannot see Next.js file tracing or which optional peers a
  package really loads, so the walk over-reports rather than miss a shipped package. All
  permissive; `NOTICE` unchanged.
- **L2:** `@opentelemetry/api` pinned `~1.10.0`, moving with the SDK.
- **L3:** `docs/tracing.md` now names the default sampler as parent-based always-on, says the OTLP
  exporter still reads `OTEL_EXPORTER_OTLP_*` (configured headers win), and describes the
  exception/status redaction and that better-auth spans are off.
- **L4:** `content.test.ts` adds `Uint8Array`/`Buffer`, `null` and nested arrays, a relayed span
  with a structured value, event and link attributes, and string arrays under a content key, which
  `truncate()` now truncates element by element when capture is on.

## Tests

- New `packages/telemetry/src/init.test.ts`: the production path, no injected exporter. A local
  HTTP collector receives the OTLP/JSON batch from `BatchSpanProcessor` + `OTLPTraceExporter` on
  `TracerProvider`: path `/v1/traces`, configured headers, `service.name`, span name and
  attributes, no content; relayed spans arrive under `kaiju-sandbox-agent`; shutdown unregisters
  the global provider. (Before, only the injected `SimpleSpanProcessor` path was covered.)
- New complex-attribute case in `spans.test.ts` (see 5).
- Metrics export (KOBE-854) was already exercised end to end (`metrics/registry.test.ts`,
  `server.test.ts`, `catalog.test.ts`): green without changes.
- Ran: build, typecheck and lint of `@kaiju/telemetry` and every dependent; tests of
  `@kaiju/telemetry`, server, mcp-proxy, egress-proxy, model-gateway (unit suites);
  `pnpm license:check`.

## Licences

`pnpm licenses:update`: in `THIRD_PARTY_LICENSES.md` the services' rows moved to the 3.x / 0.301
versions (`sdk-trace` 3.1.1 replaces `sdk-trace-base`/`-node`, `api-logs` is gone, `sdk-logs` is
3.1.1). After review L1, `api` 1.9.1 and assistant-cloud's 2.x copies are listed as shipped (see
above). All Apache-2.0; `NOTICE` unchanged; no new licence family.
No image's Python/npm package list changed, so no image inventory or image test applies (ac-2).

## Doc evaluation (ac-3)

- `docs/guide/`: no change. Nothing a member, admin or in-sandbox agent sees or can do changed;
  span names, attributes, metric names, `KAIJU_OTEL_*` variables and chart values are the same,
  and the sandbox image's Python/npm environment is untouched (the agents' Python environment
  pages stay accurate).
- `docs/install.md`: no change (no new value or variable).
- `docs/tracing.md` (operator doc): added a paragraph on configuration (the SDK's own
  sampler/batch/limit variables are ignored since 3.x, the default sampler and batch values, the
  exporter's `OTEL_EXPORTER_OTLP_*` variables) and that structured attribute values are dropped;
  "What a span holds" now describes exception and status-message redaction and that better-auth
  spans are off. The guide needs nothing: members and agents see no tracing.
