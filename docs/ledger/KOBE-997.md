# KOBE-997: LP-A: Site console list-first screens with + create panels and icon row actions

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #937, #938, #939); earlier: in review (three PRs, see below)
- **Branch / worktree:** `kobe-997` in `../Kaiju-wt997` (shared pieces + people/teams/safety
  screens); `kobe-997-connectors-models` (absorbs KOBE-973, KOBE-974) and `kobe-997-sso-holds`
  (SSO, holds, break-glass, memory curator), both branched from `kobe-997`
- **Depends on:** none. The two screen-group PRs build on the shared pieces of the first: merge
  the `kobe-997` PR first, then either of the others (each is mergeable on its own after it).

## Plan

Shared pieces first (`apps/web/components/ui/console/`), then the Site screens in three groups.

- `list-heading.tsx`: `ListSection` / `ListHeading` (heading with the count, "Teams (4)", "50+"
  for a paged list with more, and a + `IconButton`), `ListEmpty` (LP-3: message plus a labelled
  create button), `RowName` (an item's name as a button that opens its details, LP-5).
- `entity-panel.tsx`: `EntityPanel` (a `SidePanel` from the right; asks "Discard your changes?"
  before Escape/Close/outside press when a field in it was edited or `useUnsavedChanges(true)` is
  reported inside; a submitted form no longer counts) and `useEntityPanel()` (create / edit /
  details views, the opener for focus return, falling back to the list's + when the opener left
  the page, e.g. the empty state's button after the first create).
- `icon-button.tsx`: console `IconButton` (lucide icon, Radix tooltip on hover and focus,
  `aria-label` that names the item, variants default/danger, `attention` dot whose text joins
  the name, disabled = `aria-disabled` so it stays focusable with its tooltip), `RowActions`,
  `ConsoleIconProvider` (mounted in `ConsoleLayout`; an IconButton outside one mounts its own).
  Not the shell `IconAction`: that one is bound to the command registry (`CommandId`); wrapping
  it would have meant registering every row action as a command.
- `panel-content.tsx`: `UnsavedChangesScope` so `useUnsavedChanges` reports to an EntityPanel.
- `vitest.setup.ts`: a no-op `ResizeObserver` where jsdom lacks one (Radix tooltips use it).

Page pattern (reference: `components/admin/site/invites-page.tsx`): the page's `MutationStatus`
shows `panel.open ? null : mutation.error`; the form in the panel shows the error itself;
success calls `panel.close()` and reloads (the page's status line announces it).

## Screens in this PR (`kobe-997`)

- Invitations: "Open invitations (N)", + "Invite someone"; Resend / Revoke icons.
- Teams: "Teams (N)" (Show filter beside the heading), + "Create a team"; Rename (edit panel),
  Manage members and the team's name (details panel: slug, state, created, Rename, members),
  Delete workspace (danger icon, the existing request dialog), Deletion (icon toggling the inline
  deletion region, unchanged). Members list: "Members (N)" with + "Add existing users to <team>"
  (toggles the search form in place, no nested panel); Take over / Remove icons.
- Site roles: "Owner and Admins (N)", + "Grant Admin" (Owner only); Revoke Admin icon.
  Transfer ownership stays a section (a page-wide action, not a list item).
- Grants (Skill reviewers, Site memory stewards): list with + "Give <grant>", Take icon.
- Egress ceiling: "Custom domains (N)", + "Add a domain"; Delete icon. Presets and site access
  requests unchanged.
- Skill blocklist: "Blocked skill hashes (N or N+)", + "Block a hash"; Remove icon. The list now
  reloads in place instead of remounting, and focus after a removal uses
  `useFocusAfterRemoval` (the remount raced the confirm dialog's focus return).
- Skill tags: "Topic tags (N)", + "Add a topic tag"; Rename (edit panel), Retire / Restore icons.

## Screens in `kobe-997-connectors-models` (KOBE-973, KOBE-974)

- Connectors: columns Name (`RowName`, opens details), Tools, Active (a `Switch`, CR-2), Last
  updated, actions. + "Register a connector"; Edit, Re-probe, Remove icons; Review tools / Apps
  and Site key only when relevant, with the attention dot (CR-1); "Connect your account" for an
  OAuth connector with no tools yet. The detail SidePanel became the EntityPanel's details view
  (`connector-details.tsx`), form and table split out (`connector-form.tsx`,
  `connector-table.tsx`). `?connector=<id>` was not added: it clashes with the OAuth return's
  `connector` parameter. Disabling had no confirmation before and has none now (CR-2 keeps
  today's behaviour).
- Models: tabs Models (default) | Providers, `?tab=providers` (a bad value falls back to
  Models); gateway status and the status line above the tabs; empty Models tab without
  providers says to add one first, with "Go to Providers" (focus moves to its heading). Both
  lists use + panels and Edit / Logo / Remove icons; Logo still opens inline. Forms split into
  `model-catalog-forms.tsx` and `model-provider-forms.tsx`.
- Guide: `site-admin.md` (Models and connectors), `models.md`; release note
  `site-connectors-models-lists`; browser spec `site-connectors-models-lists.spec.ts` (new, not
  run here).

## Screens in `kobe-997-sso-holds`

- Single sign-on providers (name opens details with Edit, new `sso-provider-details.tsx`), SCIM
  tokens (a new token is shown once inside the panel with Copy and Hide), SSO access mappings,
  legal holds (Workspace and the Site-wide hold on Site memory), break-glass for teams and for
  portable memories, and the memory curator (Site, Workspace and member memory pages share it):
  lists first with counts and +, forms in the EntityPanel, icon row actions named after the item,
  danger icons keep their confirmation.
- Archive of a memory has no confirmation (Undo covers it, as before); Deny stays a
  confirmation without a reason field. The member's My memory page has the icons but keeps
  inline editing until LP-C (KOBE-999).
- Known nit: two untitled threads in the break-glass reader share the name "Open thread Untitled
  thread".
- Guide: `single-sign-on.md`, `memory.md`, `team-admin.md` (Workspace memories), `site-admin.md`
  (Governance, Memory); release note `site-sso-holds-lists`; `memory-consoles.spec.ts` updated.

## Decisions

- Accessible names changed where the item now leads the label: "Resend the invitation to <email>",
  "Revoke the invitation to <email>", "Delete workspace <team>" (was "Delete workspace… <team>"),
  "Take over the membership of <name>", "Remove <hash12>… from the blocklist".
- The rename of a team / topic tag moved from inline row editing to the edit panel (LP-1).
- Workspace deletion keeps its inline region and dialogs (KOBE-791 flows and tests unchanged).

## Docs

- Guide: `docs/guide/admin/site-admin.md`: new section "Lists, panels and row actions" and the
  exact labels in People, Teams, Deleting a workspace, Skill tags and Safety.
- Release note: `docs/release-notes/2026-12-13-1154-site-console-lists.yaml` (admin).

## Review fixes (Sonnet review of #937–#939)

- Shared: a failed submit keeps the draft guarded (`useEntityPanelControls().markSaved` when a
  save keeps the panel open, `requestClose` for a Cancel); `useEntityPanel` openers are required
  and `ListHeading` / `ListEmpty` pass the pressed control; `SidePanel` `initialFocus` (first
  field, or the title for details); `usePanelNotice` / `PageMutationStatus` set the success
  notice after the panel has unmounted so the page's live region announces it; `ListHeading`
  `addExpanded` and `addDescription`.
- Screens: blocklist focus container attached, full hash in the Remove name, aria-expanded on
  Add existing users, the invite draft cleared on reopen, team panels clear an old error.

## Evidence (acceptance criteria → test or command output)

- Shared pieces: `components/ui/console/list-pattern.test.tsx` (count, + opens panel, Escape and
  focus return, unsaved-changes guard both ways, `useUnsavedChanges` inside, details → Edit,
  empty state button and focus fallback, tooltip on keyboard focus, aria-disabled, axe).
- Screens: `site-pages.test.tsx` (invites, teams, roles), `site-team-members.test.tsx`,
  `site/team-deletion.test.tsx`, `egress-pages.test.tsx`, `skill-blocklist-page.test.tsx`,
  `skill-tags-page.test.tsx`, `skill-reviewers-section.test.tsx`, `memory-stewards.test.tsx`.
  `vitest run components/admin components/ui components/memory components/my`: 106 files, 857
  tests passed.
- Browser: new `e2e/browser/tests/site-console-lists.spec.ts` (each screen: count in the heading,
  tooltip on focus, + opens the panel, Escape closes it, focus back on +; team details);
  `site-team-members.spec.ts` and `workspace-deletion*.spec.ts` follow the new labels. Not run
  here (no gate1 deploy in this ticket).
