# KOBE-881: MCP tool calls fail validation when the model sends an object parameter as a JSON string (Exa agent_run outputSchema)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-881-exa-output-schema` in `../Kaiju-wt881`
- **Depends on:** none

## Root cause (ac-1)

- **Where it fails: Pi, client-side, before any Kaiju code sees the call.** pi-agent-core 1.4.0
  `prepareToolCall` runs `validateToolArguments` (pi-ai `utils/validation.js`) and only then
  `beforeToolCall`, which is where kaiju-policy's `tool_call` handler asks the server. pi-ai's
  lenient coercion (`coercePrimitiveByType`) covers number, integer, boolean, string and null,
  never object or array, so `"outputSchema": "{...}"` fails with `outputSchema: must be object`.
  The server, the approval path and mcp-proxy never saw the two failed calls.
- **Not the schema.** gate1's pinned `agent_run` (`connectors.tools_snapshot`, checked
  2026-12-04) declares `outputSchema` as `{type: "object", additionalProperties: {}}` with a
  description, and Pi's MCP extension (`extensions/mcp/tools.js` `toParameters`) passes the
  inputSchema through unchanged. The model can fill it; it sometimes serialises a free-form
  object as a string instead.
- **Not mcp-proxy.** It checks only that arguments are a safe JSON object (`toolInputSchema`),
  not the tool's schema.

## Fix (ac-2)

- `services/sandbox-agent/src/kaiju-policy/json-args.ts`: a `message_end` handler in the
  kaiju-policy extension. Pi awaits `message_end` before executing the message's tool calls and
  replaces the message in place (`AgentSession._replaceMessageInPlace`), so the coerced arguments
  are what Pi validates, what the `tool_call` event (and so the server's decision and the HMAC
  approval) carries, what the tool executes with and what the session records.
- Rules: only `mcp__*` tools, only top-level parameters the schema declares; the parameter's
  `type` (or a `type` list, or `anyOf`/`oneOf` member types) must allow object or array and must
  not allow string; the string must parse (`JSON.parse`, ≤ 1 MiB) to an allowed type. Anything
  else is left for Pi to validate as before. Pure: returns a new message, never mutates.
- One place: every MCP call reaches Pi's tools through the model's assistant message (codemode is
  off: `autoEnableCodemode: false`), and kaiju-policy is loaded into every Pi.

## Observability (ac-4)

- kaiju-policy adds `coerced_args` (parameter names) to the fd-3 `policy.check` line; the agent
  logs `tool arguments coerced from JSON strings` (info, with thread, run, tool call id, tool and
  names) and does not forward the field to the server (wire frame unchanged).

## Decisions

- Fix in kaiju-policy rather than patching Pi or mcp-proxy: mcp-proxy and the server come after
  Pi's validation, so a fix there could never run. kaiju-policy is already in every Pi and owns
  the decided input.
- Only top-level parameters (the ticket's case); nested object fields sent as strings still fail.
- Review follow-ups: replacement arguments are built with `defineProperty` (a `__proto__`
  parameter stays an own key); the client sends only `coerced_args` names the channel accepts
  (1–256 chars, at most 64), so the note can never get a check refused.
- Info rather than debug log: rare, and useful to see which connectors/models trigger it.

## Docs

- `docs/guide/for-agents/working-in-a-sandbox.md`: "Connector tool arguments" paragraph (send
  objects as objects; a JSON string for an object/array parameter is parsed before the check and
  approval; string parameters never are). No member-facing change (approval cards already show the
  input decided, now the parsed one), so no what's-new entry.

## Evidence (acceptance criteria → test or command output)

- ac-1: this ledger, Root cause.
- ac-2: `kaiju-policy/json-args.test.ts` (Exa shape, arrays, anyOf/oneOf, string never coerced,
  mismatched types, size bound); real Pi `kaiju-policy.json-args.real-pi.test.ts` (fails without
  the `message_end` registration: no check ever reaches the server; passes with it).
- ac-3: the real-Pi test asserts the `policy.check` frame input is the parsed object and the tool
  ran with exactly that; `services/server/src/approvals/signing.test.ts` "approval over a coerced
  MCP input" (token over the coerced input verifies against what mcp-proxy forwards, refuses the
  raw string form).
- ac-4: `handler.test.ts`, `client.test.ts`, `policy/channel.test.ts` (`coerced_args`), agent log
  in `agent.ts` `policyCheck`.
