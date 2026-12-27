# KOBE-990: MCP-1 spike: MCP 2026-07-28 compatibility

- **Status:** merged (PR #955); earlier: in review (research only; no product code, no guide change)
- **Branch / worktree:** `kobe-990` in `../Kobe-wt990`
- **Depends on:** nothing. MCP-2..6 (KOBE-983, 985, 986, 987, 988) depend on its outcome.
- **Docs:** no guide change: nothing a member, admin or agent sees changes. **release-note: none**
  (research ledger only).

Sources: blog post 2026-07-28; spec pages `modelcontextprotocol.io/specification/2026-07-28/`
(changelog, basic/index, versioning, transports/streamable-http, patterns/mrtr, server/discover,
server/utilities/caching, server/tools, authorization + client-registration); extensions
tasks/skills overview; TypeScript SDK `@modelcontextprotocol/client` 2.5.0 (npm, 2026-12-08);
`@earendil-works/pi-mcp` 1.6.1 (npm). Not read: stdio, the full schema page, and the extensions
overview (404).

## What 2026-07-28 changes (the parts that touch Kaiju)

- **No handshake, no session.** `initialize`, `notifications/initialized`, `ping`,
  `Mcp-Session-Id`, the GET stream and `Last-Event-ID` resumability are all removed. Every request
  carries `_meta["io.modelcontextprotocol/protocolVersion"]` and
  `_meta["io.modelcontextprotocol/clientCapabilities"]` (both required; `clientInfo` SHOULD).
  Servers MUST implement `server/discover` (supportedVersions, capabilities, ttlMs, cacheScope).
- **Headers.** Every POST MUST carry `MCP-Protocol-Version`, equal to the `_meta` version, and
  `Mcp-Method`. `tools/call`, `resources/read` and `prompts/get` MUST also carry `Mcp-Name`
  (non-ASCII values use `=?base64?…?=`). On any header/body mismatch the server answers 400 with
  `-32020` HeaderMismatch. `x-mcp-header` on a tool input property makes the client copy that
  argument into an `Mcp-Param-{Name}` header. Clients MUST support it and MUST drop tools whose
  annotation is invalid.
- **Errors.** `-32022` UnsupportedProtocolVersion (`data.supported`, `data.requested`), `-32021`
  MissingRequiredClientCapability, -32602 for missing `_meta`. Resource not found moves to -32602.
- **Results** carry `resultType`: `complete` (assumed when missing), `input_required`, or `task`.
  List results and `resources/read` carry `ttlMs` + `cacheScope`.
- **Server-to-client requests** (elicitation, sampling, roots) are replaced by multi round-trip
  requests (MRTR), allowed only on `tools/call`, `prompts/get` and `resources/read`. The server
  answers `input_required` with `inputRequests` and/or an opaque `requestState`. The client
  retries with a new id, `inputResponses` and the echoed `requestState`. On HTTP, cancelling means
  closing the stream: no `notifications/cancelled`. Progress still arrives on the request's own
  SSE stream.
- **Extensions:** `capabilities.extensions` maps an extension id to its settings.
  - Tasks are now `io.modelcontextprotocol/tasks` (`tasks/get`, `tasks/update`, `tasks/cancel`;
    `tasks/result` and `tasks/list` are gone).
  - Skills: `io.modelcontextprotocol/skills`.
  - MCP Apps: `io.modelcontextprotocol/ui`.
- **Deprecated** (≥12 months): roots, sampling, logging (`logging/setLevel` removed; log level
  goes per request in `_meta`). HTTP+SSE transport deprecated.
- **Auth:**
  - Registration order is pre-registered, then CIMD, then DCR. DCR is deprecated and needs
    `application_type`.
  - RFC 8707 `resource` is a MUST on both the authorize and token requests.
  - RFC 9207 `iss`: compare it when present; reject a missing one only if
    `authorization_response_iss_parameter_supported` is set.
  - Credentials are keyed by issuer.
  - A 403 `insufficient_scope` means re-authorise with the union of old and challenged scopes.
- **Compatibility (versioning.md, streamable-http "Backward Compatibility"):**
  - A modern-only client cannot reach a legacy server.
  - A dual-era client sends a modern request first. On a 400 with a recognised modern error it
    retries with a supported version. On an empty or unrecognised body it falls back to
    `initialize`. It caches the era per origin.
  - A modern-only server answers `initialize` with an error that names its versions.

## Findings

### 1. Proxy as client (upstreams): a 2026-07-28-only server breaks everything today

`upstream-session.ts` always runs `initialize` → `initialized` → request → `DELETE`, and treats
any non-200 as `http_error` (`UPSTREAM_PROTOCOL_VERSIONS` = 2025-11-25, 06-18, 03-26).

The spike harness (below) ran the real proxy client (`services/mcp-proxy/dist`, same source as
origin/main) against three fake upstreams:

| upstream                            | today: probe / call         | prototype dual-stack                         |
| ----------------------------------- | --------------------------- | -------------------------------------------- |
| modern-only (2026-07-28)            | `http_error` / `http_error` | modern, 1 request                            |
| legacy stateful (1.x SDK behaviour) | ok / ok (4 HTTP requests)   | 400 unrecognised → `initialize` fallback, ok |
| dual-era                            | ok via legacy               | modern, 1 request                            |

- **A modern-only connector cannot be pinned.** The probe fails, so it never gets past
  registration. If a pinned upstream drops legacy support, every call fails with the misleading
  "The connector's server answered with an error."
- **Existing upstreams keep working** as long as they speak 2025-era: nothing on them changes.
- **Catalyst:** an unauthenticated modern request gets a plain-text `401`
  (`WWW-Authenticate: Bearer realm="catalyst"`), so its era cannot be learnt without a
  credential. The fallback must treat 401/403 as an auth wall, never as an era verdict; SDK 2.5
  does the same. Catalyst speaks 2025-11-25 today (it is pinned and working), so it would take the
  legacy path.
- **Response parsing** keeps working: the modern fields `resultType`, `ttlMs`, `cacheScope` and
  `_meta.serverInfo` are ignored.
- **Unsupported results are not refused today.** A modern server answering `input_required` or
  `task` to a client that declared neither must not happen, but if it did, the proxy would
  forward a result with no content as if it had succeeded. The new client must refuse those
  result types unless it declared support.
- **Performance:** the modern path is 1 HTTP request per call instead of 4.

### 2. Proxy as server (Pi): nothing breaks now

pi-mcp 1.6.1 has `LATEST_PROTOCOL_VERSION = "2025-11-25"`, does the `initialize` handshake, and
sends `Mcp-Session-Id` and `MCP-Protocol-Version`. Its only 2026 change is accepting
non-object `structuredContent`.

`mcp.ts` (`SUPPORTED_PROTOCOL_VERSIONS`) already serves exactly that, so no change is needed
while Pi stays on 2025-era. Two later risks:

- **Rejection is not modern-shaped.** A modern-shaped request from a future Pi gets
  `400 -32600 "Unsupported protocol version"`. A dual-era Pi reads that as "unrecognised" and
  falls back, so it works, but returning `-32022` with `data.supported` would be the cleaner
  answer.
- **Token rotation would need a new design.** It relies on the session: an expired token on a
  live `Mcp-Session-Id` gets a 404 (`auth.ts`, `pi-mcp-config.ts:20-26`). A modern-era Pi has no
  session.

### 3. Version negotiation and fallback (recommended design)

- **Probe:** send a modern `server/discover` (or `tools/list`) with all headers and `_meta`.
  - 200: modern.
  - 400 with `-32022`: pick the newest shared version from `data.supported`. If only 2025
    versions are shared, go legacy.
  - 400 with another modern code (`-32020`, `-32021`, `-32602`): protocol error, no fallback.
  - 400 with an empty or unrecognised body: legacy `initialize`.
  - 401/403: `auth_required`, no verdict.
  - 5xx or network failure: no verdict.
- **Store the result.** Save the negotiated version per connector with the pinned snapshot. Calls
  use the stored era, so they cost no extra round trip.
- **Re-check on mismatch.** A modern call answered with an unrecognised 400, or a legacy
  `initialize` answered with `-32022`, triggers one in-call fallback and flags the connector for
  re-probe.
- **Per-pod cache.** Keep an in-memory per-origin cache as a backstop for the app-call path.
- **Implementation:** extend the hand-rolled client, not adopt the SDK. The SDK 2.5 client does
  the same negotiation (`server/discover` probe, a `pin` mode, auth walls never give a verdict),
  but it would bypass what the proxy relies on: the rebinding-safe dispatcher and address policy,
  the response caps, no redirects, and canonical-bytes forwarding. Use `@modelcontextprotocol/server`
  2.5 (Apache-2.0; `client`/`core` 2.3.1 already ship in apps/web) as a test oracle for a real
  modern and dual-era server.

### 4. Pinning and drift

`toolHash` (`services/server/src/connectors/pin.ts:109`) hashes picked fields: name,
description, inputSchema, ui, and annotations reduced to title and the four hints. Template
hashes take only `_meta.ui`.

- **No spurious drift** from the new result-level fields (`ttlMs`, `cacheScope`, `resultType`,
  `_meta`), new per-tool keys, or other `_meta` keys.
- **`x-mcp-header` inside `inputSchema` does cause drift.** A server that adopts it shows drift
  once per tool and needs re-approval. That is arguably correct: argument values then travel in
  HTTP headers.
- **New pin-time check needed:** tools with an invalid `x-mcp-header` must be dropped (spec MUST).
- **Era change:** a change of negotiated version or era on refresh is not tool drift, so it
  should be audited but not held for re-approval (decision below).
- **`ttlMs`** could serve as a hint for the refresh cadence. It is not needed.

### 5. OAuth (services/server/src/connectors/oauth)

Already in line with 2026-07-28:

- RFC 9728 protected-resource metadata, with the `resource` match checked
- RFC 8414 / OIDC metadata
- PKCE S256
- CIMD first when the AS advertises it and Kaiju is on https
- `resource` on authorize, token and refresh
- `iss` checked the way the spec words it (`flow.ts:189`)

Gaps:

- **DCR fallback is still live** (`client.ts:64-89`). It is deprecated but still allowed; it
  should send `application_type: "web"`.
- **Discovery probe sends no MCP headers.** `discovery.ts:76` POSTs `{}` without `Mcp-Method` or
  `MCP-Protocol-Version`, so a strict modern server may answer 400 HeaderMismatch before the 401
  carrying `resource_metadata`. The well-known fallback covers most servers, but not one that
  only advertises protected-resource metadata through the header.
- **No step-up.** A 403 is only shown to the member (`mcp.ts:60`); no one parses
  `insufficient_scope`, so a grant is never re-authorised with the union of scopes.
- **Issuer keying.** Grants are stored per connector and should be bound to the issuer they came
  from. Re-discovery that finds a different AS must not reuse them (to verify in the build).

### 6. Headers, egress and network policy

- **No network change.** mcp-proxy reaches upstreams directly: the NetworkPolicy is L4,
  `allowedPorts: [443]`, with no egress-proxy and no header allowlist on that path. The new
  headers pass untouched. Session DELETEs disappear on the modern path (they are sent only when a
  session id exists).
- **`Mcp-Name` and `Mcp-Param-*` values** must come from the pinned tool name and the decided
  canonical arguments, never re-read from the sandbox's raw request. They must be validated (no
  control characters; base64 sentinel for non-ASCII) and never logged or put on spans (the
  current span rules already exclude headers).
- **Intermediaries in front of an upstream** (gateways or WAFs that strip unknown headers) are
  the upstream operator's problem. When they cause a failure it shows up as `-32020`, which needs
  its own clear member message.

### 7. Deprecated features

- Roots, sampling and logging: the proxy declares no client capabilities, so there is no impact;
  do not build them.
- `ping` to upstreams: the proxy never sends it.
- Pi's `ping` to the proxy is still answered (legacy era).

## Recommendation

1. **Build a dual-era upstream client in mcp-proxy** (extend `upstream-session.ts`). Modern first
   at probe time, store the era per connector, legacy `initialize` fallback, auth walls give no
   verdict. Do this before MCP-2..6, which all use extension or MRTR mechanics that exist only in
   the modern era or differ between eras.
2. **Keep the Pi-facing server on 2025-era** until pi-mcp moves; then plan the token-rotation
   change.
3. **Build the MCP lane modern-first:** MRTR for elicitation, the Tasks extension for tasks.
   Legacy-era equivalents only where Chris wants them (decisions below).

## Proposed follow-up build tickets (not filed)

- **MCP-1a: Dual-era upstream client.** Add modern request shape to `upstream-session.ts`:
  `_meta` version/capabilities/clientInfo, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` (with
  the base64 sentinel), no session or DELETE. Add the era detection of §3, `-32022` retry,
  refusal of undeclared `input_required`/`task`, and clear member messages for `-32020/-32021/-32022`.
  Tests against the SDK 2.5 server in modern, legacy and dual modes.
- **MCP-1b: Per-connector protocol version.** The probe records the negotiated era and version in
  the pinned snapshot; calls and app calls use it; mismatch triggers re-probe. Audit
  `connector.protocol_changed`. Show it in admin connector details (guide connectors page +
  release note).
- **MCP-1c: `x-mcp-header` support.** Validate at pin time and drop invalid tools. Forward
  `Mcp-Param-*` from the canonical arguments. Show admins which arguments travel as headers.
  Expect one drift per adopting tool.
- **MCP-1d: OAuth alignment.** Make the discovery probe a well-formed modern request (and keep
  the legacy fallback). Send `application_type` on DCR. Handle 403 `insufficient_scope` as
  "reconnect with more permissions" using the union of scopes. Bind grants to the issuer.
- **MCP-1e (later, when pi-mcp moves): modern-era Pi endpoint.** Answer modern requests with
  `-32022` + `data.supported` now (small). Later, serve `server/discover` + `_meta` and redesign
  token-expiry recovery without `Mcp-Session-Id`.

## Suggested adjustments to MCP-2..6

- **MCP-2 (KOBE-983, Skills):**
  - Depends on MCP-1a.
  - Declare `io.modelcontextprotocol/skills` in `clientCapabilities.extensions` (modern era).
  - Check whether legacy servers that ship skills declare the extension in `initialize`
    capabilities (one SDK note says the extension works on both).
  - `skills/list`/`skills/get`; `resources/read` limited to `skill://`, with `Mcp-Name` = uri;
    the server must also declare `resources`. Take `directoryRead` into account.
- **MCP-3 (KOBE-985, progress + cancellation):**
  - Progress arrives as notifications on the response's SSE stream in both eras.
    `readSse` drops them today, so the proxy needs a channel that streams them to the server.
  - Cancel = abort the HTTP request in the modern era (no `notifications/cancelled`).
  - Legacy era: send `notifications/cancelled` in-session before the DELETE.
- **MCP-4 (KOBE-986, elicitation):**
  - Rebuild around MRTR. A `tools/call` answered `input_required` parks the call; the server
    shows the card; the retry is a new `tools/call` with `inputResponses` + the echoed
    `requestState`. `requestState` stays server-side, never in the sandbox.
  - The signed approval covers (run, tool call, canonical input). Decide whether the retry
    re-uses the decision or is re-decided.
  - `elicitationId` and the completion notification are gone, so URL mode changes.
  - Legacy SSE elicitation needs the session held open for the whole call (decision below).
- **MCP-5 (KOBE-987, Tasks):**
  - Build to the extension only: `resultType: "task"` with `taskId`, `ttlMs`, `pollIntervalMs`;
    `tasks/get`, `tasks/update`, `tasks/cancel`.
  - The `input_required` status ties to MCP-4.
  - No 2025-11-25 core tasks (`tasks/result`, `tasks/list`).
- **MCP-6 (KOBE-988, prompts):**
  - `prompts/list` carries `ttlMs`/`cacheScope` (pinning as for tools).
  - `prompts/get` needs `Mcp-Name` and may answer `input_required` (reuse MCP-4).
  - `completion/complete` is unchanged.
- **Order:** MCP-1a → 1b → (1c, 1d in parallel) → MCP-2 → 3 → 4 → 5 → 6.

## Open decisions for Chris (one per line)

- D-1: Extend the hand-rolled upstream client for both eras (recommended), or move mcp-proxy onto `@modelcontextprotocol/client` 2.5?
- D-2: When refresh finds a changed protocol era or version without tool changes: audit only (recommended), or hold for re-approval like drift?
- D-3: Tools that use `x-mcp-header` (argument values sent as HTTP headers): allow after the usual re-approval (recommended), or hide them from agents?
- D-4: Keep Dynamic Client Registration as a deprecated fallback after CIMD (recommended), or go CIMD/pre-registration only?
- D-5: Elicitation (MCP-4): modern MRTR only (recommended), or also legacy SSE elicitation for 2025-era servers?
- D-6: Tasks (MCP-5): extension (modern era) only (recommended), or also 2025-11-25 core tasks?
- D-7: Insert MCP-1a/1b ahead of MCP-2 in the lane (recommended), or run MCP-2 on the legacy era first?

## Evidence

- **Harness** (scratch only, not committed): a Node script imports `services/mcp-proxy/dist/upstream.js`
  (`createUpstreamClient`) and `withTestLoopback`, starts modern-only, legacy-stateful and
  dual-era fake upstreams built to the spec rules above, and runs `listTools`/`callTool` plus a
  20-line prototype dual-stack step. Results are in the §1 table.
  - Wire log: today's client sends `initialize` without `Mcp-Method` to the modern server and
    gets 400.
  - The prototype sends `tools/list` with `Mcp-Method: tools/list`,
    `MCP-Protocol-Version: 2026-07-28` and gets 200 with `ttlMs: 60000`. Against the legacy server
    it gets a 400 with body -32000, falls back to `initialize`, and succeeds.
- **Catalyst:** an unauthenticated modern `server/discover` POST got `HTTP/2 401`,
  `text/plain`, `WWW-Authenticate: Bearer realm="catalyst"`.
- **Versions:**
  - pi-mcp 1.6.1 `dist/protocol/types.js:1`: `LATEST_PROTOCOL_VERSION = "2025-11-25"`.
  - SDK client 2.5.0: `FIRST_MODERN_PROTOCOL_VERSION = "2026-07-28"`, `server/discover` era
    probe.
  - apps/web ships client/core 2.3.1 (2026 schemas present; LATEST still 2025-11-25).
- **Code references:** `services/mcp-proxy/src/upstream-session.ts`, `mcp.ts:41,146-180`,
  `services/server/src/connectors/pin.ts:109`, `connectors/oauth/{discovery,client,flow}.ts`,
  `charts/kaiju/templates/mcp-proxy-networkpolicy.yaml`,
  `services/sandbox-agent/src/mcp/pi-mcp-config.ts`.
- **Hadron:** KOBE-990 moved backlog → ready → claimed (in_progress) by the coordinator's
  instruction, because Hadron only lets agents claim ready tickets.
