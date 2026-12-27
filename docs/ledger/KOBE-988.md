# KOBE-988: MCP-6 connector prompts as slash commands

- **Status:** merged (PR #979)
- **Branch / worktree:** `kobe-988-mcp-prompts` in `../Kobe-wt988`
- **Depends on:** KOBE-990 (spike, MCP-6 notes), KOBE-1011/1012 (dual-era client), KOBE-1017 (site-wide store pattern)
- **D27 amendment:** prompts approved by Chris 2026-12-19 (coordinator's brief): binding.

## Plan

- **mcp-proxy:** `POST /internal/v1/prompts` (internal listener only, routes key, registered URL):
  `prompts/list` (all pages, at most 20 pages / 200 prompts, entries over 64 KiB counted invalid,
  `truncated`), `prompts/get` (text only, see below), `completion/complete` (`ref/prompt`, at most
  100 values of 1 KiB). `/v1/mcp` keeps refusing `prompts/*` and `completion/*` (test added).
- **DB:** site-wide `connector_prompts` (definition jsonb, Kaiju's SHA-256 over the canonical
  definition, state `proposed | approved | drifted | rejected`, `proposed` on drift, reviewer);
  `connectors.prompts_skipped`; Workspace enablement as `team_connectors.enabled_prompts text[]`
  (existing team table: RLS, policy and probe fixture already in place). Migration
  `0305_connector_prompts`.
- **Server:** the refresh and Re-probe list prompts after the tools (`prompt-refresh.ts`, own
  transaction under the connector row lock); drift table in `connectors/prompts.ts`. Site review
  `GET /v1/site/connectors/:id/prompts`, `POST …/prompts/review {name, hash, decision}`.
  Workspace: `GET /v1/connector-prompts` (team.read), `PUT /:connectorId {enabled}`
  (team.connectors.manage), `POST /:connectorId/expand` and `/complete` (team.chat, 30 burst then
  1/s per member). URL change drops the prompts.
- **Web:** `/` menu offers enabled prompts as `/<connector>-<prompt>` after the registry actions
  (never a word an action or Pi command has); a pick opens a form (fields, datalist suggestions
  from completion after 250 ms); **Insert into message** puts the server-fetched text in the
  composer; nothing is sent. Site details panel: **Prompts of** _connector_ with Approve/Reject.
  Team console Connectors: **Prompts members may use as / commands** checkboxes.

## Decisions

- The pin covers the definition only (name, title, description, arguments). The text depends on
  the arguments and is fetched at use time; it is never pinned or stored.
- Drifted prompts are offered nowhere until re-approved (like tools, unlike skills' MS-3), and
  come back in Workspaces that had them enabled. Rejecting a drifted prompt keeps it held.
  Rejected definitions are proposed again only when the server changes them.
- Text only: only `user` messages with `text` content; `resource`/`resource_link` refused as
  `embedded_resource`, image/audio as `unsupported_content`, `assistant` messages as
  `not_user_message`; empty or over 64 KiB refused. The spike says nothing that needs more.
- `prompts/get` answering `input_required` (spike: reuse MCP-4) is refused as the SDK does for any
  undeclared result (`unsupported_result`); MRTR for prompts is a follow-up if a server needs it.
- An upstream answering `prompts/list` with -32601 lists no prompts (stored ones are removed);
  any other failure keeps them and records `prompts_skipped` (audited when it starts or changes).
- The first listing is `mcp.connector.prompts_pinned`; later changes `mcp.connector.prompts_drift`
  (separate from `mcp.connector.drift`, no email: nothing the agents use changes).
- Prompts are member-only: the expansion becomes the member's own message; Pi never sees a prompt
  call. The conversation's connector toggles (+ → Connectors) do not hide prompts.
- New audit keys `commands`, `command` (prompt names; `prompt*` is a forbidden audit field
  name), `listed` and `arguments` (counts) are shown to the Site view (prompt names are
  connector-defined labels; counts); `name` reviewed for the two team events.
- The SDK validates `prompts/list` results (and `cacheScope` is `public|private`): an entry that is
  no prompt at all fails the listing as `protocol_error` (the stored prompts stay).

## Open questions (for Chris or the coordinator)

- Should a Site admin's **Needs your attention** list count prompts awaiting review (as for
  templates)? Not built; the details panel shows them.

## Evidence (acceptance criteria → test or command output)

- Proxy: `services/mcp-proxy/src/prompts.test.ts` (fake modern upstream with prompts: paging,
  caps, invalid, Mcp-Method/Mcp-Name, refusals, completion), `mcp.test.ts` (Pi refused).
- Server: `src/connectors/prompts.test.ts` (drift table), `src/connectors/connector-prompts.db.test.ts`
  (pin + audit, review by hash, drift held, skip/-32601, Workspace enable, expand/complete, refusals,
  URL change), `src/audit/site-view.test.ts`, route inventory updated.
- DB: `packages/db/src/connectors/prompts.test.ts`; `audit:doc` regenerated.
- Web: `lib/shell/slash-prompts.test.ts`, `components/chat/slash-prompts.test.tsx` (menu, form,
  suggestions, insert without sending, axe), `components/admin/connector-prompts.test.tsx` (Site
  review, Team choice, axe).
- Docs: composer, connectors-and-apps, site-admin, team-admin, for-agents/concepts; release note
  `2026-12-19-2233-connector-prompts.yaml`.
