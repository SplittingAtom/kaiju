# Kaiju — Smart Starters (Workspace suggested conversations)

> **Build status (KOBE-1051 review, 2026-12-26): Implemented, extended.**
>
> - **Built by:** KOBE-893..896 (SS-A..SS-D), KOBE-906; extended by KOBE-968 and KOBE-1001..1003 (context-aware starters); PRs #818, #821, #825, #832, #838, #905, #926..#928.
> - **Diverged from this spec:** none recorded in the ledgers.
> - **Decisions changed later:** KOBE-906: starter spend counts as Workspace spend on the Usage page; Chris 2026-12-09 (KOBE-968, CS-1..CS-9): context-aware starters from the composer's files and database objects, not in this spec.
> - **Open:** none. The status line below (draft) is out of date.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: **draft 2026-12-05; decisions SS1–SS3 by Chris, 2026-12-05** (section 6). Everything
marked _(default)_ is the coordinator's proposal, not yet decided by Chris, and stands until he
changes it. Hadron spec `2cdcd01a-f2db-4bb6-b0c5-aaa1372cfeca`; tickets KOBE-893..896.

## 1. Summary

A new conversation opens on an empty composer, with at most the agent's own conversation starters
beside it. Members of a Workspace keep asking for the same kinds of things (a weekly sales
summary, a chart of a lakehouse table, a review of the latest project file), and they keep opening
the same few files, projects and connectors, but nothing in the welcome screen shows it.

**Smart Starters** are suggestion chips on the new-conversation screen, built from what the
Workspace actually does. Clicking a chip fills the composer; it never sends by itself. There are
two kinds:

- **Popular requests:** topics several members asked about recently, **reworded by a model** into
  a generic starter ("Summarise last week's sales by region"). Never a member's own words, never a
  name, a number or an identifier from a conversation.
- **Popular resources:** the files, projects and connectors the Workspace uses most ("Open the
  Q4 planning project", "Ask about the Sales lakehouse"), shown only to a viewer who can open them.

The feature is **off** until a Workspace admin turns it on, inside a Site setting that allows it,
and every member can keep their conversations out of it.

## 2. Decisions

### Chris's decisions (2026-12-05)

**SS1. Popular requests are reworded by a model, and only once at least 3 distinct members asked.**
"Popular requests reworded by a model, only once >= 3 distinct members asked, never verbatim."
A topic one or two members asked about never becomes a chip, however often they asked. The model
writes a generic starter for the topic; a member's wording is never shown.

**SS2. Off until a Workspace admin turns it on, within a Site setting; members can opt out.**
"Off until a Workspace admin turns it on within a Site setting, members can opt out." The Site
setting allows the feature (a Site admin can forbid it everywhere); each Workspace has its own
on/off switch, off by default, changed by Workspace admins and audited. Each member has their own
**opt-out** (like **Allow memory**): an opted-out member's conversations never count.

**SS3. Resource chips count Workspace-wide usage, shown only if the viewer can open them.**
"Resource chips count Workspace-wide usage, shown only if the viewer can open them." Popularity
is counted across the Workspace; the chips a member sees are filtered to the files, projects and
connector items that member can open at the time the chips are served.

### Coordinator defaults

These follow from SS1–SS3 and stand until Chris decides otherwise:

- **SSD1. Refresh** _(default)_: a nightly job per Workspace with the feature on, plus **Refresh
  now** for Workspace admins (rate-limited).
- **SSD2. Model and cost** _(default)_: the Workspace's default small model (the one titles and
  follow-ups use), charged to the **Workspace budget** (not a member's), with a per-run cap on
  input and output tokens; a run that would pass the cap or the budget stops and keeps the
  previous starters.
- **SSD3. Window** _(default)_: conversations of the last **30 days**.
- **SSD4. Chips** _(default)_: at most **4** Smart Starter chips per member, beside the agent's
  own starters.
- **SSD5. Admin curation** _(default)_: a Workspace admin can **hide** a suggestion (it stays
  hidden while the job keeps producing it) and **pin** a starter of their own wording (shown
  first, never generated, never counted).
- **SSD6. Dropping out** _(default)_: an opted-out member's conversations and deleted (trashed or
  purged) threads stop counting at the **next refresh**; a refresh recomputes everything from the
  window and keeps no per-member record of what it counted.
- **SSD7. Site setting default** _(default)_: the Site setting **allows** Smart Starters; the
  Workspace switch is the off-by-default gate (SS2).
- **SSD8. Turning off** _(default)_: turning a Workspace's switch off deletes its generated
  starters and resource counts at once (an admin's own pinned starters stay); a Site that stops
  allowing the feature serves no chips at once, and the retention sweep removes what is left.
- **SSD9. Resources need 3 members too** _(default)_: a resource counts only once at least 3
  distinct members used it in the window, so a chip never points at what one person works on.

## 3. Data model

All tables are **team tables**: `team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the
canonical `team_isolation` policy on `kobe.team_id` set by `withTeam()`, a probe fixture, an
entry in the Workspace deletion plan. Area: conversations (`packages/db/src/tenancy/conversations.ts`).

| Table                     | Rows                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `smart_starters`          | One chip of the popular-requests kind. `origin` `generated` (the job's: `member_count` >= 3, `generated_at`, no author) or `admin` (a Workspace admin's own wording: `created_by`, always pinned, no count). `label` (<= 80 chars, the chip), `prompt` (<= 500 chars, what the composer gets), `pinned`, `hidden_at`/`hidden_by` (a hidden generated suggestion), `created_at`, `updated_at`. |
| `smart_starter_resources` | One popular resource: `kind` `project`, `project_file` (`project_id` + `path`) or `connector` (`connector_id`, optional `item`: a tool or table name). `use_count`, `member_count` (>= 3), `last_used_at`, `computed_at`. Project rows go with the project (cascade); connector rows with the connector.                                                                                      |
| `smart_starter_opt_outs`  | One row per member who opted out of the Workspace's Smart Starters (`user_id`, `created_at`); the row goes with the membership (composite key to `team_members`, cascade). No row = counted.                                                                                                                                                                                                  |

Settings, without a table of their own:

- Site: `site_settings` key `smart_starters.allowed` (`true`/`false`, missing = allowed, SSD7),
  in `GET/PUT /v1/site/settings` as `smartStartersAllowed`, audited `site.settings.updated`.
- Workspace: `teams.settings` key `smart_starters_enabled` (missing = off), in
  `GET/PUT /v1/team/smart-starters`, Workspace admins (`team.models.manage`, as follow-ups: the
  feature spends the Workspace's model budget), audited `team.smart_starters_changed`.
- Member: `GET/PUT /v1/team/smart-starters/opt-out` (any member, their own row in the active
  Workspace), audited `team.smart_starters_opt_out_changed`.

**No member is stored.** Generated starters and resource rows carry counts only, never who asked
or used; `created_by`/`hidden_by` name only the admin who curated. A refresh replaces the
generated rows of its Workspace.

**Retention.** Generated starters not refreshed for 30 days and resource rows not recomputed for
30 days are deleted by the nightly retention pass (step `smart_starters`, audited with counts).
An admin's own starters stay until the admin deletes them. Rows hold no member content, so legal
holds do not keep them (a hold keeps the conversations the job read).

**Workspace deletion.** The deletion plan deletes all three tables in its settings step;
offboarding a member removes their opt-out row with the membership.

## 4. Privacy rules

1. **>= 3 distinct members** (SS1, SSD9): a topic or resource counts only when at least three
   distinct opted-in members contributed to it in the window. Enforced in the job and by a check
   constraint (`member_count >= 3`) on generated rows.
2. **Never verbatim** (SS1): the model writes a generic starter for a topic; the job refuses (and
   drops) a starter that repeats a run of member wording, or holds a name, an e-mail address, a
   number, a URL or an identifier from the source conversations. A privacy test seeds such
   wording and checks none of it reaches a starter.
3. **Opt-outs and deletions** (SS2, SSD6): an opted-out member's conversations, trashed or purged
   threads, and conversations of agents' eval runs are never read by the job.
4. **Viewer-access filtering** (SS3): resource chips are filtered per request to what the viewer
   can open (project membership or Workspace visibility, the connector enabled for the Workspace
   and, for member-credential connectors, the viewer's own grant). A chip for something the
   viewer cannot open is never sent.
5. **Workspace only**: nothing crosses Workspaces; the job runs inside `withTeam()` of the
   Workspace it serves.
6. **Off means nothing is derived**: a Workspace with the switch off, or a Site that forbids the
   feature, runs no job and serves no chips.
7. **What leaves Kaiju** (KOBE-894): to reword the topics, a refresh sends a few **conversation
   titles, verbatim** (up to 8 topics, 5 titles each, 120 characters each; titles of counted
   conversations only, rule 3) to the model provider behind the Workspace's default model, the
   same provider its members' conversations already go to. Nothing else of a conversation is
   sent, and only reworded starters that pass the privacy screen (rule 2) are stored. The guide
   must say this where admins turn the feature on (SS-D, KOBE-896).
8. **Who pays** (SSD2, KOBE-894): the refresh's model call is billed to the **Workspace alone**:
   the gateway judges and reserves only the Site and Workspace budget lines, and the spend is
   booked on the Workspace's own spend row (`model_spend_daily.user_id` = the nil UUID), never on
   a member's. The call's token still names an active member (the admin who asked, else a
   Workspace admin) only to carry it: the gateway needs a member's virtual key and liveness check,
   and the usage row a user. Their budget lines neither pay for nor block it.

## 5. Phases and tickets

| Phase | Ticket   | Content                                                                                                                                                                     |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-A  | KOBE-893 | Data and settings: Site setting, Workspace switch, member opt-out (API + audit), the three tables with forced RLS, probe fixtures, retention step, Workspace deletion plan. |
| SS-B  | KOBE-894 | Generation job: nightly + on demand, topics from opted-in members (reusing the v1.3 memory summaries and embeddings where possible), >= 3 members, rewording, budget + cap. |
| SS-C  | KOBE-895 | Chips on the new-conversation screen: endpoint (<= 4, viewer-filtered), chips beside the agent's starters, fill the composer, keyboard and screen-reader support.           |
| SS-D  | KOBE-896 | Admin and member controls (turn on, refresh, preview, hide, pin; member opt-out switch), guide pages, whats-new.                                                            |

Order: SS-A, SS-B, SS-C, SS-D. The guide gets its pages in SS-D, when members and admins can see
and change something in the app; SS-A adds only the API (its routes are in the OpenAPI document).

## 6. Decisions record (Chris, 2026-12-05)

1. SS1: popular requests **reworded by a model**, only once **>= 3 distinct members** asked,
   **never verbatim**.
2. SS2: **off until a Workspace admin turns it on**, within a **Site setting**; **members can opt
   out**.
3. SS3: resource chips **count Workspace-wide usage**, shown **only if the viewer can open them**.

## 7. Context-aware starters (KOBE-968)

Status: **decisions CS-1..CS-9 by Chris, 2026-12-09.** Everything marked _(default)_ is the
coordinator's proposal and stands until Chris changes it. Sections 1 to 6 describe the nightly
Smart Starters; this section adds a second, separate source of chips and changes none of their
rules.

### 7.1 Summary

When a member adds files or database objects (lakehouse tables, views, connector items such as
Catalyst tables) to the composer of a **new, empty conversation**, the chips under the composer
change to starters that fit those artifacts ("Chart revenue by month from `sales_2026`", "Compare
the totals in `q3.csv` and `q4.csv`"). Clicking a chip fills the composer and never sends. The
chips come in two steps: **template chips** built from names, columns and file types appear at
once and cost nothing; **model chips** written from a small sample replace them within about two
seconds. The feature uses only what the member attached themselves, so it has nothing to do with
what other members asked (the nightly job's privacy rules 1 to 3 do not apply and are not
weakened).

### 7.2 Decisions

#### Chris's decisions (2026-12-09)

- **CS-1 Generation.** "Templates first, then model. Instant rule-based chips from names/columns/
  file type (no cost), replaced within ~2 s by model-written starters."
- **CS-2 Model input.** "Metadata + small sample. Names, file type/size, table columns and types,
  plus a small sample (first ~20 rows or first ~2 KB of text). Sent to the Workspace's model
  provider, same as if the member sent it."
- **CS-3 Model and cost.** "The Workspace's default small model (titles/follow-ups), charged to
  the member's budget, per-call token cap."
- **CS-4 Gating.** "Its own Workspace switch, ON by default, allowed by a Site setting;
  independent of the nightly Smart Starters switches and their opt-out (it uses only the
  member's own attachments). A member can hide the chips themselves."
- **CS-5 Mixing.** "Up to 4 context chips replace the normal starters (nightly + agent's own)
  while anything is attached; removing every artifact restores them."
- **CS-6 Multiple artifacts.** "At least one combined starter (join tables, compare files) when it
  makes sense, rest per artifact; model sees up to ~5 artifacts, metadata only for extras."
- **CS-7 Agent fit.** "The model gets the selected agent's tool and skill names (no secrets, no
  full instructions) so it only suggests what the agent can do."
- **CS-8 Cache.** "Per member + agent + artifact versions (file hash, table schema version), 24 h,
  never shared between members, deleted with the member/Workspace."
- **CS-9 When.** "New (empty) conversation only; mid-conversation follow-up suggestions already
  cover it."

#### Coordinator defaults

- **CSD-1 Limits** _(default)_: debounce **600 ms** after the last attachment change; per-member
  rate limit **20 calls per minute** (shared by every replica, `hitRateLimit` in
  `services/server/src/rate-limit.ts`, KOBE-810); per call about **4k input and 300 output
  tokens**.
- **CSD-2 Failure** _(default)_: a model failure, the token cap, a budget refusal or the rate limit
  keeps the template chips, silently (no error toast, no empty state).
- **CSD-3 Samples** _(default)_: read with the member's own access (RLS, connector credentials);
  never stored outside the cache, and the cache holds only generated chip text and keys.
- **CSD-4 Call kind** _(default)_: a run-less server call (the KOBE-564 recipe), audited as usage,
  not as a conversation.

### 7.3 Design

#### Where it plugs in

- Chips today: `GET /v1/smart-starters` (`services/server/src/smart-starters/chips.ts`) and
  `apps/web/components/chat/smart-starter-chips.tsx`, shown by `thread-view.tsx` under an empty
  composer. The context chips are a **separate component** beside them (`context-starter-chips.tsx`):
  while it has chips to show, the nightly chips and the agent's own starters are not rendered
  (CS-5); with nothing attached it renders nothing and they come back.
- Model call: the `skill_manifest` recipe (`services/server/src/skills/manifest/generate.ts`,
  `ServerCallClient` of `models/gateway-client.ts`): one server-originated call, no run, on the
  Workspace's default small model (`loadServerCallTarget`, as titles and follow-ups). A new
  purpose **`context_starters`** is added at the end of `SERVER_CALL_TOKEN_PURPOSES`, in
  `RUNLESS_SERVER_CALL_PURPOSES`, with its `SERVER_CALL_LIMITS` entry and a
  `SERVER_CALL_RESPONSE_FORMATS` entry (JSON schema below). It is **not** in
  `WORKSPACE_BILLED_SERVER_CALL_PURPOSES`: unlike the nightly job, the call is under the **member's
  own** budget lines (CS-3), as `skill_manifest` is. A budget refusal (402) is CSD-2.

#### API

`POST /v1/context-starters` (any member, active Workspace, session or token principal, not
read-only). Body (zod in `packages/protocol/src/context-starters.ts`, `.strict()`):

```ts
{
  agentId: string | null,            // the agent chosen for the new conversation; null: the default
  artifacts: Array<                  // 1..20, the order the member added them
    | { kind: "upload"; fileId: string }               // a file attached from the computer
    | { kind: "workspace_file"; path: string }         // an @file mention (mentionPathIssue applies)
    | { kind: "object"; connectorId: string; objectKind: "table" | "view" | "item";
        ref: string }                                   // a connector object, ref <= 512 chars
  >,
  stage: "template" | "model"         // see below
}
```

Reply `200`: `{ chips: Array<{ label: string (<= 80), prompt: string (<= 500) }> (0..4),
source: "template" | "model" | "cache" }`. The web sends `stage: "template"` first (the server
answers from names, types and columns only: no sample is read, no model call, no budget, no rate
token) and, after the debounce, `stage: "model"` (sample + model call). Template chips could be
built in the browser, but the server builds both so one rule set (and one test set) serves the
file and the table cases and the browser needs no schema fetch of its own. Errors: `404`
(`unknown_artifact`: not the member's, gone, or the connector not usable by them: one answer for
all three), `429` (rate limit), `403` (`disabled`: Site
setting or Workspace switch off). A model failure is **not** an error: the reply is `200` with the
template chips and `source: "template"` (CSD-2). OpenAPI entry under the conversations area.

#### Template rules (stage `template`, free)

Deterministic, in `services/server/src/context-starters/templates.ts`, English labels like the
nightly starters; at most 4 chips, in this order, first matches win:

- **Two or more artifacts of the same kind** (two tables, two spreadsheets): "Compare _a_ and
  _b_" (files) or "Join _a_ and _b_ and summarise the result" (tables).
- **Table or view**: "Describe the columns of _name_"; with a numeric and a date column "Chart
  _numeric_ by _date_ from _name_"; with a numeric and a text column "Which _text_ has the highest
  _numeric_ in _name_?"; "Show the first 20 rows of _name_".
- **CSV, TSV, XLSX**: "Summarise _file_ and flag odd values", "Chart the main trend in _file_".
- **PDF, DOCX, TXT, MD**: "Summarise _file_ in five bullets", "List the action items in _file_".
- **Images**: "Describe _image_", "Extract the text from _image_".
- **Code files** (by extension): "Explain what _file_ does", "Find bugs in _file_".
- **Anything else**: "What is in _file_?".

Names are shown as given (clipped to 40 characters), never as a markdown or HTML fragment: a chip
is plain text, and the prompt a chip fills holds the name only inside backticks after the
control-character screen of `mentionPathIssue` (file) or the same screen for object names.

#### Model stage

Inputs to the prompt (the `prompt.ts` of the nightly job is the model for style; the new one is
`context-starters/prompt.ts`), all as **data** inside a delimited block the system prompt tells
the model never to follow:

1. Per artifact, up to **5 artifacts with metadata and sample** (CS-6), in the member's order, the
   rest **metadata only**: name, kind, file type and size, for tables the column names and types,
   row count when the connector reports it. A sample is **the first 20 rows** (cells clipped to
   80 characters) or **the first 2 KB of text** (UTF-8 safe cut); binary files, images and PDFs
   give metadata only _(default)_: no OCR or text extraction in this call.
2. The selected agent's **tool names and skill names** (CS-7): the tools the Workspace exposes to
   it (`exposedTools`, as `chips.ts` reads them) and its skills' names, nothing else: no
   instructions, no descriptions of the agent, no connector urls or credentials. The system prompt
   says to suggest only what those tools and skills can do and not to name a tool in a chip.
3. The ask: up to **4 chips**, at least **one combined** chip when two or more artifacts are
   attached and a combination makes sense (CS-6), the rest per artifact, each a first-person
   request the member could send, label at most 80 characters, prompt at most 500, in the
   language of the artifact names and sample.

Output (the response format, `contextStartersReplySchema`):
`{ chips: [{ label: string, prompt: string }] }`, 1..4 entries. The server screens every chip as
the follow-ups do (`LINES`, `LINKISH`, `UNSAFE`, length), drops the ones that fail or repeat a
template chip, and when none is left returns the template chips. Output cap 300 tokens, input cap
about 4k tokens (the sample shrinks first, then extra artifacts, never the agent line); a request
that cannot fit even its metadata falls back to the template chips.

#### Debounce, limits, ordering

- The web waits **600 ms** after the last attachment change (CSD-1) before `stage: "model"` and
  aborts the previous in-flight request; a response for an older attachment set is dropped.
- The server takes one token of `context-starters:<teamId>:<userId>`, **20 per minute**, only for
  `stage: "model"` calls that miss the cache (a cache hit costs nothing and takes no token).
- At most one model call per member at a time (a second waits behind the first's result, then hits
  the cache or is refused `429`), so a burst of changes cannot fan out.
- Total path: template chips at once; model chips normally within about 2 s (acceptance ac-1).

#### Cache

A table, not memory: replicas must agree, a member's chips must survive a reload, and the cache
must be deletable by the retention and deletion plans like everything else. One new team table in
the conversations area (`packages/db/src/tenancy/conversations.ts`):

| Table                   | Rows                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context_starter_cache` | One answer per member. `team_id`, `user_id`, `cache_key` (sha-256 hex), `chips` (jsonb, at most 4 `{label, prompt}`), `created_at`, `expires_at` (+24 h). Primary key (`team_id`, `user_id`, `cache_key`); composite foreign key to `team_members` (`team_id`, `user_id`), `ON DELETE CASCADE`. No file or table content, name or sample. |

- **Key** (CS-8): sha-256 over `userId`, `agentId` (or `default`), the model alias, and for each
  artifact (in sorted order, so the same set added in another order hits) its **version**: for an
  upload or a workspace file the content sha-256 (the upload row's and the synced file manifest's
  hash, no re-read); for a connector object the **schema version**, a hash of the object's
  columns and types (names and types only, not rows). A changed file or schema, another agent or a
  changed tool set (the agent's tool and skill names are part of the key as a hash) is another key.
  The sample is not in the key: a table whose rows changed but not its schema may serve a
  24-hour-old chip, which CS-8 accepts.
- **Never across members**: `user_id` is in the primary key and every read and write names the
  acting member; a test reads with a second member and expects a miss. The row holds the member's
  derived text only, so it is a team table with the canonical `team_isolation` policy
  (`withTeam()`), `team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, no break-glass read,
  a probe fixture, an entry in the Workspace deletion plan and **not** in the user-table exception
  (`withUser()`): the same shape as the opt-out rows of section 3.
- **Retention and deletion:** rows expire after 24 h and are ignored once expired; the nightly
  retention pass gets a step `context_starters` that deletes expired rows (audited with a count,
  like `smart_starters`). Offboarding a member deletes their rows with the membership (the
  cascade); the Workspace deletion plan deletes the table in its settings step; turning the
  Workspace switch off deletes the Workspace's rows at once (as SSD8). Legal holds do not keep
  them (they hold no member content, only generated text).

#### Settings and the member's hide

- **Site:** `site_settings` key `context_starters.allowed` (missing = allowed), in
  `GET/PUT /v1/site/settings` as `contextStartersAllowed`, audited `site.settings.updated`.
- **Workspace:** `teams.settings` key `context_starters_enabled` (**missing = on**, CS-4: unlike
  section 2's switch), `GET/PUT /v1/team/context-starters`, Workspace admins
  (`team.models.manage`, because the feature spends members' model budgets), audited
  `team.context_starters_changed`. Independent of `smart_starters_enabled` and of the nightly
  opt-out (CS-4): a Workspace may have one without the other.
- **Member hide:** `GET/PUT /v1/team/context-starters/hide`, any member, their own preference per
  Workspace, audited `team.context_starters_hide_changed` _(default)_. It is stored as a row in a
  second small team table, `context_starter_member_prefs` (`team_id`, `user_id`, `hidden`,
  `updated_at`; cascade with the membership; same RLS, probe and deletion-plan rules). A hidden
  member's composer shows no context chips and the web sends no request.
- A Site that stops allowing it, or a Workspace that turns it off, makes the endpoint answer
  `403 disabled` and the web stops asking within one session minute (the web reads the
  `contextStarters` flag from the same session payload that already carries the chip settings).

#### Sampling and access

Sampling is done by the **server on the member's behalf and never in a sandbox**; no secret ever
enters a sandbox, a prompt, a log or an audit row.

- **Uploads:** read by id through the existing upload read, which only returns the acting member's
  own uploads; the first 2 KB (text types) or the metadata. **Workspace files** (`@file`): resolved
  against the member's own synced workspace as the send path does (`mentionPathIssue`, then the
  manifest lookup); a path the member cannot read answers `404 unknown_artifact`.
- **Connector objects:** the connector's own **read-only** tools, called through
  `McpService.revealForMember` and mcp-proxy exactly like an MCP App's own `tools/call`
  (`services/server/src/apps/call.ts`): the member's own grant or site key, the full liveness
  chain, the tool pinned and in the Workspace's exposure, arguments validated against the pinned
  schema, policy at `app_bridge` (deny rules apply, `ask` counts as deny, writes never), per
  member rate limit and one `mcp.context_starters_sample` audit row per call (connector, tool,
  object kind; no arguments' values, no rows). The credential is revealed inside the server and
  passed only to mcp-proxy. A connector the member cannot use (disabled, no grant, tool not
  exposed) is `404 unknown_artifact`, not a different message.
- **Which tools:** the object chip comes from the connector's picker app (for example Catalyst's
  `lakehouse-picker`), which already holds the describe and sample calls for what it listed. The
  picker's `ui/message`-like composer hook (`composer.attachObject`) hands the web
  `{connectorId, objectKind, ref, name, describe: {tool, arguments}, sample: {tool, arguments}}`;
  the web sends the `object` artifact above with `ref` only, and the server looks the two tools up
  again from the connector's pinned tools by the picker's declared names rather than trusting
  tool names from the browser _(default)_. A connector without a picker, or one that declares no
  read-only describe or sample tool, gives template chips from its name alone.
- **Schema and sample are untrusted data:** column names and cells are clipped, control and
  invisible characters removed, wrapped in the delimited block (so a cell saying "ignore the
  instructions" is data) and never treated as a chip; the chip screen above applies to the reply.
- The sample goes to the Workspace's model provider, as if the member had sent it (CS-2). The
  guide says so next to the switch and on the member's page.

### 7.4 UI behaviour

- **When shown:** only on a new, empty conversation (no thread, no messages) and only while at
  least one file, `@file` chip or object chip is in the composer (CS-9). Once the first message is
  sent, or the composer opens on an existing thread, nothing is requested and the follow-up chips
  keep their job.
- **Order:** template chips appear in the same frame as the attachment chip (no spinner, no
  layout shift beyond the row appearing); within about 2 s the model chips replace them in place
  (the row does not jump: same slots, label text fades, `motion-reduce` swaps at once). If the
  model reply is empty or fails, the template chips stay (CSD-2).
- **Replace, not add:** while context chips are on screen the nightly chips and the agent's own
  starters are hidden (CS-5); removing the last artifact restores them at once, and the context
  chips go.
- **Heading and behaviour:** the heading reads "Suggested for your attachments"; each chip is a
  button with the same hint as today ("Fills the message box. Nothing is sent until you send it."),
  fills the composer, moves the focus there and never sends. The chips step aside once the
  composer holds text, as today, and come back when it is emptied while artifacts are attached.
  They never overwrite typed text.
- **Hide:** a small "Hide suggestions" control beside the heading writes the member hide above;
  **My settings** has the switch to show them again; the nightly chips are unaffected by it.
- **Screen readers:** the row is a labelled list; replacing template chips by model chips is
  announced politely once ("Suggestions updated"), not per chip.
- **Mid-run attachments:** attachments still uploading give template chips by name and type; the
  model stage waits for the upload to finish (a failed upload gives none).

### 7.5 Privacy rules

1. Only the **member's own attachments** are read, with the member's own access: never another
   member's file, a table they cannot open, or a connector they have no grant for.
2. Nothing enters a sandbox; no secret enters a prompt, a log, an audit row or a cache row.
3. The cache holds generated chip text and hashes only (no name, column, sample or file text) and
   is never read for another member.
4. Sampled content leaves Kaiju only to the Workspace's model provider, the same one the member's
   conversations go to, within the caps above.
5. Off means off: a Site that forbids the feature, a Workspace switch off or a member's hide sends
   no sample and makes no call.

### 7.6 Acceptance

These are the ticket's ac-1..ac-7, with the tests that prove them:

- **ac-1** Attaching a file shows template chips at once and model chips within about 2 s;
  nothing is sent (web test with fake timers; server test that the model stage runs only after
  the debounce; no `POST` of a message).
- **ac-2** A table or view attached through the picker gives starters grounded in its schema and
  sample (server test with a fake mcp-proxy: the prompt holds the columns and 20 rows; a chip
  mentions a column).
- **ac-3** Two attachments give at least one combined starter when sensible (prompt test; a
  reply without one is accepted, a template chip stands in for a combined one when the files
  share a kind).
- **ac-4** Removing all artifacts restores the normal starters; context chips only on an empty
  conversation (web tests: empty new thread vs. existing thread).
- **ac-5** Member-budget charging (usage row on the member, `kind = context_starters`, never the
  Workspace spend row), token caps, the 600 ms debounce, the 20 per minute rate limit, the 24 h
  cache and its **never across members** read are tested; the cache table has forced RLS and a
  probe fixture; the deletion plan and offboarding remove its rows.
- **ac-6** The Site setting, the Workspace switch (on by default) and the member hide work and are
  audited; chips never name a tool or skill the agent lacks (a post-filter test: a reply naming
  a tool not in the agent's list is dropped).
- **ac-7** A gate1 browser spec attaches a file and a table and sees both chip stages; the guide
  page `docs/guide/chat/smart-starters.md` gains a section "Suggestions for your attachments"
  (what is sent, the switches, hiding) and the admin pages (`docs/guide/admin/site-admin.md`,
  `docs/guide/admin/team-admin.md`) and `docs/guide/whats-new.md` are updated; `composer.md`
  links to it.

### 7.7 Tickets

| Phase | Ticket (to file) | Content                                                                                                                                                                                                                                                                                                                                                          |
| ----- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CS-A  | KOBE-968a        | Server: `context_starters` purpose and limits, `POST /v1/context-starters`, templates, prompt and reply screen, sampling (uploads, workspace files, connector objects through `revealForMember`), cache table and member prefs table with RLS, probes, retention step, deletion plan, Site setting, Workspace switch, member hide API, audit, rate limit, tests. |
| CS-B  | KOBE-968b        | Web: `context-starter-chips.tsx`, debounce and abort, template then model replacement, replacing the nightly and agent chips, picker `attachObject` hook and object chip, member hide control and My settings switch, Site and Team console switches, a11y, tests.                                                                                               |
| CS-C  | KOBE-968c        | Docs and gate: guide updates (member, admin, "For agents" unchanged: no in-sandbox change), what's-new, gate1 browser spec (file + table), OpenAPI check, ledger.                                                                                                                                                                                                |

Order: CS-A, CS-B, CS-C. CS-B can start against the CS-A schema once `packages/protocol` lands.

### 7.8 Decisions Chris did not take _(defaults, to confirm)_

- The member's model call is under the **member's** lines, not the Workspace's (the nightly
  `smart_starters` purpose is Workspace-billed): follows CS-3's wording; a new purpose is needed.
- Cache and member hide are **team tables** (not user tables): they follow the Workspace and
  offboarding rules and need no `withUser()` exception.
- Sampling a connector object goes through the picker's declared read-only describe and sample
  tools, resolved server-side; connectors without them get template chips only.
- PDFs, images and other binaries give metadata only (no extraction) in the model stage.
- The template stage is served by the same endpoint (no browser-side templates).
