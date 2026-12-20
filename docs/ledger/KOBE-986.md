# KOBE-986: MCP-4 a connector asks the member for input during a tool call

- **Status:** in review (PR #976)
- **Branch / worktree:** `kobe-986-mcp-elicitation` in `../Kobe-wt986`
- **Depends on:** KOBE-985 (MCP-3 progress and cancellation, PR #968: its progress ticket and run
  check are reused; this branch is stacked on it until it merges); spike `KOBE-990.md` (D-5).

## Plan

1. Protocol: `elicitation.requested` / `elicitation.resolved` events, the card's field shapes, the
   answer body, `connector.input.answered` notification, skipped-action code
   `elicitation_declined`.
2. DB (migration 0308 + RLS 0309): team table `mcp_elicitations`, `connectors.elicitation_enabled`,
   `notifications.elicitation_id`.
3. Server: decide the request (`mcp/elicitation/plan.ts`), store/card/run state
   (`store.ts`, `service.ts`), internal routes for the proxy, `POST /v1/elicitations/{id}` for the
   member, Site switch per connector, Site setting for the timeout, audit, notifications.
4. mcp-proxy: modern-era `tools/call` declares elicitation in its own `_meta` client capabilities,
   hands `input_required` rounds to the server, polls, retries with `inputResponses` +
   `requestState`; the round clock pauses while the member decides.
5. sandbox-agent: Pi's `mcp.json` `timeout` 33 min so a waiting call is not cut by Pi.
6. Web card, notification text, admin switch, System setting; guide; release notes.

## Decisions

- **Chris EL-1..EL-5, EL-1b (2026-12-17)** and **D-5 (KOBE-990)**: modern MRTR only. The proxy
  declares `elicitation: {form, url}` only on the modern `tools/call` (per-request `_meta`
  `io.modelcontextprotocol/clientCapabilities`), never in a legacy `initialize`, so a 2025-era
  server never asks over SSE. Max 4 rounds per call, 4 requests per round; anything else
  (sampling, roots) is declined/refused.
- **Proof and transport:** the proxy relays each request under the call's KOBE-985 progress ticket
  (claims gained `elicitation`, `unattended`, `allowRule`; TTL 15 → 40 min to cover a waiting
  call). The server answers at once or `pending`; the proxy polls every 1 s (same per-sandbox
  limiter as progress). Requests and answers never touch the sandbox. Accepted `content` is kept
  in the row only until the proxy collects it (then NULL).
- **Unattended (EL-1)** = trigger `schedule`, skill eval, or approval mode `auto`. Declined by
  Kaiju; scheduled runs also get a skipped action (`elicitation_declined`); notification
  `connector.input.answered` (one per run: `notifications_run_kind_uniq`; every answer is on the
  conversation's cards).
- **EL-1b** read from the call's own policy decision: a `user_allow_rule` / `team_allow_rule`
  reason. Only confirm-only requests (no fields) in unattended runs; forms always declined.
- **EL-3 secret detection:** `format: password`, `writeOnly`, or name/title words password,
  passwd, passphrase, passcode, secret, token, apikey, credential(s), otp, mfa, 2fa, or pairs api
  key, access key, private key, secret key, client secret, auth code, security code. Whole form
  declined, card says why.
- **EL-4 timeout:** Site setting `mcp.elicitation_timeout_minutes` (1-30, default 10, audited
  `site.settings.updated`); wait = min(setting, the call's own time left: the proxy's 32 min
  interactive budget minus one upstream round). Expired = declined by `timeout` (lazily on the
  next poll or answer). The run is `waiting_approval` while any request (or approval) is pending,
  so the stall sweeper leaves it alone; `otherPendingCount` counts both.
- **EL-5 URL mode:** https only, no userinfo, on the connector URL's host or a subdomain of it, or
  an origin on the connector's existing **App links** list (`link_origins`, KOBE-656) — no new
  column. Web: plain link, `rel="noopener noreferrer"`, no referrer.
- **The card** attaches to the one open `tool.call` with the ticket's Pi tool and canonical input
  (KOBE-985's `openCallOf`); none found = declined `not_shown`.
- **Audit:** `mcp.elicitation.answered` (team; mode/action/answeredBy/reason/decidedBy, never
  content), `mcp.connector.elicitation_set` (site). Site view: `elicitationId` hidden, `action`,
  `answeredBy`, `decidedBy` shown, `reason` reviewed.
- **Docs:** guide `connectors-and-apps.md#when-a-connector-asks-you-for-input`, site admin
  (switch, App links, System settings), approvals, troubleshooting, For agents
  (`working-in-a-sandbox.md`); release notes `2026-12-19-0603-connector-input-requests.yaml`
  (member) and `2026-12-19-0604-connector-input-requests-admin.yaml` (admin).

## Open questions (for Chris or the coordinator)

- **Seams left for later (not wired):** a parked connector task in `input_required` (KOBE-987)
  and `prompts/get` answering `input_required` (KOBE-988). Both lack what this flow needs (a live
  run, the call's tool card, the sandbox principal and progress ticket): answering them needs a
  card that outlives the run and `tasks/update` / a member-side retry. Parked tasks still show
  "waiting for input"; the guide says so.

- EL-1b only covers calls whose decision named the rule: a read-only tool allowed without any
  rule does not count, so its confirm-only question in an unattended run is declined (the safe
  direction). Say if a matching rule should count even when the decision did not need it.
- No backstop sweep for a pending request whose proxy replica died: it expires on the member's
  next answer attempt, the card hides its buttons at `expires_at`, and the run can still end
  normally from `waiting_approval`.

## Evidence (acceptance criteria → test or command output)

- Server decisions (unattended, auto-accept, secrets, timeout cap, URL domains, field checks):
  `services/server/src/mcp/elicitation/plan.test.ts`.
- Server flows against Postgres (card + `waiting_approval`, member answer, delivery once and
  content cleared, other member 404, timeout, run stopped, secret/URL refusals, `not_shown`,
  scheduled decline + notification + skipped action, auto mode + team allow rule, switch off):
  `services/server/src/mcp/mcp.elicitation.db.test.ts`.
- mcp-proxy against the SDK 2.5 modern server (declare per call, retry with answers and
  `requestState`, URL mode, caller failure, round cap, no declaration without a caller, legacy
  never declares): `upstream-elicitation.test.ts`; through the route (wait past the upstream
  deadline, Kaiju's own answer, run ended, server unavailable, switch off):
  `mcp-elicitation.test.ts`; `server-client.test.ts`.
- Pi timeout: `services/sandbox-agent/src/mcp/pi-mcp-config.test.ts`.
- Web card with axe, live state, notification text, admin switch, System setting: see the web
  tests in the PR.
