# @kaiju/protocol

Shared contracts between Kaiju's processes: types, zod schemas for everything that crosses a process
or network boundary, a few pure helpers that _define_ a format (canonical JSON, glob grammar, SSE
framing, state tables), and in-memory fakes for tests. No behaviour: implementations live in the
consuming services.

**Rule:** a published contract changes only in its own PR, never inside a feature PR
([docs/parallel-work.md](../../docs/parallel-work.md)). Additive, optional fields are still a
contract PR. Anything marked _SPECULATIVE_ in a doc comment is owned by the named ticket, which may
settle it in its contract PR.

| Contract              | Module                                                                                                        | Key exports                                                                                                                                                                                                                                                        | Consumers                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| Sandbox ↔ server wire | `src/sandbox-wire/` (`@kaiju/protocol/sandbox-wire`: `connection.ts`, `frames.ts` + `frames/`, `codec.ts`)    | frame schemas, `decodeSandboxFrame`, `decodeServerFrame`, `parseTranslatedPiEvent`, `piGetEntriesDataSchema`, `SANDBOX_CLOSE_CODES`                                                                                                                                | KOBE-23, KOBE-24, KOBE-36, KOBE-41, KOBE-62 |
| Session tokens        | `src/session-token.ts`                                                                                        | `SESSION_TOKEN_AUDIENCES`, `sessionTokenClaimsSchema`, `acceptsAudience`                                                                                                                                                                                           | KOBE-22, KOBE-24, KOBE-38, KOBE-40, KOBE-58 |
| Run tokens            | `src/run-token.ts` (sign/verify: `@kaiju/session-token`)                                                      | `CAPABILITY_RUN_TOKEN`, `RUN_TOKEN_HEADER`, `RUN_TOKEN_TYP`, `runTokenClaimsSchema`, `runTokenGrantSchema`                                                                                                                                                         | KOBE-117, KOBE-118, KOBE-521                |
| Server model calls    | `src/server-call.ts` (sign/verify: `@kaiju/session-token`)                                                    | `SERVER_CALL_TOKEN_HEADER`, `SERVER_CALL_TOKEN_TYP`, `serverCallClaimsSchema`, `serverCallRequestSchema`, `SERVER_CALL_LIMITS`                                                                                                                                     | KOBE-234, KOBE-219, KOBE-222, KOBE-521      |
| Run traces            | `src/tracing.ts`, `src/sandbox-wire/trace-frames.ts`                                                          | `runTraceId`, `runRootSpanId`, `traceparentSchema`, `CAPABILITY_TRACE_SPANS`, `traceSpansFrameSchema`, `wireTraceContextSchema`, `SANDBOX_SPAN_ATTRIBUTES`                                                                                                         | KOBE-274                                    |
| Kaiju Event Stream    | `src/events.ts`, `src/sse.ts`                                                                                 | `KAIJU_EVENT_TYPES`, `EVENT_PAYLOAD_SCHEMAS`, `kaijuEventSchema`, `formatSseEvent`, `resolveResumeCursor`, `decideStreamOpen`                                                                                                                                      | KOBE-31, KOBE-32, KOBE-55, KOBE-30          |
| Run orchestrator      | `src/runs.ts`, `src/run-orchestrator.ts`                                                                      | `RUN_STATUSES`, `RUN_TRANSITIONS`, `canTransition`, `ThreadStatus`, `nextThreadStatus`, `queueMayAdvance`, `checkRetry`, `RunOrchestrator`                                                                                                                         | KOBE-30, KOBE-26, KOBE-42, KOBE-64, KOBE-10 |
| Policy decision       | `src/policy.ts`, `src/tools.ts`, `src/glob.ts`                                                                | `policyInputSchema`, `policyDecisionSchema`, `PolicyEngine`, `BUILTIN_TOOLS`, `ToolRegistry`, `matchGlob`, `argPatternSchema`, `matchesArgPattern`                                                                                                                 | KOBE-35, KOBE-36, KOBE-37, KOBE-58, KOBE-65 |
| Approval signing      | `src/canonical-json.ts`, `src/json-safety.ts`, `src/approval.ts`, `src/node/` (`@kaiju/protocol/node`)        | `canonicalJson`, `toolInputSchema`, `approvalSigningBytes`, `approvalTokenSchema`, `ApprovalStore`, `signApproval`, `verifyApproval`, `authorizeApprovedCall`                                                                                                      | KOBE-37, KOBE-58, KOBE-36                   |
| Skill package         | `src/skill-package/`, `src/node/skill-package-hash.ts` ([docs/skill-package.md](../../docs/skill-package.md)) | `canonicalZip`, `runtimeFiles`, `checkPackagePaths`, `kaijuSkillManifestSchema`, `provenanceSchema`, `runtimeHash`, `packageHash`, `SKILL_HASH_VECTORS`                                                                                                            | KOBE-309, KOBE-310, KOBE-317, KOBE-333      |
| Skill evals           | `src/skill-evals/` ([docs/skill-evals.md](../../docs/skill-evals.md))                                         | `skillEvalSuiteSchema`, `expectedChecks`, `checkEvalOutputs`, `computeSkillEvalScorecard`, `verifySkillEvalScorecard`, `catalogSkillEvalScorecardSchema`, `skillEvalJudgeMessages`, `skillEvalRunSchema`; `parseSkillEvalSuite` from `@kaiju/protocol/skill-evals` | KOBE-324..328                               |
| Test fakes            | `src/testing/` (`@kaiju/protocol/testing`)                                                                    | `createInMemoryEventLog`, `createFakeRunOrchestrator`, `createFakePolicyEngine`, `EVENT_PAYLOAD_EXAMPLES`, `EXAMPLE_IDS`                                                                                                                                           | tests of all of the above                   |

Entry points: `@kaiju/protocol` is browser-safe (the web app imports it); `@kaiju/protocol/sandbox-wire`
holds the sandbox wire (frame schemas, codec, workspace sync, Pi RPC) for the server and
kaiju-sandbox-agent only, and web code may not import it (lint rule, KOBE-720; the workspace path
rules it shares with the browser are in the root, `src/workspace-paths.ts`); `@kaiju/protocol/node`
uses `node:crypto` and must never be imported by sandbox code (the approval key never enters a
sandbox); `@kaiju/protocol/testing` is for tests only. The package is `sideEffects: false`, so a
bundler drops modules nothing uses.

## Version skew on the sandbox wire

**Supported images (KOBE-1112):** the server talks only to sandbox agents whose hello names a Pi
with the pinned minor or one in `PI_PREVIOUS_MINORS` (`src/sandbox-wire/pi-rpc.ts`; today 1.10
and 1.6); any other hello is refused with `unsupported_version`, and the sandbox moves to the
current image on its next wake (KOBE-904). So compatibility code for agents may assume an image
at least as new as the oldest accepted minor: a shim for anything older is dead and is removed
(KOBE-1112 removed the retired `web_search` frames, the server's app card fallbacks for agents
without `app_cards`/`kaiju_names`, and the `timeout` variables reason). Capabilities a current
agent announces only under some conditions (`files`, `run_token`, `mcp`, ...) stay negotiated.

After an upgrade the server is newer than the sandboxes still running. So **server→sandbox
informational enums are open; add codes freely; decisions are closed**. Reason codes and stages
in `policy.result`, `error` codes, `run.stop.reason` and `shutdown.reason` decode as any string
matching `OPEN_CODE_PATTERN` (`/^[a-z][a-z0-9_]{0,63}$/`), and extra keys in a reason are kept.
Decisions and modes (`policy.result.decision`, `run.stop.mode`, Pi config values) are closed:
adding one is a wire version change. Sandbox→server frames stay strict.

## Database columns these contracts expect (beyond KOBE-29)

| Column                                        | Added by   | Contract                                                      |
| --------------------------------------------- | ---------- | ------------------------------------------------------------- |
| `runs.sandbox_seq integer NOT NULL DEFAULT 0` | KOBE-23/24 | durable inbound wire cursor, same transaction as `run_events` |
| `runs.approval_mode`                          | KOBE-30    | effective mode fixed at run creation (`RunSnapshot`)          |
| `runs.user_entry_id text NULL`                | KOBE-30    | the prompt entry a run answers                                |
| `runs.retry_of_run_id uuid NULL UNIQUE`       | KOBE-26    | at most one retry per run                                     |
| `approvals.consumed_at timestamptz NULL`      | KOBE-37    | single-use approvals (`ApprovalStore.consume`)                |
| `tool_rules.arg_pattern jsonb`                | KOBE-35    | `argPatternSchema` (JSON Pointer → glob), never a regex       |

## Approval signing (D29)

`mac = base64url(HMAC-SHA256(key, UTF-8(canonicalJson(["kobe.approval.v1", team_id, run_id, tool_call_id, tool, expires_at, input]))))`

`canonicalJson` is RFC 8785 (JCS): keys sorted by UTF-16 code units, ECMAScript number form, no
whitespace, `JSON.stringify` string escaping. On top: only plain JSON values (no `undefined`,
non-finite numbers, class instances, sparse arrays, `__proto__` keys), lone surrogates rejected,
**no Unicode normalisation**, depth ≤ 128. The executor forwards exactly
`JSON.parse(canonicalJson(input))`. Verification = stateless (`verifyApproval`: binding, expiry,
MAC) + stateful (`authorizeApprovedCall`: row `allowed`, matching `input_hmac`, run active,
consumed once). Golden vectors in `src/canonical-json.test.ts` and `src/approval.test.ts` (MACs
computed independently with Python's `hmac`).

## Pi RPC

Pi shapes in `src/sandbox-wire/pi-rpc.ts`, `pi-events.ts` and the built-in tool table in
`src/tools.ts` were checked against the published `@earendil-works/pi-coding-agent@1.0.0` tarball
(pinned in `images/sandbox/pi`). The bridge validates envelopes, narrows the events the server
translates, and passes other Pi payloads through so Pi 1.0.x patches don't break it.

## Event additions

- `context.omitted` (KOBE-77): `{items: [{kind: skill|connector|model, name, reason, repeated?: true}]}`, 1..100
  items; since KOBE-1044 `repeated` marks an item the thread's previous started run reported with the
  same reason (the list stays complete; the chat shows only the others). The run-start resolver's omissions (reasons: `agent_exclusive`, `team_disabled`,
  `blocklisted`, `shadowed_by_agent`, `not_team_enabled`, `not_user_connected`, `no_team_default`, and since KOBE-99 `not_approved`: a skill version not approved for the
  team, or a flagged personal skill).
  Emitted once right after `run.started`, only when non-empty; persisted in `run_events` like every
  event, so a reload replays it. Not terminal. Additive: clients that predate it ignore unknown
  event types; clients that predate a reason render it generically.

## Contract changes (contracts cleanup PR)

Gaps reported by KOBE-23/24/30/35/36, fixed in one contract PR:

- `pi.command` no longer admits `fork` (it moves Pi to a new session file); branching is
  `run.start.parent_entry_id`.
- `session.restore`: one `command.result` per part; the agent rewrites `header.cwd`.
- `kaiju.event_dropped` placeholder (`KAIJU_EVENT_DROPPED_TYPE`, `kaijuEventDroppedSchema`).
- `pi.ui_request` is deduped by `(thread_id, request.id)`.
- kaiju-policy checks and freezes the executed object; it does not replace `event.input`.
- The approval token never enters the sandbox (the agent strips it from `policy.result`).
- Reason codes `team_allow_rule`, `not_available`, `policy_error`, `run_not_active`,
  `not_a_member`, `sandbox_policy_unavailable` (stage rules in `policy.ts`).
- `BUILTIN_TOOLS.grep/find.primary_arg` = `/path`.
- `checkRetry`: the latest run that **ran** (`started_at` not null).
- Per-type frame caps (`SANDBOX_FRAME_MAX_BYTES_BY_TYPE`); frames over 256 KiB start with `v`,
  `type`.
- Event payload bounds: payload ≤ 256 KiB, `tool.call.input` ≤ 64 KiB, `entry.committed.payload`
  ≤ 64 KiB (`EVENT_*_MAX_BYTES`, enforced by `parseEventPayload`).
- Stop pauses the queue (`threads.queue_paused_at`; docs in `runs.ts` / `run-orchestrator.ts`,
  behaviour in #43): queued messages wait for `resumeQueue` or the user's next message.
- `encodeFrame` writes `v` and `type` first.

## Run-bound gateway tokens (KOBE-117)

`run.start.run_token` (`{ token, expires_at }`, optional) carries a server-minted token bound to one
run, for the model gateway. Sent only to agents whose `hello.capabilities` lists `run_token`; the
agent keeps it in Pi's memory only and sends it as `x-kaiju-run-token` next to the session bearer.
Format (KOBE-521): compact JWS, EdDSA (Ed25519) with the `kobe.model-gateway` key pair, signed
`typ` `krt2` (`signRunToken`/`verifyRunToken` in `@kaiju/session-token`; the gateway holds the
public key only; the HMAC `krt1` format is refused); claims `run_id`, `team_id`, `sandbox_id`, `iat`, `exp`, `jti`. Gateway rollout:
header present must verify (no fallback); absent keeps the legacy advisory `x-kaiju-run-id` until
enforcement is switched on (KOBE-118). Details in `src/run-token.ts`.

## Run traces (KOBE-274)

One run is one trace: trace id = the run id's hex digits (`runTraceId`), root span `kaiju.run` with
id `runRootSpanId`, so the server, the model gateway and the sandbox agree without a lookup. These
ids are predictable, so **no listener a sandbox can reach joins a caller's trace by propagation**:
the model gateway starts `model_gateway.request` only after it attributed the call to a run, in that
run's trace. Agents that list hello capability `trace_spans` get `run.start.trace` /
`thread.compact.trace` (`{ traceparent, capture_content }`, decoded loosely) when the server traces
the run, and send their spans as `trace.spans` frames: a strict envelope with up to 64 spans that
the server parses one by one (closed span names, a strict attribute allow-list each, closed codes,
content only with `capture_content`). No trace context, no frames. The server checks the lease,
remaps every sandbox span id with `mapSandboxSpanId` (HMAC under `k_trace`, HKDF info
`kobe/trace-span/v1`), clamps times to the run window, stamps identity, `session.id` (thread),
`user.id` (thread owner) and the tool name from its own decisions, and exports through a separate
bounded queue. Details in `src/tracing.ts` and `src/sandbox-wire/trace-frames.ts`.
