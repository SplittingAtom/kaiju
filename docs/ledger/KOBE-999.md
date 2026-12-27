# KOBE-999: LP-C: member pages, list-first screens with + create panels and icon row actions

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #950)
- **Branch / worktree:** `kobe-999` in `../Kaiju-wt999`
- **Depends on:** KOBE-997's shared pieces (on main: `ListSection`, `ListEmpty`, `EntityPanel`,
  `IconButton`, `RowName`). KOBE-998 (Team console) ran in parallel; none of its files touched.

## Plan

The KOBE-997 page pattern (`components/admin/site/invites-page.tsx`) on the six member screens.

- `/me/projects`: "Projects (N)", + **New project** (side panel with the project form and the
  audience hint), **Show archived projects** beside the heading, empty state with a labelled
  button. The name stays a link to the project page (its details are a full page).
- `/me/projects/[id]`: **Members (N)** with + **Add a member**, a pencil icon **Change the role of
  <name>** (panel with **Project role** and **Save role**) and a red **Remove <name>** icon;
  **Transfer ownership** stays a form below the list (a page-wide action, as KOBE-997's Site
  roles). **Files (N)** with + **Add a file** (panel: file, folder, **Upload file**) and a red
  **Delete <path>** icon. The Actions column only appears for those who may act.
- `/me/memory` (Memories tab): each group is a `ListSection` ("Only in this workspace (N)", "N+"
  while more pages exist) with a + (**Add a memory**; **Add a memory for all my workspaces**
  starts with Use in all my workspaces ticked); one EntityPanel holds the add form, which closes
  on save. Row actions are the shared `ItemRow`'s.
- `/me/skills?tab=workbench`: "Drafts (N or N+)", + **New draft** opens start / upload / import
  in a panel; a start closes the panel and opens the draft (`useOpenDraft` calls the panel's
  close through a context). **Open beside chat** is an icon in the row.
- `/me/schedules`: "Your schedules (N)", + **New schedule**; the prompt is a `RowName` opening
  the details (agent, repeats, status, next/last run, email) with **Edit**; Edit, Pause/Resume and
  Delete are icons (names unchanged: "Edit schedule <prompt>" …). The admin-paused Resume is
  `aria-disabled` with "Only a team admin can resume this schedule." as its description.
- `/me/connectors` (LP-6): **Connectors (N)** table: connector name (`RowName`), **For all
  Workspaces** and **This Workspace** status badges (Key set / Signed in / Sign-in needed / Not
  set; "Not offered" when the connector has no Site credentials; "Using your Site credential." /
  "This Workspace needs its own credential." under This Workspace when it has none of its own),
  organisation-provided connectors say so across both columns. The name opens the panel with the
  existing key and sign-in forms for both scopes (`MemberConnectorCredentials`, was the card).
  The panel shows the mutation outcome; the page's status line is hidden while it is open and the
  outcome is cleared on close (no repeat). A sent key marks the form saved (`markSaved`), so
  closing after a save does not ask to discard.
- Shared test helper `lib/testing/axe.ts` (`expectNoAxeViolations`).

## Decisions

- Project members: no details view (LP-5) for a person; the row holds only name, role and date,
  so the edit icon is the only way in. Connectors: the name is the only opener (the panel is both
  details and editing), no extra icon.
- My memory row editing stays inline for now: `ItemRow`/`item-row-parts` are being changed by
  PR #939 (KOBE-997 sso-holds: icons and an `onEdit` hook with `ItemEditPanel`). Once #939 is on
  main, passing `onEdit` from `ScopeGroup` moves Edit into the panel (follow-up, small).
- Workbench count: "N+" while a further page exists, as KOBE-997's paged lists.

## Docs

- Guide: `files/workspaces-and-projects.md` (Projects: list, members, files), `agents/agents.md`
  (Schedule an agent), `agents/skills.md` (Workbench), `connectors-and-apps.md` (My connectors
  list and panel), `memory.md` (Your memories: count and +).
- Release note: `docs/release-notes/2026-12-14-2012-member-pages-lists.yaml` (member).

## Evidence (acceptance criteria → test or command output)

- Component tests (count in heading, + opens the panel, Escape and focus return, empty state's
  labelled button, details → Edit, danger variant, aria-disabled with description, axe):
  `components/projects/projects.test.tsx`, `project-roles.test.tsx`,
  `components/skills/skills-page.test.tsx`, `components/me/my-schedules.test.tsx`,
  `my-connectors*.test.tsx`, `my-memories.test.tsx`.
- `vitest run components/me components/projects components/skills components/memory
components/admin/memory-consoles.test.tsx`: all pass; `tsc --noEmit`, eslint, prettier clean.
- Browser specs updated, not run here (no gate1 deploy in this ticket): `connector-oauth`,
  `memory-editor`, `workspaces` (Add a file), `skill-manifest`, `workbench-tabs`,
  `skills-workbench` (new `support/workbench.ts` `startBlankDraft`).
