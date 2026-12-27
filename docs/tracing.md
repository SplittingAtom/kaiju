# Tracing (OpenTelemetry)

Kaiju's server, scheduler, MCP proxy, egress proxy and model gateway export traces over OTLP/HTTP.
Tracing is off unless an endpoint is set, and then registers nothing, so it costs nothing.

```yaml
telemetry:
  endpoint: http://otel-collector.observability:4318 # base URL; /v1/traces is appended
  headersSecret: otel-auth # optional Secret, key `headers` = name=value,name=value
  captureContent: false # site-level opt-in, see below
```

The MCP proxy and the gateway restrict egress by NetworkPolicy: add an in-cluster collector to
`mcpProxy.networkPolicy.extraEgress` and `modelGateway.networkPolicy.extraEgress`. The egress
proxy never dials a collector (since KOBE-643): it carries sandboxes' internet traffic, so its
policy admits no collector, it holds neither the endpoint nor the headers, and it sends its spans
to the server's internal port, which forwards them to the collector in force (below).

These values are the initial setting: a Site admin can change it in the Site console (below).

## Site console

Site console → **System** → **Observability** (KOBE-643) sets the endpoint, the auth headers,
**Capture content** and whether traces are exported, and has **Test connection**. Site Owners and
Admins only. A save applies to the server, the scheduler, the MCP proxy, the egress proxy and the
model gateway within a minute, without a restart: each server replica re-reads the setting every
30 s (the one that saved applies it at once), and the proxies, the gateway and the scheduler ask
the server's internal listener every 30 s with their own internal key. Turning tracing off flushes what is
queued and stops exporting within that minute. Every save is audited as `site.tracing.updated`
(on/off, `capture`, the collector's host and port, whether the headers were set, cleared or kept
and their names; never a header value).

```yaml
telemetry:
  endpoint: "" # the initial setting, as above
  headersSecret: ""
  captureContent: false
  locked: false # true: these values stay in force; the page is read-only
  allowedEgress: # where the console may point; NetworkPolicy rules are rendered from it
    - cidr: 192.0.2.40/32
      ports: [4318]
  gatewayInternalKeySecret: "" # the model gateway's key for the setting; generated when empty
```

- **Before the first save** the page shows the Helm values (source "Helm values"). The first save
  stores the whole setting in `site_settings` (key `tracing`); from then on it is in force, and a
  later change to `telemetry.*` does not override it unless `telemetry.locked` is true.
- **Auth headers** are write-only: entered as `name=value`, one per line, sealed with the site
  envelope key (`envelope.keySecret`) and never returned (the page shows their names). They
  belong to their endpoint: changing the endpoint without entering headers drops them (Helm's
  headers apply only to Helm's endpoint). If the envelope key is replaced, the stored headers can
  no longer be opened and tracing stays off until they are entered again (the server logs it at
  start, with the other sealed values).
- **Allowed destinations.** An endpoint other than `telemetry.endpoint` must resolve, every
  address, to a CIDR in `telemetry.allowedEgress` on a listed port; the server refuses anything
  else with a message naming the value, and loopback, link-local and metadata addresses never
  pass. Every exporter (and Test connection) connects only to an address it checked at connect
  time, so a name that later resolves elsewhere (DNS rebinding) is refused. Each entry also
  renders a NetworkPolicy egress rule for the server (when `server.networkPolicy.restrictEgress`
  is on), the MCP proxy and the model gateway (never the egress proxy, which relays), so the console never chooses a
  destination the cluster blocks. A public hosted backend with changing addresses can be listed
  as `0.0.0.0/0` on port 443. In-cluster collectors are reached by Service name and pod
  selectors, which a CIDR cannot express: set them as `telemetry.endpoint` with the components'
  `extraEgress`, as before.
- **Test connection** sends one span (`kaiju.connection_test`, service `kaiju-connection-test`)
  to `<endpoint>/v1/traces` with the headers typed in the form, or with the stored headers when
  testing the stored endpoint, and reports success or what failed (credentials refused, an HTTP
  status, a redirect, which is never followed, DNS, connection refused, TLS, timeout, an address
  outside the allowed list). It never shows a header or the collector's answer. Up to 10 tests a
  minute per admin.
- **The egress proxy relays.** Its spans go to `POST /internal/v1/telemetry/relay/v1/traces` on
  the server's internal port (its own internal key; OTLP JSON or protobuf, up to 4 MiB per
  export, 10 exports a second per server replica, burst 40); the server forwards each export to
  the collector in force with the collector's headers, inside `telemetry.allowedEgress` for a
  console endpoint, and drops it while tracing is off. The setting the egress proxy reads carries
  no header values, and `telemetry.allowedEgress` is never rendered into its NetworkPolicy.
- **The model gateway holds the collector's headers.** Sandboxes talk to the gateway directly,
  and the gateway now reaches the server's internal port with a key that returns the
  configuration in force, header values included. This is the same exposure as before the
  console setting: with `telemetry.headersSecret` the Helm headers were already in the gateway's
  environment. A compromised gateway could read them either way; sandboxes cannot (they hold no
  key, and the internal port admits only the proxies', the gateway's and the scheduler's pods). Choose collector
  credentials that can only write traces.
- **Rotating the model gateway's internal key** (`<release>-model-gateway-internal`, or your
  Secret named in `telemetry.gatewayInternalKeySecret`): delete the generated Secret (or put a new
  `key`, 32 characters or more, in yours) and `helm upgrade`, then restart the server and the
  model gateway (`kubectl rollout restart deployment/<release>-server
deployment/<release>-model-gateway`). Nothing is sealed with it; until both run with the new
  key, the gateway keeps the tracing configuration it last read.
- **The scheduler** holds no envelope key, so it cannot open the headers itself: like the MCP
  proxy and the gateway, it asks the server's internal listener every 30 s with its own key
  (`<release>-scheduler-internal`, or your Secret named in `telemetry.schedulerInternalKeySecret`;
  KOBE-932) and gets the configuration in force, header values included, then exports its spans
  (schedule fires) itself. Until the first answer, and while the server cannot be reached, it keeps
  the configuration it has (at start: the Helm values). A locked setting reaches it the same way.
  Rotate its key like the gateway's (above; restart the server and the scheduler). Each caller
  needs its own key: the server refuses to start when two of the MCP proxy's, the egress proxy's,
  the gateway's and the scheduler's keys are equal (the error names the variables, never a value).
  The keys the chart generates are independent random values. Without that
  key (not installed with the chart) it reads the setting from the database and follows it only
  while it uses the Helm endpoint with the Helm headers (or none). The scheduler has no egress
  NetworkPolicy of its own, so it reaches a collector in `telemetry.allowedEgress` without a rule.
- **Sandboxes** still hold no endpoint or credential: the setting reaches only the server, the
  MCP proxy, the gateway and the scheduler (the egress proxy gets it without headers), and the
  internal listener admits only the proxies', the gateway's and the scheduler's pods.

Configure the initial setting through these values (the `KAIJU_OTEL_*` variables). Since the move to the
OpenTelemetry JS SDK 3.x (KOBE-859) the services ignore the SDK's own sampler, batch and span-limit
variables (`OTEL_TRACES_SAMPLER`, `OTEL_BSP_*`, `OTEL_SPAN_*_LIMIT`, `OTEL_ATTRIBUTE_*_LIMIT`):
spans use the SDK default sampler (parent-based, always on: a span whose incoming parent is
unsampled is not sampled either) and the SDK's batch defaults (up to 512 spans every 5 s, a queue
of 2048). The OTLP exporter itself still reads the standard `OTEL_EXPORTER_OTLP_*` variables
(`_HEADERS`, `_TIMEOUT`, `_COMPRESSION`, the TLS certificate and key variables, and their
`_TRACES_` forms) if you set them on a pod; headers from `telemetry.headersSecret` win over
`OTEL_EXPORTER_OTLP_HEADERS`. Span, event and link attributes export only primitive values (and
arrays of one primitive type); any structured value is dropped before export.

## What a span holds

Metadata only: span names, opaque ids (`kaiju.team_id`, `kaiju.user_id`, `kaiju.thread_id`,
`kaiju.agent_id`, `kaiju.run_id`, `kaiju.sandbox_id`), durations, HTTP method, route template, status
code, byte sizes, token counts (`gen_ai.usage.*`), the model name, outcomes. Never message text,
prompts, tool input or output, headers, or URLs (HTTP spans record the route template, never the
raw path; the query string is content). Errors record the error type, never its message: with
capture off, a recorded exception keeps `exception.type` and its `exception.message` and
`exception.stacktrace` read `[redacted]`, as does a span status message, whichever library
recorded them. better-auth's own spans are turned off.

Spans: `<METHOD> <route>` for each HTTP listener, `sandbox.ws.upgrade`, `sandbox.command` (run
start, steer, stop, compaction), `mcp.tools/call`, `model_gateway.request` (GenAI attributes),
`egress.connection`, `server_call.<purpose>` (titles and follow-ups), `app_call.decide`, `app_call.credential`, `app_call.audit` and `app_call.proxy` (the steps of an app
call, children of the route's span; `mcp.upstream` is the proxy's share of `app_call.proxy`), the run root `kaiju.run`, and
the sandbox's `sandbox.run`, `sandbox.turn`, `sandbox.tool`, `sandbox.compaction` and
`sandbox.workspace_sync` (relayed, below). Tool spans carry the tool's name only as the server's
policy decision knows it (`unknown` otherwise) and the outcome; error codes are closed enums.
`mcp.tools/call` likewise names the tool only once the server resolved it to a pinned tool.

### Names after the rename to Kaiju

Since the release that renamed Kobe to Kaiju (KOBE-749), every Kaiju-specific span, attribute and
scope name starts with `kaiju.` instead of `kobe.` (`kaiju.run`, `kaiju.tool.name`,
`kaiju.team_id`, `kaiju.upstream.kind`, `kaiju.web_vital.*`, ...), tracers are named `kaiju`, and
services report `service.name` `kaiju-server`, `kaiju-scheduler`, `kaiju-mcp-proxy`,
`kaiju-egress-proxy`, `kaiju-model-gateway` and, for relayed sandbox spans, `kaiju-sandbox-agent`
(each was `kobe-*`). Update saved queries, dashboards and alert rules in your backend; traces
recorded before the upgrade keep the old names. While sandboxes still run an image from before the
upgrade, the server reads their `kobe.*` span attributes and exports them under the new names (for
one release). Standard names (`gen_ai.*`, `http.*`, `session.id`, `user.id`) did not change.

## Run traces and sessions

One run is one trace: its trace id is the run id's 32 hex digits and its root span `kaiju.run` has
the run id's low 64 bits as span id, so every component places spans in it without a lookup, and
Langfuse scores can name a run's trace from the run id. The server records the root when the run
ends (with `kaiju.trace.sandbox_spans_dropped` when sandbox spans were lost); its command spans for
the run (`run.start`, steer, stop) are children of the root and link to the request that caused
them. A compaction is its own run, so its own trace. Title and follow-up calls land in the trace of
the run that triggered them.

Every span of a run carries `session.id` = the thread id and `user.id` = the thread owner's user
id (an opaque uuid; never an email or a name), so Langfuse shows a conversation as one session.
The gateway takes both from the server's record of the run or from the server-call token, never
from the sandbox.

## Content capture

`telemetry.captureContent: true` (env `KAIJU_OTEL_CAPTURE_CONTENT=true`) adds `url.query`,
`kaiju.tool.input` / `kaiju.tool.output` (MCP calls and the sandbox's tool spans) and `gen_ai.prompt`
(the model request body),
each truncated to 4096 characters. The gate is enforced twice: call sites add content only through
`contentAttributes()`, and the exporter wrapper (`packages/telemetry/src/content.ts`) drops any
content-keyed attribute when capture is off, whatever a call site recorded. With capture on,
exception messages, stack traces and status messages are exported too, truncated the same way. Model responses are
not captured. Header values are never exported. With a Langfuse backend it also sends answer-rating comments with their
scores (below): Langfuse's operators can read them, and they outlive the thread's purge there.

## Answer ratings as scores

With a Langfuse endpoint (`…/api/public/otel`), a member's thumbs up or down on an answer
(KOBE-275) becomes a score on the run's trace: name `answer_feedback`, `BOOLEAN` (1 up, 0 down),
id = the rating's id (a change updates the score, clearing it deletes it), metadata = rating,
reason codes, team, thread, run, agent scope/id/version and model alias (ids and codes only, no
member id). The comment is sent only with `captureContent: true`. The server sends it to
Langfuse's public scores API with the exporter's own endpoint and headers, after the rating's
transaction commits, from one bounded queue per replica (changes to one rating coalesce; the worker
reads the current row, so replicas converge; a failed call is logged and dropped). Other backends
get no scores; the sandbox never sees the endpoint. A purged thread's ratings go from Postgres; the
scores stay in Langfuse under its own retention, like the trace.

## Propagation

W3C `traceparent` only (no baggage). Only the server's internal listener (behind its internal key)
joins a caller's trace. The public API does not: run trace ids are predictable, so joining would let
anyone who knows a run id write spans into that run's trace; every request starts its own trace.
Likewise **no listener a sandbox can reach joins a caller's trace** (the model
gateway, the MCP proxy, the egress proxy, the server's sandbox routes and WebSocket upgrade): run
trace ids are predictable, so a sandbox could otherwise write spans into any run's trace. The model
gateway opens `model_gateway.request` only after it attributed the call to a run (run token,
server-call token, or a leased advisory run id), in that run's trace; it uses an incoming
`traceparent` only for its parent span, and only when it names that very run's trace. Without an
attributed run the call starts a fresh trace. The MCP proxy passes its context to the server's
internal listener and the model gateway to Bifrost; nothing is sent to connector servers or the
internet.

## Sandbox spans

The sandbox holds no collector endpoint and no credential (the sandbox template has no
`KAIJU_OTEL_*` variable; tests assert it). When the server's tracing is on, `run.start` and
`thread.compact` carry a trace context to agents that announce the `trace_spans` capability. The
agent records spans from Pi's RPC events for those runs only and sends them as `trace.spans` frames
over its existing WebSocket; Pi's model calls carry the current run or turn span as `traceparent`
(the run span is in Pi's model file before the prompt goes out; a turn's span replaces it once the
agent has seen the turn start, so a call racing that update hangs under the run span instead).
With tracing off the server sends no trace context, and the agent records and sends nothing.

The server takes a frame only for a run leased to that connection (a run it never held closes the
connection as a lease violation; a late frame is dropped quietly), parses each span on its own,
remaps span ids with a keyed HMAC per run (so a sandbox can never produce or overwrite another
span's id), drops duplicates and cycles, clamps times to the run, stamps team, user, thread, run,
sandbox and the session itself, and strips content attributes when capture is off. Relayed spans
go through their own bounded export queue (service name `kaiju-sandbox-agent`), behind a per-replica
budget with a per-team share, so they never delay or evict the server's own spans; drops are
counted. Limits: 64 spans per frame, 10 frames per second per connection (counted on the decoded
frame type), 2048 spans per run, 512 buffered spans in the agent. A run's cap, seen-set and command
spans are kept per server replica, so a reconnect to the same replica keeps them; a run resumed on
another replica starts afresh there. The contract is `packages/protocol/src/sandbox-wire/trace-frames.ts`.

## Backends

- **Tempo**: point `endpoint` at an OpenTelemetry Collector (OTLP in, Tempo out), or at Tempo's
  OTLP/HTTP receiver (port 4318).
- **Langfuse**: `endpoint: https://<host>/api/public/otel` (in-cluster, the web Service on port
  3000 with the same path), `headersSecret` whose `headers` key is
  `Authorization=Basic <base64 of public-key:secret-key>`; enable `captureContent` to see prompts.
  Langfuse v4 stores spans in ClickHouse as events and has no traces list API: look at them in
  the UI. A self-hosted Langfuse is its own install (its own Postgres, ClickHouse, Valkey and S3),
  never part of this chart. If you use its chart's bundled SeaweedFS, set
  `global.seaweedfs.createClusterRole: false`: otherwise it grants pod create/delete in every
  namespace, including team sandbox namespaces.
- **Phoenix**: `endpoint: http://phoenix:6006` (OTLP/HTTP at `/v1/traces`), optional
  `Authorization=Bearer <key>` header.
