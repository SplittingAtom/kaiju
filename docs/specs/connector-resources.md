# Kaiju — Connector (MCP) resources for agents (KOBE-1069)

> **Build status (KOBE-1051 review, 2026-12-26): Implemented (two later follow-ups open).**
>
> - **Built by:** KOBE-1119..1124 (RS-1..RS-6; spec KOBE-1069, PR #1039); PRs #1065, #1066, #1074, #1103, #1106, #1107.
> - **Diverged from this spec:** KOBE-1123: Pi keeps the start and the end of a long resource (10 KB each), not 'the first 20 KB' (§4.4); sizes are shown in tokens; KOBE-1120: mcp-proxy keeps its own copy of the CR-5 URI rules.
> - **Decisions changed later:** Chris answered CR-1..CR-10 on 2026-12-24 (log on KOBE-1069); the status line below (draft) is out of date.
> - **Open:** KOBE-1125 (attach a resource from the composer) and KOBE-1126 (subscriptions and change notices), both backlog.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: **draft for Chris, 2026-12-24.** Research + spec only; decisions CR-1..CR-10 below are
recommendations until Chris answers them (one at a time). Source: recommendation 4 of
`docs/reviews/component-usage-2026-12.md` (KOBE-1048), sources [P2] (Pi 1.10 `docs/mcp.md`, "Use
resources") and [M1] (MCP 2026-07-28 changelog). Ledger: `docs/ledger/KOBE-1069.md`.

## 1. Summary

Many MCP servers publish **resources**: documents, schemas, table descriptions, datasets, files,
addressed by URI. Kaiju uses resources only for MCP Apps templates (`ui://`, KOBE-432/433) and
connector skill files (KOBE-1016); the sandbox-facing `/v1/mcp` declares only `tools`
(`services/mcp-proxy/src/mcp.ts`, `initialize`) and answers every `resources/*` method with
"method not found". This spec lets agents **list and read** connector resources through the same
path as connector tools: mcp-proxy attaches the credential, the server decides every read, a Site
admin turns resources on per connector and approves resource templates (pinned, View diff on
change), a Workspace admin can turn them off per Workspace. Read-only by nature; no
subscriptions in v1.

## 2. What MCP offers (2025-11-25 and 2026-07-28)

- `resources/list` (cursor-paged): `{uri, name, title?, description?, mimeType?, size?,
annotations{audience, priority, lastModified}?, icons?, _meta?}`. Lists can be huge and change
  at any time (`notifications/resources/list_changed`).
- `resources/templates/list`: RFC 6570 `uriTemplate` with name/description/mimeType; arguments
  may be completed with `completion/complete` (`ref/resource`). Templates are the stable,
  definition-like part of a server's resources.
- `resources/read {uri}` → `contents[]`, each `{uri, mimeType?, text}` or `{uri, mimeType?,
blob(base64)}`; one read may return several parts. `size` in a listing is a hint, not a promise.
- Subscriptions: 2025-11-25 `resources/subscribe` + `notifications/resources/updated`; 2026-07-28
  removes them for `subscriptions/listen` (major change 4). On 2026-07-28 the SDK also sends the
  read's URI in the `Mcp-Name` HTTP header (seen in `services/mcp-proxy/src/skills.ts`).
- Tool results may carry `resource_link` and embedded `resource` blocks naming resources.

## 3. What Pi 1.10 does with them

Pi's built-in MCP extension (`dist/extensions/mcp/resources.js`) adds three tools when a
connected, enabled, **non-hidden** server declares resources: `list_mcp_resources {server?,
cursor?}`, `list_mcp_resource_templates {server?, cursor?}` and `read_mcp_resource {server, uri}`.
Without `server` a listing fans out to every resource server. `ui://` and
`text/html;profile=mcp-app` entries and icons are dropped. A read returns text as text (over
20 KB: middle cut, full text saved to a temp file in the sandbox), images as images, other
binaries saved to a temp file whose path the model gets. Reads/lists retry once on 408/429/5xx.
The tools are marked read-only and pass through the `tool_call` hook, so `kaiju-policy` sees each
one. Their exposure is the widest exposure among the resource servers.

**Gap in Kaiju today:** `pi-mcp-config.ts` writes every connector with `exposure: "hidden"` and
per-tool `toolExposure: direct`, so Pi would never register the resource tools even if the proxy
declared resources. Note also the names are not `mcp__<server>__<tool>`, so the server's registry,
the audit `PI_TOOL_NAME_PATTERN` and the tool-card labels need a resource case.

## 4. Design

### 4.1 Discovery and Site admin review (mcp-proxy + server)

- **Resources switch per connector** (Site admin, off by default; CR-1). Shown in the connector's
  details as **Resources** with what the last check saw: "Offers resources (37 listed, 2
  templates)" or "No resources". Turning it on is audited (`mcp.connector.resources_set`).
- **Probe/refresh** (existing periodic check and **Re-probe**, server-mediated
  `/internal/v1/...` route): mcp-proxy runs `resources/list` (count only, up to 20 pages) and
  `resources/templates/list` (up to 20 pages, 200 templates, 16 KiB per entry, `_meta` and icons
  dropped, `ui://` excluded: those stay on the KOBE-433 path). The probe credential is the site key
  or a Site admin's own key or sign-in, never a member's (as for connector skills).
- **Pinning** (CR-2): each template is pinned by SHA-256 of its definition (uriTemplate, name,
  title, description, mimeType). New templates wait for approval; a changed template is disabled
  until re-approved; **Review** lists them under **Resource templates**, with **View diff** (the
  KOBE-1042 `SourceDiff` side panel over a `resourceTemplateDefinitionText()`), like prompts
  (KOBE-1043). Listed resources are **not** pinned: they are data (often per member, often
  thousands), so the review shows the count and a sample, not an approval list.
- **Needs your attention**: "Connector resource templates to review" joins the existing cards.

### 4.2 Workspace enablement and credentials

- A Workspace that enables the connector gets resources when the Site switch is on, with a
  **Resources** toggle in the Workspace's connector settings (CR-3: on by default, opt-out, as
  for connector skills MS-2). Resources count as read-only, so they are reachable under every
  exposure (`read_only`, `all`, `custom`).
- Credentials are unchanged: mcp-proxy attaches the call's credential by `credential_source`
  (site key; or the run owner's Workspace credential, else their Site credential unless the
  Workspace turned that off). A member-credential connector the member has not connected is left
  out of the run with the existing "Some of the agent's tools were left out" note; its resource
  tools are not offered for it.

### 4.3 How agents read them (sandbox-agent, kaiju-policy, server)

- **Tool shape (CR-4):** use Pi's built-in three tools. The proxy's `initialize` declares
  `resources: {}` (no `subscribe`, no `listChanged`) only for a connector with resources on for
  this Workspace and this member; `pi-mcp-config.ts` then writes that server with
  `exposure: "direct"` (tools still listed one by one in `toolExposure`; the proxy lists only
  pinned, enabled tools, so the wider default exposes nothing new). `list_mcp_resource_templates`
  is put in `KAIJU_HIDDEN_TOOLS` when no connector in the run has an approved template.
- **Two decisions per read, as for tools.** (1) `kaiju-policy` sends the Pi tool call (name +
  input) to the server; the server maps `server` to the run's connector by its run-config name,
  and allows only a connector with resources on, enabled in the Workspace, usable by the member.
  (2) mcp-proxy is authoritative: every `resources/list`, `resources/templates/list` and
  `resources/read` on `/v1/mcp/<connector>` asks the server (`decide` with `op: resource_list |
resource_templates | resource_read`, connector id, canonical `{uri}`), bound to the thread's
  active run by `Kaiju-Thread-Id` and the session token, exactly like `tools/call`. Built-in
  connectors (`kaiju`, `kaiju-git`) declare no resources.
- **Which URIs (CR-5):** any URI the agent names for a resource-enabled connector, the upstream
  server enforcing access with the member's credential (the same trust as a read-only tool with
  an id argument), except: `ui://` (app path only), URIs over 2 KiB or with control characters,
  and, on the 2026-07-28 era, URIs that cannot be sent as an `Mcp-Name` header value (refused,
  not encoded silently). Kaiju never dereferences a URI itself (no SSRF surface: the URI only
  goes to the connector's own server).
- **Approvals:** reads are read-only, so by default they run without asking; team rules can ask
  (rule match on connector + `read_mcp_resource`). An approval is the existing HMAC over (run_id,
  tool_call_id, canonical input `{server, uri}`); no new approval kind, no bypass.
- **Size limits (CR-6):** per read the proxy passes on at most **4 MiB** of decoded content
  (the general response cap `KAIJU_MCP_MAX_RESPONSE_BYTES`; a Site setting may lower it), checked
  on the answer, not on the listed `size`. Over the cap: a tool error "This resource is larger
  than Kaiju passes on (N MB; limit 4 MB)". Listings: 20 pages, 1000 entries per connector per
  call, `_meta` and icons dropped, each entry ≤ 16 KiB. Text over 20 KB is cut for the model by
  Pi (full copy in the sandbox's temp dir); codemode is off in Kaiju, so the agent reads the
  saved file with its own tools.
- **Binary content:** images (`image/png|jpeg|gif|webp`) reach the model as images only when the
  run's model accepts images, else they are saved like other binaries. Other blobs are saved by
  Pi to a temp file in the sandbox; the agent may process or copy them into the Workspace. Blob
  bytes are connector data, not secrets, so they may enter the sandbox.
- **Caching (CR-7):** none in v1. Credentials are per member, so a shared cache could leak one
  member's content to another; Pi does not cache either. A re-read is a new, audited read.
- **Stale or changed resources:** each read returns what the server has now. The tool result
  carries `lastModified` when the server gives it and the content's SHA-256, so the card can say
  "Read 14:02, changed since an earlier read in this conversation" when the same URI gave a
  different hash. `list_changed` and `updated` notifications are not relayed.
- **Resource links in tool results** become followable (Pi points them at `read_mcp_resource`);
  each follow is a new decided read.
- **Content is untrusted.** Results are tool output from a connector: the system prompt's
  existing rule for tool output applies; nothing in a resource changes policy or grants.

### 4.4 In chat and in the Context viewer

- **Tool card** (`apps/web/components/chat/tool-call.tsx`): label "Read _name_ from
  _connector_" / "Listed resources of _connector_" (not the raw Pi name), with URI, MIME type,
  size, `lastModified`, and a collapsed preview of what the model got (text head, image
  thumbnail, or "Saved in the sandbox as `/tmp/…`" for binaries). Truncation is shown ("first 20
  KB of 310 KB sent to the model").
- **Artifact tabs / attachments (CR-8):** v1 opens nothing new; a read is a tool result. Members
  attaching a resource from the composer (`@connector:resource`, server-mediated read like MCP
  prompts as slash commands) is a later ticket. Connector HTML is never rendered outside the MCP
  Apps sandboxed frame: shown as source only.
- **Context viewer** (KOBE-470): the three tools appear under `tool_definitions`; reads appear as
  `tool_call` / `tool_result` sections with their token counts. No new section kind.
- **For agents guide:** a page section "Reading connector resources" (list first, then read;
  large text is cut, full copy in the temp dir; binaries are files).

### 4.5 Audit, logs, retention

- **Team events (CR-9):** `mcp.resource_read` {userId, connectorId, runId?, threadId?, toolCallId?,
  uriSha256, scheme, mimeType?, bytes, outcome (`ok|denied|too_large|failed`)} and
  `mcp.resource_list` {connectorId, kind (`resources|templates`), count, outcome}. Never content;
  the URI itself is not stored (it can name customers or documents), only its hash and scheme.
- **Site events:** `mcp.connector.resources_set`, `resource_templates_pinned`,
  `resource_templates_drift`, `resource_template_reviewed`; team: `resources_team_changed`.
- **Logs and traces:** proxy logs counts, bytes and outcome only; the URI and content go on
  spans only under the existing `captureContent` rule.
- **Retention:** Kaiju keeps no copy of resource content. What the model got lives in the
  thread (Pi session, event stream) and follows the thread's retention, Trash and Workspace
  deletion; temp files die with the sandbox's temp dir. Audit rows follow audit retention.

### 4.6 Subscriptions (CR-10)

Not in v1. 2025-era `resources/subscribe` is gone in 2026-07-28 and `subscriptions/listen` needs
a long-lived stream per member credential through the stateless proxy; there is no agent use
for it until runs can be woken by connector events. Revisit with a concrete use case.

## 5. Non-negotiable checks

| Choice                     | Check                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Credential on reads        | Attached by mcp-proxy only; never in `mcp.json`, the token file, results or errors. Test: a read result and error never contain the key.            |
| MCP only via mcp-proxy     | Pi's server URLs stay `/v1/mcp/<connector>`; no new route from the sandbox to the connector's host.                                                 |
| Server decides every read  | Proxy refuses any `resources/*` without a server allow bound to this run, connector and canonical input (digest compared, as for `tools/call`).     |
| Approvals HMAC-signed      | Reuse `approvals.ts` over (run_id, tool_call_id, canonical `{server, uri}`); no resource-specific bypass, Auto mode unchanged.                      |
| Secrets never in sandboxes | Blobs are connector data, never credentials; probe uses site/admin credentials server-side only.                                                    |
| Tenancy / RLS              | New team rows (Workspace resources toggle, `mcp.resource_*` audit) are team tables with `team_id NOT NULL`, ENABLE + FORCE RLS, in the probe suite. |
| No Redis                   | No cache; no subscription fan-out.                                                                                                                  |
| Licences                   | No new dependency (MCP SDK client already supports resources; RFC 6570 matching not needed with CR-5's recommendation).                             |

## 6. Decisions for Chris

- **CR-1. Site switch per connector.** (a) Off by default, Site admin turns on; (b) on whenever
  the server declares resources; (c) on, but only approved templates' URIs readable.
  _Recommended: (a)._
- **CR-2. What a Site admin approves.** (a) Templates pinned with View diff, listed resources
  not pinned; (b) also pin each listed URI; (c) pin nothing, the switch is the approval.
  _Recommended: (a)._
- **CR-3. Workspace default.** (a) On with the connector, Workspace admin opts out; (b) off until
  a Workspace admin turns it on. _Recommended: (a), as MS-2 for connector skills._
- **CR-4. Tool shape.** (a) Pi's built-in `list_mcp_resources` / `list_mcp_resource_templates` /
  `read_mcp_resource` (needs non-hidden exposure for resource servers); (b) Kaiju-served
  per-connector tools `mcp__<server>__read_resource` from the proxy's `tools/list` (no Pi change,
  pinned like tools, but unfamiliar to models and a fake tool upstream). _Recommended: (a)._
- **CR-5. Which URIs may be read.** (a) Any URI for a resource-enabled connector (upstream
  enforces access), minus `ui://` and malformed; (b) only URIs listed in this run or matching an
  approved template (needs per-run listing state). _Recommended: (a)._
- **CR-6. Size cap per read.** (a) 4 MiB (the general response cap), Site may lower; (b) 1 MiB
  fixed; (c) 16 MiB Site maximum for data-heavy connectors. _Recommended: (a)._
- **CR-7. Caching.** (a) None in v1; (b) per-run cache in the proxy keyed by member + URI.
  _Recommended: (a)._
- **CR-8. Chat presentation.** (a) Tool card with preview only in v1, composer attach later;
  (b) also an artifact tab per read in v1. _Recommended: (a)._
- **CR-9. URI in the audit log.** (a) SHA-256 + scheme only; (b) full URI (easier
  investigations, may name customers or documents). _Recommended: (a)._
- **CR-10. Subscriptions.** (a) Not in v1; (b) relay `list_changed` / `subscriptions/listen` to
  refresh listings. _Recommended: (a)._

## 7. Proposed build tickets (not filed)

1. **RS-1 Server: resources model and decisions.** Migration: connector `resources_enabled`,
   pinned `connector_resource_templates` (site), Workspace toggle (team table, RLS, probe
   fixture); probe/refresh/drift of templates; `decide` ops `resource_list|templates|read`;
   policy mapping of the three Pi tool names; audit events of §4.5. DB tests + cross-team probe.
2. **RS-2 mcp-proxy: `/v1/mcp` resources.** Declare `resources: {}` when allowed; serve
   `resources/list`, `templates/list`, `read` behind the server decision, both eras, `Mcp-Name`
   check, caps of CR-6, `ui://` excluded; internal probe parts for counts and templates.
3. **RS-3 sandbox-agent: Pi wiring.** `pi-mcp-config.ts` exposure for resource connectors,
   `KAIJU_HIDDEN_TOOLS` for templates, kaiju-policy handling; real-Pi test (list, read text over
   20 KB, image, binary, denied read), like KOBE-1046 ac-3.
4. **RS-4 Web: Site and Workspace admin.** Resources switch and counts in connector details,
   Resource templates in Review with View diff, Needs-your-attention card, Workspace toggle.
5. **RS-5 Web: chat.** Tool-card labels and previews, truncation and "changed since" notes,
   audit viewer entries; Context viewer check.
6. **RS-6 Docs.** `connectors-and-apps.md`, `admin/site-admin.md`, `admin/team-admin.md`,
   for-agents page, release note.
7. **RS-7 (later) Composer attach** of a connector resource; **RS-8 (later)** subscriptions if a
   use case appears.
