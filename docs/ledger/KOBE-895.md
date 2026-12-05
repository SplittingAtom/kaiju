# KOBE-895: Smart Starters SS-C: chips on the new-conversation screen

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-895-smart-starters-chips` in `../Kaiju-wt895`, started on SS-B
  (`kobe-894-smart-starters-job`, PR #821), brought onto main once #821 merged.
- **Depends on:** KOBE-893 (tables, settings), KOBE-894 (rows). SS-D (KOBE-896) does the admin and
  member controls, the main guide pages and whats-new.

## Plan

- Contract `packages/protocol/src/smart-starters.ts`: `smartStarterChipsSchema` (`{ chips }`, at
  most 4; chip `id`, `kind` `request | project | project_file | connector`, `label` <= 80,
  `prompt` <= 500).
- Server `services/server/src/smart-starters/chips.ts` (`readChips`), route
  `GET /v1/team/smart-starters/chips` in `routes/smart-starters.ts` (any member, `team.read`),
  OpenAPI entry (`catalog/team.ts`, `details/team-admin.ts`).
- Web `apps/web/components/chat/smart-starter-chips.tsx`, under the agent's starters (or the
  general suggestions) in `thread-view.tsx`, new conversations only; session cache 60 s.

## Decisions

- **Served only while active** (Site allows and Workspace on); otherwise `chips: []`. Opted-out
  members still see chips (the opt-out is about counting their conversations, SS2).
- **Order** (SSD4/SSD5): pinned first (an admin's own, then pinned suggestions), then popular
  requests (most members first) and popular resources (most members, then uses) in turn, cut at 4.
  Hidden suggestions are never served.
- **Viewer filtering** (SS3, privacy rule 4) reuses the server's own checks, per request, inside
  the caller's `withTeam()`:
  - projects and project files: `memberProjectIds` (set form of `projectPermissions(...).view`),
    not archived; a file only while it is still in `project_files` (the head files).
  - connectors: `connectedConnectorNames` over `loadTeamConnectorRows` / `loadUserGrantFacts` /
    `loadUsableSiteKeys` (what a run of this member would get: enabled for the Workspace and
    active, the member's own live grant or a usable site key), with at least one exposed tool; a
    tool chip only for a tool `exposedTools` offers.
  - "Restricted project": since KOBE-587 (RV1) every Workspace member reads every project, so
    there is no restricted project to hide. The test covers what a viewer cannot open now: an
    archived project, a file removed from its project, a connector not enabled, a member-key
    connector without the viewer's key (another member with a key sees it), an unexposed tool.
  - **Personal files** never become chips: `smart_starter_resources` takes only project files
    (`smart_starter_resources_ref` check); the test asserts a project-less file row is refused.
- **Chip wording** for resources is fixed text from names the viewer can see anyway: "Ask about
  <project>", "Review <file name>", "Ask <connector>", "Use <tool> from <connector>"; the prompt
  ends open ("Help me with the Plan project: ") for the member to finish. A resource whose prompt
  would pass 500 characters (a very long path) is skipped.
- **Web**: chips fill the composer through `ThreadPrimitive.Suggestion` without `send` and move the
  focus to the composer (the chips leave once it holds text). Section with an `h2` "Suggested in
  this workspace", list labelled by it, each chip described by a screen-reader hint ("Fills the
  message box. Nothing is sent until you send it."). Nothing renders while loading, empty or on
  error; the chips sit below the composer, so they move nothing above them.
- **Guide**: a short "Suggestions in a new conversation" section in `docs/guide/chat/composer.md`;
  SS-D writes the main pages (admin switch, opt-out, what leaves Kaiju) and whats-new.

## Open questions (for Chris or the coordinator)

- Resource chips only fill the composer with text; they do not attach the project or turn the
  connector on for the draft. Attaching could come later.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/routes/smart-starter-chips.db.test.ts` (served only when active, at
  most 4, pinned first, hidden never); `apps/web/components/chat/smart-starter-chips.test.tsx`
  (chips under their heading beside the agent's starters).
- ac-2: same DB test, "resources only for what the viewer can open"; constraint test for personal
  files.
- ac-3: web test: Enter on a focused chip fills the composer, focus moves there, no thread or
  message is created; screen-reader hint asserted.
- ac-4: browser check on gate1: for the coordinator after deploy.
- Unit: `services/server/src/smart-starters/chips.test.ts` (mixing, clipping),
  `packages/protocol/src/smart-starters.test.ts`.
