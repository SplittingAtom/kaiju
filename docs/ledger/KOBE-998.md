# KOBE-998: LP-B: Team console list-first screens with + create panels and icon row actions

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #947); earlier: in review (#947; #948 folded in)
- **Branch / worktree:** `kobe-998` in `../Kaiju-wt998` (invitations, members, memory stewards,
  budgets, Smart Starters); `kobe-998-git` (Git connections), both from `origin/main`
- **Depends on:** KOBE-997 shared pieces (#937, merged). Each PR is mergeable on its own.

## Plan

Reuse `components/ui/console` (`ListSection`, `ListEmpty`, `EntityPanel`, `useEntityPanel`,
`IconButton`, `RowActions`, `PageMutationStatus`) exactly as #937's Site invitations page. No
shared piece changed.

## Screens in `kobe-998`

- Invitations: "Open invitations (N)", + "Invite to the team" (panel: Email address, Role, Send
  invitation; the form is `team/invite-form.tsx`, shared with Members); red Revoke icon
  ("Revoke the invitation to <email>", was "Revoke invitation to <email>"); focus after a revoke
  now uses `useFocusAfterRemoval`.
- Members and roles: "Members (N)" with the same + "Invite to the team"; Take over ("Take over the
  membership of <name>", was "Take over membership of"), red Remove <name>, red "Leave
  <workspace>" on your own row (was "Leave team"). The role select + Save stays inline, as on the
  Site console's members list (KOBE-997).
- Memory stewards: "Memory stewards (N)", + "Make memory steward" (panel), red "Take memory steward
  from <name>".
- Budgets: "Member budgets (N)" (was the "Members" section), + "Set a member budget" (panel offers
  members without a budget of their own), pencil "Edit the budget of <name>" (panel starts from
  their amounts, member fixed), red "Remove the budget of <name>" (was a text button). Notice now
  "Removed <name>'s budget.". Team, default member budget and site sections unchanged (settings
  forms, not lists). The panel state lives in the page because Body remounts after each save.
- Smart Starters: "Your pinned starters (N)" as a table, + "Pin a starter" (unavailable at 4, with
  the reason in its tooltip), red Delete icon; "Suggestions (N)" with Hide/Show eye icons.
- Memory: not here. The Team memory page uses the shared curator components that #939 (KOBE-997
  3/3) converts for Site, Workspace and member memory pages alike; nothing to add on top.
- No name-click details panel on these lists: every row already shows all the item holds.

## Screens in `kobe-998-git`

- Git: "Connections (N)", + "Connect a git organization" (unavailable with the reason in its
  tooltip: Site switch off, no credential key, or at the cap); the three-step connect form,
  Settings and Replace credential moved from dialogs to EntityPanels (files renamed
  `*-panel.tsx`; Cancel = `requestClose`, so typed secrets ask "Discard your changes?"). Card
  actions are icons: "Settings for <name>", "Replace the credential of <name>", "Check <name>
  now", red "Disconnect <name>". Cards stay (they are the details); success announced after close
  (`usePanelNotice`). Guide `admin/git-organizations.md`, release note `team-git-panels`,
  `git-section.spec.ts` updated, `team-git-axe.test.tsx`.

## Decisions

- Accessible names changed as listed above; `sso.spec.ts` follows the Take over name.

## Docs

- Guide: `admin/team-admin.md` (Team section: list pattern, exact labels; Budgets row),
  `chat/smart-starters.md` (Preview, hide and pin).
- Release notes: `docs/release-notes/2026-12-15-0728-team-console-lists.yaml` and
  `2026-12-15-0728-team-git-panels.yaml` (admin).

## Evidence (acceptance criteria → test or command output)

- `team-pages.test.tsx` (invites + members: count, + and empty-state button, panel, focus back,
  announced after close, refusal inside the panel, Take over icon), `memory-stewards.test.tsx`,
  `budgets-pages.test.tsx` (create, edit, remove, empty state), `team-smart-starters-page.test.tsx`
  (pin in panel, red delete, empty, full), `team-console-lists.test.tsx` (axe with list and panel
  open, tooltip on focus, Escape returns focus) for each screen.
- Browser: new `e2e/browser/tests/team-console-lists.spec.ts`; not run here (no gate1 deploy).
