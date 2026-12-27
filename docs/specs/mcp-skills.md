# Skills over MCP: use the skills that connectors ship (KOBE-983, MCP-2)

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-1016..1020 (MS-A..MS-E; spec KOBE-983, PR #966), KOBE-1027; PRs #967, #970, #975, #978, #980, #985.
> - **Diverged from this spec:** KOBE-1020: the skill origin rides in `parent_ref`, not a new `skill_drafts.origin` column; KOBE-1018: fetch checks and override reasons are recorded differently from the separate review events of the spec; KOBE-1020 left out the §9 'turned off in N Workspaces' Catalog line; KOBE-1027 built it through a new tenancy exception.
> - **Decisions changed later:** CLAUDE.md exception KOBE-1020/1027 (user-approved 2026-12-20): `connector_skill_optout_summary`.
> - **Open:** none. The status line below ('nothing is built') is out of date.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: decisions answered by Chris 2026-12-16 (MS-1..MS-9, §13); spec only, nothing is built
before approval. Lane: MCP-2 of the MCP lane (after MCP-1a/1b, KOBE-1011/1012, both
merged), before MCP-3..6.

## 1. Problem

MCP servers can now ship Agent Skills next to their tools through the Skills extension
(`io.modelcontextprotocol/skills`, SEP-2640, Final). Claude and Claude Code load them in beta
(since 2026-11-24), and vendors ship them so the agent knows how to use their tools well (a
"how to build a report with our API" skill next to the API tools).

Kaiju reads only two things from a connector: its tools and the `ui://` templates those tools name.
mcp-proxy refuses every other `resources/read`, and D27 lists MCP resources as "later". So a
connector's skills are invisible: the agent gets the tools without the instructions their authors
wrote for them, and a Site admin who wants them has to copy them by hand into the Workbench, after
which they never update.

Goal: a Site admin can review, approve and roll out the skills a connector ships, with the same
guarantees Kaiju gives tools, templates and its own skills: pinned by hash, drift held for
re-approval, scanned, versioned, enabled per Workspace, and never fetched by the sandbox.

## 2. Sources

- SEP-2640 (Final, created 2026-04-23): https://modelcontextprotocol.io/seps/2640-skills-extension
- Extension overview: https://modelcontextprotocol.io/extensions/skills/overview
- Full extension text (beta, against base revision 2026-07-28):
  https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx
- Extension negotiation and client support matrix:
  https://modelcontextprotocol.io/extensions/client-matrix (Claude's Skills cells are still
  blank there; ChatGPT, Cherry Studio, fast-agent, MCP Inspector and Microsoft Agent Framework are "Partial")
- Claude changelog, Skills over MCP beta (2026-11-24):
  https://claude.com/changelog/mcp-servers-now-deliver-skills
- Claude Code docs, "Use skills from MCP servers":
  https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers
- MCP 2026-07-28 base protocol and Kaiju's compatibility work: `docs/ledger/KOBE-990.md` (spike,
  D-1..D-7), KOBE-1011 (dual-era upstream client), KOBE-1012 (stored protocol per connector).
- Kaiju's template pinning pattern: `docs/specs/mcp-apps-host.md` §5.

## 3. What the extension provides

**Negotiation.** A server that supports skills declares both `capabilities.resources` and
`capabilities.extensions["io.modelcontextprotocol/skills"]` in its `server/discover` result. The
only setting is `directoryRead` (default `false`). Clients call `skills/list` / `skills/get` only
after seeing that declaration, and declare the extension in the `extensions` field of
`_meta["io.modelcontextprotocol/clientCapabilities"]`. The extension is specified against base
revision **2026-07-28 or later**: it has no legacy-era (`initialize`) form.

**Methods.**

| Method                     | What it returns                                                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills/list`              | Paginated (`cursor`/`nextCursor`) skill entries, plus `resultType: "complete"`, `ttlMs`, `cacheScope`. May be empty or partial.                       |
| `skills/get`               | `{ uri }` → `result.skill`, the same entry shape. MUST answer for every skill the server serves, listed or not. Unknown URI: `-32602`.                |
| `resources/read`           | The bytes of one skill file (`SKILL.md` or a supporting file), as `text` or `blob`.                                                                   |
| `resources/directory/read` | Optional (`directoryRead: true`): direct children of a directory URI. Never extends a skill's manifest; meant for dynamic skills and non-skill trees. |

**Skill entry.**

- `uri`: the `SKILL.md` URI, conventionally `skill://<path>/SKILL.md` (other schemes allowed).
- `frontmatter`: every YAML frontmatter field, verbatim, including `name` and `description`.
- `resources`: the complete file manifest, `[{uri, digest: "sha256:<hex>", size}]` with
  `SKILL.md` included, or the string `"dynamic"` for generated content (no integrity). No
  `resources` at all is invalid and MUST NOT be loaded.

A skill's identity is (host's label for the server, `uri`). Names are labels, not unique, and an
MCP skill MUST NOT silently shadow a same-named skill from any other origin. The `SKILL.md`
parent directory's last segment MUST equal `name`.

**Host rules that shape this spec** (MUST unless noted):

1. Verify every file's byte size and SHA-256 against the retained manifest, and compare the
   fetched `SKILL.md` frontmatter field by field with the entry's. Reads are limited to URIs in the
   manifest; anything else is a verification failure.
2. Persisted approval binds to the full set of `{uri, digest}`. Any change, addition or removal
   revokes it until approved again.
3. Do not fetch files ahead of need: "including on connection, listing, or approval" (see MS-4).
4. Treat skill content as untrusted input; show the model its origin; never honour
   `allowed-tools` or other permission-widening frontmatter without explicit per-skill approval;
   no host-side code execution without explicit per-skill approval.
5. Resource reads driven by a skill stay on its originating server; servers are identified by a
   host-assigned label, never `serverInfo.name`.
6. Nested `SKILL.md` files are not active skills unless separately approved.
7. Caches are writable only by the host and immutable (or re-verified on every read), kept out of
   filesystem-skill discovery paths, and keep the MCP origin after restarts.
8. Support skills up to **512 files and 16 MiB** each (servers SHOULD NOT exceed them); a host
   that declines a larger one SHOULD say why. Hosts MAY decline `"dynamic"` skills.

**How Claude consumes them (for comparison).** Claude Code names a connector skill
`<server>:<skill>` in the `/` menu. Outside auto/bypass mode each new version needs the user's
approval before first load ("Allow this version" until the files change). Org admins turn Skills
over MCP on per organization and can restrict a connector to "Always ask" or "Blocked".
Anthropic scans skills of Directory connectors (and custom connectors when the org keeps scanning
on); a version loads only after it passes. Claude shows up to 100 skills per server, accepts
16 MiB / 512 files per skill, and refuses `.zip` archives and system files. Anthropic's guidance
to server authors is to serve a skill over MCP when its content depends on the user's account,
and to put it in a plugin when it is the same for everyone.

## 4. Where this sits among the decisions

| Decision                   | Relation                                                                                                                                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D27** MCP                | Amended a second time (the first was `ui://` templates, mcp-apps-host Q1), with the wording of MS-9 (approved by Chris 2026-12-16). Resources stay unavailable to Pi; no data is read through `resources/read`.                                                                                          |
| **D22** Skills             | Connector skills become Catalog skills with a new publisher, installed automatically in every Workspace that has the connector on (MS-2), with a Workspace opt-out. They reach the sandbox through the existing bundle route (`run.start` refs, `locateBundle`) and obey the blocklist and the resolver. |
| **D29** Policy             | Unchanged. A skill grants nothing: its `allowed-tools` is ignored (as for every Kaiju skill), and tool calls it prompts are decided like any other.                                                                                                                                                      |
| **D31** Audit              | Pins, drift, reviews, approvals, rejections and copies of connector skills are audited (§10).                                                                                                                                                                                                            |
| **D32** Skill evals        | Evals are optional for connector skills (MS-5).                                                                                                                                                                                                                                                          |
| Tenancy                    | The new table is site-wide (no team data), listed under `siteWide` in `tenancy/connectors.ts`; Workspace installs use the existing team tables.                                                                                                                                                          |
| MCP-1 (KOBE-990/1011/1012) | Required: the extension exists only in the modern era. The stored protocol (`connectors.protocol_era`, `protocol_discover`) tells the server whether a connector declares the extension, with no extra round trip.                                                                                       |

## 5. Mapping connector skills onto Kaiju's skill model

Today Kaiju has three homes for a skill: **team skills** (versions reviewed by a team admin),
**personal skills**, and the **Site Skill Registry / Catalog** (`registry_skills`, publisher
`maintainer` or `kaiju`, installed per Workspace with an access level, Default tag installs it
everywhere). Imports from Git or a zip URL (KOBE-344) become a private Workbench draft and never
update.

### 5.1 Where they live (MS-1, Chris 2026-12-16)

A connector skill is a **Catalog skill bound to its connector**:

- a `registry_skills` row with a new publisher `connector` and a `connector_id`; its versions are
  `registry_skill_versions` rows whose `source` records `{connector_id, uri, manifest_hash}`;
- it updates only through the connector's refresh and a Site admin's re-approval (§6); there are no
  maintainers and no Registry submissions for it;
- the Catalog shows it with a **From connector _X_** badge; nobody installs it by hand: it is
  installed automatically wherever its connector is on (§5.2, MS-2);
- **Copy to Workbench** makes an ordinary private draft from an approved version (through the
  governed-import code path, `origin: {kind: "connector", connector_id, uri, manifest_hash}`), for
  admins who want to own and edit a copy. The copy is detached: it never updates.

### 5.2 Who sees them (MS-2, MS-8, Chris 2026-12-16)

"Automatic with connector": a connector's approved skills follow the connector into every
Workspace that has it on.

1. **Site admin** sees every skill the connector lists, its state and its review (§6, §9), and is
   the only one who approves, rejects or re-approves.
2. **Install is automatic.** A connector sync, modelled on the Default sync (KOBE-314:
   idempotent per-team steps inside `withTeam`, resumable), keeps `team_skill_installs` in step:
   - a skill's **first approval** installs it in every Workspace that has the connector on;
   - **turning the connector on** in a Workspace (and a new Workspace that turns it on) installs
     all its approved skills there;
   - **turning the connector off**, the connector's soft-delete or removal, and a skill going
     `gone` or being rejected after approval remove those installs (the rows, not just the runs);
   - installs use a new origin `connector` (next to `team` and `default_tag`), access **On by
     default (members may turn it off)**, pin mode `latest` (every re-approval reaches every
     Workspace at its next run, MS-3), and `installed_by` null with the system actor in the audit.
   - A Workspace's own unarchived skill with the same Kaiju name is never replaced: the sync skips
     that Workspace (as the Default sync does) and the Workspace admin sees the conflict.
3. **Workspace admins can only switch a skill off** for their Workspace: **Turn off in this
   Workspace** writes the existing sticky opt-out (`team_skill_optouts`, with an optional reason)
   and removes the install; **Turn on again** clears it and installs. They cannot change its
   access or version, and cannot install a connector skill anywhere the connector is off. The
   opt-out is **kept when the connector is turned off and on again**: it is keyed by the Catalog
   skill, which is never deleted, and an admin's "we don't want this skill" is about the skill,
   not the connector. It is also kept across re-approvals and a skill that goes `gone` and comes
   back at the same URI (same Catalog skill). It is dropped only with the Workspace.
4. **Members** see it in **+ → Skills** and **Mine → Skills in your runs** like any On-by-default
   skill and may turn it off for themselves (`member_skill_enablements`).
5. **At run time** the resolver also requires the connector to be usable by the member in that
   run (MS-8): on in the Workspace, not turned off in the conversation, and the member has the
   credential it needs (Site key, Workspace key or their own). Otherwise the skill is left out,
   as an unapproved version is, and **+ → Skills** shows it greyed with the reason ("needs the
   HubSpot connector"). Agents that name the skill get it under the same rules.

Removing the connector also archives its Catalog rows (versions stay for history and audit).

### 5.3 Naming (MS-6, Chris 2026-12-16)

Kaiju's skill names are one flat namespace per Workspace (`SKILL_NAME_PATTERN`, no `:`), and the
Catalog's names are unique Site-wide. The Kaiju name is
`<connector-segment>-<skill name>` (the same connector segment `mcpServerSegment` gives tool
names), truncated and de-duplicated with a suffix if needed, shown in the UI as
**HubSpot · crm-report**. The skill's own name and URI stay in the record. Two skills of one
server with the same `name` (allowed by the extension) get distinct Kaiju names from their path
segments; a collision is never resolved silently (rule 3.3 above).

### 5.4 Versioning and pinning (hash per file)

- **Pin** = the entry as listed: `uri`, `frontmatter` (canonical JSON), and the manifest
  `[{uri, digest, size}]` sorted by `uri`. `manifest_hash` = SHA-256 of the canonical JSON of
  `{uri, frontmatter, resources}`. This binds approval to every file's digest (rule 3.2) and makes
  a frontmatter-only change drift too.
- **Per-file hashes.** Kaiju stores the server's `sha256` per file and **recomputes it** over the
  bytes it fetches; a mismatch fails the fetch (`skill_digest_mismatch`) and nothing is stored.
- **Kaiju version.** Each approval of a new manifest makes one immutable Catalog version. Its
  semver is the frontmatter `metadata.version` when it is valid semver and greater than the last
  one, else the next patch number. The package (canonical zip of the verified files) gets Kaiju's
  usual package hash, so the blocklist, hash checks and the sandbox bundle route work unchanged.
- **Runtime bundle.** The bundle the sandbox receives is derived from the verified package:
  `SKILL.md` frontmatter `name` becomes the Kaiju name and `description` gets an origin prefix
  ("From the HubSpot connector (third-party): …", rule 3.4). The approved bytes stay stored as
  fetched; the derived bundle has its own hash, recorded on the version.

### 5.5 Drift and re-approval

The periodic connector refresh (and **Re-probe**) also runs `skills/list` with the probe credential
(`chooseProbeCredential`, KOBE-431), when the stored `server/discover` result declares the
extension. Per skill, against the pin:

| Live listing                          | State                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| same `manifest_hash`                  | unchanged                                                                                                                                                     |
| changed (same `uri`)                  | `drifted`: carries the live entry as `proposed`; the last approved version keeps serving (MS-3, Chris 2026-12-16); a "newer version waits for review" mark    |
| new `uri`                             | `proposed` (never approved yet): not in the Catalog                                                                                                           |
| gone from the listing                 | checked with `skills/get`; if `-32602`, `gone`: the Catalog skill is deprecated and its installs are removed (§5.2); otherwise kept (listings may be partial) |
| changed back to the approved manifest | unchanged again                                                                                                                                               |

Drift joins the existing `connector.drift` event, email and Needs-your-attention card (a new
`skills: {changed, added, removed}` field, names only). A refresh that cannot list skills (auth
wall, `-32603`, too many pages) is `connector.skills_skipped` and leaves the pins alone, as
templates do.

### 5.6 Scanning

When the Site admin opens the review, the server fetches the files (MS-4, §6), builds the canonical zip and runs the existing
`@kaiju/skill-scanner` in the scan pool, exactly as for a save:

- **Pass**: approvable.
- **Caution**: approvable after the Site admin acknowledges each finding (as Registry review).
- **Block**: not approvable; a Site admin override needs a reason (as today).
- **Not scanned yet**: not approvable until the scan finishes.

Rescans after rule changes (`rescan.ts`) cover connector versions like other Catalog versions, with
the same suspension rules. The Site **Skill blocklist** applies by package hash.

Extra checks before the scan: the manifest is complete and within the extension's limits (MS-7:
at most 512 files and 16 MiB per skill, `SKILL.md` at most 1 MiB; the manifest is checked before
any fetch and a larger skill is declined with the reason), every path is a
valid package path (no `..`, no absolute, no reserved names), every URI is under the skill's root
and on the same server, `SKILL.md`'s directory name equals `name`, no `.zip` or other archive,
and the files are UTF-8 text or a `blob` of an allowed kind. `"dynamic"` skills are declined
("generated content can't be pinned"), shown to the admin with that reason.

### 5.7 Evals (MS-5, Chris 2026-12-16)

Optional, not required. A connector skill reaches members after scan and Site approval, like a
team skill after a team admin's review. A Site admin (or a Workspace admin, in their Workspace)
can still run the skill's own `evals/cases.yaml` if it ships one, and the Catalog card shows the
latest scorecard. A required scorecard (as Registry promotion has) would make the Registry team
pay an eval for every vendor update, and an update would wait for it.

### 5.8 How they reach the sandbox

Unchanged path, by construction: the resolver lists the effective skills, `bundleRefsFor` puts
`{name, sha256, size}` refs in `run.start`, and the sandbox downloads only those hashes from the
server's skill route into its agent-owned, read-only store (`services/sandbox-agent/src/skills/store.ts`),
which meets the extension's cache rules (rule 3.7). The sandbox never talks to the connector for
a skill: the Pi-facing `/v1/mcp` endpoint keeps answering `resources/*` and `skills/*` with
"method not found". The sandbox does not need `resources/directory/read`: every file of an
approved skill is in the bundle.

## 6. Review and approval flow

1. Refresh lists skills → new and changed entries appear under the connector's **Review** with a
   count (as tools and templates do).
2. The Site admin opens a skill: name, description, origin URI, file list with sizes and digests,
   frontmatter (with `allowed-tools` and other ignored fields marked "ignored in Kaiju").
   Opening the review fetches every file of that manifest once through mcp-proxy (MS-4),
   verifies size, digest and frontmatter, stores the bytes by digest and starts the scan. Nothing
   is fetched on listing, refresh or approval, and runs never fetch: they use Kaiju's copy.
3. The review shows each file (escaped text; binaries by type and size) and, for a changed skill,
   a per-file diff against the approved version (the Registry review diff component), plus the
   scan verdict.
4. **Approve** names the reviewed `manifest_hash`; a stale hash is refused (as tools). Approve
   creates the Catalog skill (first time) or a new version. **Reject** records the hash: the same
   manifest is not offered again; a later change is.
5. The first approval installs the skill in every Workspace that has the connector on and has
   not opted out (§5.2); a re-approval reaches them all at their next run (pin mode `latest`).

Approval is per skill and per manifest (rule 3.2). A nested `SKILL.md` inside an approved skill is
a file like any other: it is never registered as a skill (rule 3.6).

## 7. mcp-proxy changes

Server-mediated only, on the internal API the server already calls (`/internal/v1/probe`), never on
`/v1/mcp`:

- Declare `{"io.modelcontextprotocol/skills": {}}` in `clientCapabilities.extensions` on internal
  probe and skill requests only (not on tool calls from Pi, which do not use it).
- `skills: true` on the probe request: after `tools/list`, page through `skills/list` (at most 20
  pages and 200 entries, MS-7), return the entries with unknown keys dropped and frontmatter
  bounded (64 KiB serialized per entry).
- New `POST /internal/v1/skill-files` `{connector, uri, files: [uri…]}`: `skills/get` for the URI,
  then `resources/read` for each requested file that is in that entry's manifest. Only URIs listed
  in the manifest, all on the same upstream, with `Mcp-Name` = the URI; nothing else is readable.
  Per-file and per-request byte caps (§8); the proxy checks size and digest, the server checks them
  again.
- The modern client of KOBE-1011 carries the requests; a legacy-era connector has no skills.
- Same address policy, no redirects, response caps, timeouts and metrics as tool calls.

## 8. Security

- **Server-mediated only.** Only the server's probe/refresh and the review fetch call
  `skills/*` and `resources/read`; the sandbox never does, and `/v1/mcp` refuses them.
- **Skill reads only.** `resources/read` is allowed only for a URI in the manifest of the skill
  being fetched, from the same connector. No other resource (data, `file://`, other schemes) is
  ever read. `resources/directory/read` and `resources/list` are not used for skills.
- **Credentials.** Lists and fetches use the connector's admin credential, the probe credential
  (site key, else the pinning admin's key). No member credential is ever used for skills (MS-8,
  Chris 2026-12-16). Credentials never appear in skill
  rows, logs or spans.
- **No secrets in skills.** The scanner's secret rules apply; a skill whose files contain a
  credential-like string is Caution or Block as usual. Skills are site-wide data: they must not be
  per-user content (MS-8).
- **Size limits.** Enforced from the manifest before any fetch (count and sum of `size`), again on
  each file read, and by the existing sandbox caps (`SKILL_BUNDLE_MAX_BYTES`, `MAX_SKILLS_BYTES`).
- **Untrusted content.** The origin prefix tells the model where the skill came from; the
  system prompt's skills section already says skills grant nothing. `allowed-tools`, hooks and any
  frontmatter that would widen permissions are ignored (Kaiju skills never grant permissions).
  Scripts a skill ships run only in the gVisor/Kata sandbox, through the same tool decisions as
  any command; the Site admin's approval is the explicit per-skill approval the extension asks for.
- **No impersonation.** Connector skills cannot take a Kaiju-reserved name (`kaiju-*` and built-in
  names) and never replace a team or Catalog skill of the same name (§5.3).
- **Integrity at rest.** Stored bytes are addressed by digest; bundles by package hash; the
  sandbox store is agent-owned and read-only to Pi.

## 9. UI touch points

- **Site console → Connectors**: the connector row's **Review** count includes skills; the details
  panel gets a **Skills** section (listed skills with state: Approved vN, Waiting for review,
  Changed, Declined (dynamic / too large), Rejected, Gone). The review panel of §6.
- **Site console → Needs your attention**: "Connector skills to review" card (with templates and
  tools, or merged into the existing card).
- **Skills → Catalog**: **From connector _X_** badge and filter; the skill page shows the connector,
  the upstream URI, the version history (each approval) and the Workspaces that turned it off. No
  **Install** button (installs follow the connector). **Copy to Workbench** for Site and
  Workspace admins.
- **Workspace admin → Skills**: connector skills are listed with the badge, **On by default**
  access (not editable) and **Turn off in this Workspace** / **Turn on again** (with an optional
  reason); a name conflict with one of the Workspace's own skills is shown on the row.
- **Workspace admin → Connectors**: turning a connector on or off says how many of its skills it
  adds or removes ("Also adds 3 skills from this connector").
- **+ → Skills** and **Mine → Skills in your runs**: connector skills show like other On-by-default
  skills; one whose connector is unusable in this run is greyed with the reason.
- **Used skill** line in answers: shows the connector label.

## 10. Audit events

New site-wide events, and team events for the installs and opt-outs:

- `connector.skills_pinned` (first listing at pin), `connector.skill_fetched` (review fetch:
  skill URI, manifest hash, file count, bytes; never content),
- `connector.skill_approved`, `connector.skill_rejected`, `connector.skill_declined` (dynamic or
  too large, by Kaiju),
- `connector.skills_skipped` (refresh could not list), and the `skills` field on
  `connector.drift`,
- `skill.catalog.copied_to_workbench` (Copy to Workbench, with the origin),
- team events, in the Workspace concerned: `skill.connector.installed` and
  `skill.connector.removed` (by the connector sync, system actor, with the reason: approval,
  connector on/off, skill gone or rejected), `skill.connector.opted_out` and
  `skill.connector.opted_in` (the Workspace admin, with the reason they gave),
  `skill.connector.name_conflict` (sync skipped the Workspace).

`docs/audit-log.md` is regenerated as usual.

## 11. Docs/guide impact

- `docs/guide/connectors-and-apps.md`: new section **Skills from connectors** (what they are,
  who approves them, that they come with the connector, why one can be greyed).
- `docs/guide/agents/skills.md`: **Where skills come from** adds connector skills; "Why isn't my
  skill showing up?" adds "its connector is not usable here".
- `docs/guide/admin/site-admin.md`: Connectors (Skills section, review flow, states) and the new
  attention card.
- `docs/guide/admin/team-admin.md`: connector skills arrive with the connector; turning one off
  (and on again) for the Workspace; the opt-out survives turning the connector off and on.
- `docs/guide/for-agents/concepts.md` (**Skill**): connector skills carry their origin in the
  description, are third-party instructions, and grant nothing; the agent cannot read connector
  resources itself.
- `docs/guide/admin/audit-log.md` via the generated list.
- A release note per user-visible ticket (MS-C, MS-D, MS-E below).

## 12. Build plan (tickets, not filed)

Each ticket carries its own tests, docs and release note where it is user-visible.

1. **MS-A: proxy skills client** (mcp-proxy). Client capability on internal requests; `skills: true`
   probe option with paging and caps; `/internal/v1/skill-files` with manifest-only reads, digest
   checks, `Mcp-Name`; `/v1/mcp` keeps refusing. Tests against a fake modern upstream (spike
   harness style) and, where they fit, the SEP-2640 conformance scenarios (`sep-2640.yaml`).
   No guide change (nothing visible yet).
2. **MS-B: pin, store and drift** (server, db). Table `connector_skills` (site-wide:
   `connector_id`, `uri`, `name`, `frontmatter`, `manifest`, `manifest_hash`, `state`,
   `proposed`, `approved_version_id`, `declined_reason`, timestamps, `pinned_by`), file bytes in
   the blob store by digest; refresh and re-probe list skills when the stored discover result
   declares the extension; drift states of §5.5; `connector.drift` `skills` field; audit.
   Migration via `db:rebase`. No guide change yet (admin UI comes in MS-C).
3. **MS-C: review, scan and approve** (server + web). Fetch-and-scan, review panel with diffs,
   approve/reject by hash, Catalog publisher `connector`, version creation, runtime bundle
   derivation (name and origin prefix), Needs-your-attention card. Guide: site-admin, connectors.
   Release note.
4. **MS-D: connector sync, opt-out and run-time gating** (server, db, web). Install origin
   `connector`; the connector sync (install on first approval and on connector enable, new
   Workspaces included; remove on connector disable, soft-delete, removal, skill gone or
   rejected; skip on name conflict); Workspace **Turn off / Turn on again** on the sticky
   opt-out; audit events of §10; resolver leaves the skill out when the connector is unusable for
   the member; greyed rows with reasons; Used-skill label; connector removal archives the Catalog
   rows. Guide: skills, team-admin, connectors, for-agents. Release note.
5. **MS-E: Copy to Workbench, rescans and polish.** Copy with origin; rescan coverage; Catalog
   filter; e2e browser spec on gate1 against a fixture MCP server that serves two skills (one
   changes between refreshes). Guide and release note for the copy action.

Order: MS-A → MS-B → MS-C → MS-D → MS-E (MS-E can run beside MS-D).

## 13. Decisions (decided, Chris 2026-12-16)

- **MS-1: Bound, with Copy to Workbench.** An approved connector skill is a Catalog skill bound to
  its connector: it updates with the connector after re-approval and is off where the connector is
  unusable. **Copy to Workbench** makes a detached, editable copy. (Chris 2026-12-16, as
  recommended.)
- **MS-2: Automatic with connector.** Every Workspace that has the connector on gets its approved
  skills automatically (also Workspaces that turn it on later); turning the connector off removes
  them. Workspace admins can only switch a skill off for their Workspace (opt-out, audited). The
  opt-out is kept when the connector is turned off and on again (§5.2 says why). (Chris
  2026-12-16, not the recommendation, which was Catalog installs by Workspace admins.)
- **MS-3: Last approved version keeps serving** while a change waits for review, with a "newer
  version waits" mark. (Chris 2026-12-16.)
- **MS-4: Fetch once when the Site admin opens the review.** A deliberate, documented reading of
  the extension's "no fetch on connection, listing or approval": the fetch is the admin's explicit
  inspection, once per skill version, never on listing or refresh; runs use Kaiju's copy.
  (Chris 2026-12-16.)
- **MS-5: Evals optional.** Scan plus Site approval suffice; a skill's own cases can be run.
  (Chris 2026-12-16.)
- **MS-6: Kaiju name `<connector>-<skill>`**, shown as "Connector · skill"; the original name and
  URI kept in the record; the runtime `SKILL.md` carries the Kaiju name. (Chris 2026-12-16.)
- **MS-7: The extension's limits.** At most 512 files and 16 MiB per skill, `SKILL.md` at most
  1 MiB; larger skills are declined with the reason before any fetch; at most 200 skills listed
  per connector. (Chris 2026-12-16.)
- **MS-8: The connector's admin credential** (the probe credential: site key, else the pinning
  admin's key) for listing and fetching, one Site-wide copy; a skill loads only in runs where the
  member can use the connector. No per-member skill content. (Chris 2026-12-16.)
- **MS-9: D27 amendment approved as written:** "Connector skills
  (`io.modelcontextprotocol/skills`) are read by the server only, through mcp-proxy: `skills/list`,
  `skills/get`, and `resources/read` of files in a listed skill's manifest. They are pinned by a
  hash over each file's digest, drift like tools, are scanned and approved per skill by a Site
  admin, and reach sandboxes only as Kaiju skill bundles. Pi still has no access to MCP resources."
  (Chris 2026-12-16.)

Also decided by this spec: modern era only (the extension has no legacy form); `"dynamic"`
skills declined; `resources/directory/read` unused; `allowed-tools` and other permission fields
ignored; nested skills are never registered; no data `resources/read`.

## 14. Test plan

- **Proxy (unit, fake upstream):** declaration gating (no `skills/list` without the server's
  extension); paging caps; manifest-only reads (an unlisted URI, another scheme, a `..` path and a
  different host are refused); digest and size mismatch; `Mcp-Name` header; oversize responses;
  `/v1/mcp` refuses `skills/*` and `resources/*`; legacy-era connector has no skills.
- **Pin and drift (unit + db):** manifest hash is order-independent and changes with any file
  digest, size, added/removed file or frontmatter field; drift table of §5.5 incl. partial
  listings and `skills/get` for gone; skip on auth wall; audit rows; tenancy guard (site-wide
  table, no team data).
- **Review (db):** fetch verifies digests and frontmatter; Block not approvable without override;
  Caution needs acknowledgements; stale hash refused; reject suppresses the same manifest; dynamic
  and oversize declined with reasons.
- **Connector sync (db):** first approval installs in every Workspace with the connector on and
  none other; turning the connector on installs its approved skills (a new Workspace too);
  turning it off, soft-delete, removal, a `gone` or rejected skill remove the installs; reruns are
  idempotent and resumable; a Workspace skill of the same name is never replaced (skip + audit);
  installs have origin `connector`, access On by default, pin mode `latest`, and refuse access or
  version changes by Workspace admins.
- **Opt-out (db):** **Turn off** writes the sticky opt-out, removes the install and is audited
  with the reason; the sync never reinstalls it, also after the connector is turned off and on
  and after a re-approval; **Turn on again** clears it, installs and is audited; a member's own
  switch-off still works.
- **Runtime (db):** resolver leaves the skill out when the connector is disabled, soft-deleted,
  turned off in the thread or missing the member's credential; new versions reach runs after
  re-approval;
  blocklist by hash; `run.start` refs only approved bundles; the runtime bundle carries the Kaiju
  name and origin prefix; MS-3 behaviour during drift.
- **Sandbox:** no MCP request from the sandbox for skills (proxy metrics/log assertion in the
  run test).
- **E2E (gate1):** fixture MCP server with two skills: Site admin reviews and approves one, it
  appears in the Workspace that has the connector on (and not in one without it), a member's run
  shows **Used skill** with the connector label; a Workspace admin turns it off and it is gone
  from that Workspace's runs, also after the connector is turned off and on; the fixture changes
  a file, refresh shows drift, the old version keeps serving, re-approval moves the Workspaces to
  the new version.
- **Docs:** guide pages and release notes per ticket, checked as usual in CI.
