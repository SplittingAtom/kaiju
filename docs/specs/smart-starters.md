# Kaiju — Smart Starters (Workspace suggested conversations)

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
