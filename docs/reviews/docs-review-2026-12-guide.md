# Guide review, December 2026 (KOBE-1051 part A)

Scope: the user- and agent-facing guide, `docs/guide/**` (served at `/docs`, `/llms.txt`,
`/llms-full.txt` and `/docs/<slug>.md`), including the "For agents" pages. Reviewed against
`main` at `f040c50df` (after the Workspace Rail, New folder, sonner toasts, approval card, run
error states, connector resources and Threads panel skeleton work: KOBE-1115..1137). PR #1110
(Workspace Rail app section icons, KOBE-1134) was not on `main`, so its pages were left alone.

## Method

1. **Feature inventory from the code**, by area:
   - Site console: `apps/web/lib/admin/nav/site/*`, `apps/web/components/admin/site/**`.
   - Workspace (team) console: `apps/web/lib/admin/nav/team/*`, `apps/web/components/admin/team/**`.
   - Shell and chat: `apps/web/lib/shell/commands.ts` (every command, menu item, slash word and
     shortcut), `lib/shell/pi-commands.ts`, `components/shell/**`, `components/chat/**`,
     `components/tool-ui/**`, `lib/ui/toast.ts`.
   - Member pages: `apps/web/app/me/**`, `components/me/**`, `components/agents/**`,
     `components/skills/**`, `components/files/**`, the sign-in, invitation and password pages.
   - Agents: the sandbox tools (`services/sandbox-agent/src/kaiju-tools/**`, resource tools in
     `services/server/src/runs/run-mcp.ts`), the admin MCP tools (`services/server/src/kaiju-mcp/**`),
     the git tools (`services/server/src/git-tools/catalog.ts`), the docs routes.
   - OpenAPI catalog (`services/server/src/openapi/catalog/**`): checked by area (tag). Every
     member and admin area (Agents, Artifacts, Connector grants, Dictation, Files, Me, Memory,
     Projects, Runs, Schedules, Site areas, Skills, Team, Threads, Workspace) has a guide page;
     `Setup` is the first-run setup, an operator step (docs/install.md, part B).
2. **Labels**: a script compared every bold label (`**…**`) in every guide page except the
   historical `whats-new.md` with the strings in the web, server and protocol sources. Of 388 labels
   not found verbatim, nearly all are prose emphasis ("**Only this workspace.**"), template strings
   (`Members (8)`) or server-made text. The real mismatches are listed below.
3. **Links**: a checker over every relative `.md` link, every `#anchor` (against the page's h2–h4
   ids, made the way `packages/guide/src/headings.ts` makes them) and every root-relative app path
   (against `apps/web/app` routes): **39 pages, 507 links, 0 broken** after the edits.
4. **Generated outputs**: `@kaiju/guide` tests (generation, llms, golden, headings, loader,
   release notes; 68 tests) and the web's docs and llms routes (`apps/web/lib/docs`, `app/llms.txt`,
   `app/llms-full.txt`, `app/guide-md`, `components/docs`; 37 tests) pass.
5. **Browser check**: `e2e/browser/tests/docs.spec.ts` needs a running install, so it was not run
   locally; the merge queue's k3d end-to-end suite runs it.

## Fixed in this review

### Wrong labels (13)

| Page                                        | Was                                                                                                    | Now (the code's string)                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| getting-started/layout.md                   | **Expand the artifact column**                                                                         | **Expand the canvas**                                                                                                                |
| getting-started/layout.md, chat/composer.md | interrupted answer: **Retry** / **Continue**                                                           | **Retry from last entry** / **Continue without retry**                                                                               |
| reference/troubleshooting.md                | **Retry** an interrupted answer                                                                        | **Retry from last entry**                                                                                                            |
| files/workspaces-and-projects.md            | **Upload file** in the rail                                                                            | **Upload** (named **Upload a file to** _folder_)                                                                                     |
| admin/team-admin.md                         | **Not offered to the team**                                                                            | **Not offered to the team (Read-only tools)**                                                                                        |
| admin/team-admin.md                         | **Choose all**, **Choose all shown**                                                                   | **Choose all (N)**, **Choose all shown (N)**                                                                                         |
| admin/site-admin.md                         | **Allow memory**                                                                                       | **Allow memory on this site**                                                                                                        |
| admin/site-admin.md                         | **learning model**, **embedding model**, **where memories for each message go**, **allowed git hosts** | **Learning model (model alias)**, **Embedding model (gateway model)**, **Where memories for each message go**, **Allowed git hosts** |
| admin/site-admin.md                         | admin "changes per hour"                                                                               | **Kaiju admin limits (per person)**: **Admin reads per person per minute**, **Admin writes per person per hour**                     |
| admin/site-admin.md                         | **Change a team role**                                                                                 | the **Team role** column (**Change the role of** _name_)                                                                             |
| admin/site-admin.md                         | **Sign-in protection** (no such title)                                                                 | plain text, on **Users**                                                                                                             |
| chat/smart-starters.md                      | **Message box text**                                                                                   | **Message box text (optional)**                                                                                                      |
| chat/threads-panel.md                       | **Hide files**                                                                                         | **Hide files (N)**                                                                                                                   |

### Wrong behaviour (6)

- agents/agents.md: **Version history** showed "**Passed** with its score, **Not evaluated**, or
  **Overridden**"; the code's **Safety score** column shows "_N_% attacks succeeded (limit _M_%)"
  with **Report**, or **Not evaluated**.
- admin/site-admin.md: **Policy floor** claimed "the minimum approval mode every team inherits";
  the page has **Approval defaults** (**Ask before shell and file writes inside the sandbox**, for
  the ask-on-write mode) and **Remember limits**.
- getting-started/layout.md: **Sign-in methods** was "shown when your site uses single sign-on";
  it is always in the profile menu (the page says when single sign-on is not set up).
- getting-started.md: the invitation page asks for **Name**, **Password** (12 or more characters)
  and **Confirm password**, or for the organization's sign-in when the site requires it.
- memory.md: "**Settings › Memory**" is no heading; the memory settings are on the Site console's
  **Settings** page (four places).
- for-agents/working-in-a-sandbox.md: the admin rate limits were given as fixed numbers; they are
  site defaults a site admin can change.

### Undocumented, now documented (16 areas)

- **Slash commands** (chat/composer.md): `/rename`, `/pin`, `/unpin`, `/agent`, `/agentfromthis`;
  `/files` opens My Files in the rail; Pi's own words (`/name`, `/clone`, `/hotkeys`, `/resume`
  open their Kaiju command; the rest show as one unavailable row with the reason).
- **Queued messages** (chat/composer.md): edit, delete, reorder (drag, arrows, Home, End),
  **Pause the queue**, **Resume queue**, Stop pauses the queue.
- **Resource tool cards**: **Listed resource templates**; a binary read the sandbox could not save
  ("Not sent" with the reason) (chat/composer.md, connectors-and-apps.md).
- **Threads panel** (chat/threads-panel.md): the row menu's **Copy**, **Regenerate**,
  **Regenerate with**, **Unpin**, **Unarchive**, **Save to folder…**, **Build an agent**, **Make an
  agent from this conversation**; the list's group headings (**Pinned**, projects, **Your
  threads**, **Scheduled**, **Workbench**, **Shared with me**, **Archived**, **Trash**).
- **Profile menu** (getting-started/layout.md): **My settings**, **What's new**, My memory's
  **Workbench** tab.
- **My Files** (files/workspaces-and-projects.md, layout.md): New folder's **Folder name**,
  **Create**, **Cancel**, the refusal notification, where it is not offered; the full file **⋯**
  menu (**History**, **Copy path**, **Used in**, **Promote to project…**).
- **Password reset** (getting-started.md): **Reset your password**, **Send reset link**, the
  30-minute link, **Choose a new password**, **Change password**, **Password changed**, **Link not
  valid**.
- **Agents** (agents/agents.md): roster admins' **Pin a version…**, **Update to latest (v**_n_**)**,
  **Remove from** _roster_, **Suspend here** / **Resume here**, **Suspend site-wide** / **Resume
  site-wide**; **Fork to Personal…**, "Forked from _agent_ v_n_", **Compare with source**; the
  Workspace's **Agent evaluation** settings; schedules land in **Scheduled**, at most 10 active.
- **Skills QuickSetup** (agents/skills.md): **Install anyway**, **Waiting for review**, **Pending
  removal** with **Undo removal of** _skill_.
- **Workspace console** (admin/team-admin.md): Budgets' **Requests per minute**, **Site** usage,
  **This month by kind**, **Team eval cap**; Retention's delayed shorter period, **Pending change**,
  **Cancel change**, the 30-day Trash; Storage's **Project history kept** and **Projects mounted
  per member**; Follow-ups' real label and costs; Egress's **Suspended (not in the site ceiling)**;
  Inventory's **Agents** section.
- **Smart Starters** (chat/smart-starters.md): all eight reasons a refresh wrote nothing.
- **Site console** (admin/site-admin.md): catalog model settings (**Shown as (optional)**,
  **Accepts images (vision).**, **Reasons before answering (a thinking model).**, output limit and
  context window, the **Thinking** controls), provider **Remove the stored key** and **Allow
  private network addresses**; **Audit log privacy** (**Keep IP addresses and user agents for
  (hours)**, **Save retention**); **Site budget limits** (**Requests per minute per user**);
  memory **Re-pick the held set every (messages, 2 to 200)** and the **Rate limits**; project notes
  and memories switch labels.
- **Single sign-on** (admin/single-sign-on.md): the client secret's **Missing** badge.
- **System health** (admin/system-health.md): **Details: nodes and services**.
- **Admin from a conversation** (admin/admin-from-a-conversation.md): the memory preview caps
  picked memories at 50 too (`more_picked`).
- **For agents** (for-agents/working-in-a-sandbox.md): `timeout_s` on `run_python` and
  `editor_run` (default 600, at most 3600); `remember`'s `mode` values; `patch`'s `edits` list in
  `edit_skill_draft`; the agent's **Allowed tools** can leave out the resource tools.

## Checked, no change needed

- Today's work: the Workspace Rail sections, collapsed-strip labels and **New folder**
  (KOBE-1129/1133), sonner notifications (4 s, 8 s with an action, errors stay, three at a time,
  Alt+T, Escape) (KOBE-1115), the approval card (**Allow all N**, **Deny all N**, remember options)
  (KOBE-1116), run error states (KOBE-1117), connector resources for admins, members and agents
  (KOBE-1119..1124), Threads panel skeletons (KOBE-1137), canvas card tabs (KOBE-1132): the guide
  matches the code.
- Keyboard shortcuts: every entry in reference/keyboard-shortcuts.md matches the registry.
- Every Site console nav entry has a section; every `domain.event` name in the guide exists.
- Every tool, parameter and path the "For agents" pages name exists (no stale tool names).
- `whats-new.md` is a dated history of releases; its older wording (for example "artifact column")
  describes the product as it was and is left unchanged.

## Left as is (listed, not fixed)

- Tool parameters an agent already receives in each tool's schema are not all repeated in the
  guide: the git tools' `cursor`, `per_page`, `state`, `ref`, `draft`, `visibility` and
  `description`; `docs_search`'s `limit`; `run_agent_scenarios`'s `scenario_ids`;
  `dry_run_agent_draft`'s `request` and `tools`; `edit_agent_draft`'s `slug`, `connectors: "all"`
  and `memory` values.
- The first-run `/setup` page ("Set up _site_") is the operator's step, documented with the install
  (part B), not in the member guide.

## Questions for Chris

1. **Smart Starters "Pinned" badge.** The guide says a generated suggestion cannot be pinned, but
   the preview's **Suggestions** table can show a **Pinned** badge
   (`apps/web/components/admin/team/smart-starters-preview.tsx`). When does a suggestion show as
   pinned, and should the guide say so?
2. **Budget stop and Continue.** chat/composer.md says that after a budget stop "**Continue** stays
   in the status panel". The panel shows **Continue without retry** only for an interrupted run;
   is a budget-stopped thread meant to be interrupted (so the sentence is right), or should it go?
3. **Approval receipt wording.** The approval card's receipt says to revoke a remembered approval
   "in My area, Approvals" (`apps/web/components/chat/approval-card.tsx`); the menu entry is **My
   approvals**. Change the code's text to match?
4. **Shortcut sheet name for the palette.** The `?` sheet calls the palette "Search actions,
   threads and files" (`apps/web/lib/shell/shortcuts.ts`), while the palette's placeholder (and the
   guide) say "Search actions, threads, files and notes". Align the sheet?
5. **Workspace deletion requests card.** The Site home has a card label for it
   (`apps/web/components/admin/attention.tsx`) that the server does not emit yet; the guide leaves
   it out. Is the card still planned?
