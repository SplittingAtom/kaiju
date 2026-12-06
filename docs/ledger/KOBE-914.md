# KOBE-914: Left rail: names never covered as it narrows; Team console icon on the collapsed rail

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-914-left-rail` in `../Kaiju-wt914`
- **Depends on:** none (KOBE-913, PR #839, also touches the shell; no overlap with these files)

## Plan

1. Files panel rows: sizes and badges hide before the name gives up room (container queries).
2. Hidden size and role in the row's tooltip; screen readers already heard them (description).
3. Collapsed rail: Team console icon for members the server lets in.
4. Tests, guide (layout, Workspaces and projects, What's new).

## Decisions

- **One container per row** (`@container/row` on the tree row, `file-tree.tsx`). Its content box
  excludes the indent (padding), so deeper rows drop their extras sooner, which a container on
  the whole tree (the old `@min-[15rem]` on the size) could not do.
- **Thresholds:** badges and chips (a project's role, the editing mark, a Repo's branch and
  ahead/behind, held conversion, `uploads/` Read-only) show from a 15rem (240 px) row, a file's size
  from 16rem (256 px). The row's fixed parts (chevron, icon, gaps, the ⋯ menu) take about 70 px, so
  the name keeps at least ~80–130 px before anything of its own truncates. At the default 280 px
  rail a top project row is about 250 px: chips still show; at the 200 px minimum they are hidden.
- **Safety net:** the badges' box is `min-w-0 shrink-[100] overflow-hidden`, so if chips are ever
  wider than the room left (a long Repo branch) they shrink and clip first, never the name.
- **Tooltip:** files `path · size`, `uploads/` `uploads · Read-only`, projects
  `slug[ · host · repo] · role[ · editing][ · held]`. The accessible description (`describe()`)
  already carried the size, the role and the marks; unchanged.
- **Testing container queries:** happy-dom applies no CSS, so `lib/testing/container-width.ts`
  evaluates the `hidden` + `@min-[Nrem]/row:` classes for a given row width; tests check narrow
  (180/200 px) and wide (260/300 px) rows. A real-browser look is the gate1 check below.
- **Threads list:** no change. Since KOBE-453 the thread rows live in the Threads panel, not the
  rail; their trailing parts are icon actions (pin, trash, ⋯), no sizes, badges or times, and the
  title already truncates first (`.threadTrigger`). The rail's top line and the Workspace switcher
  already truncate the name before the buttons (KOBE-419).
- **Team console icon:** the existing `team-console` command (lucide `UsersIcon`, href
  `/admin/team`), last in the collapsed strip after Show files/apps, the strip's outline variant
  (icon tinted by `--kaiju-icon-color` through `ICON_TINT`). `useOpenConsoles()` is now read once
  in `WorkspaceRail` and passed to both the top line and the strip (one access check, not two).

## Open questions (for Chris or the coordinator)

- ac-3 gate1 browser check with screenshots at several rail widths: not done by the ticket agent
  (needs a deploy); do it after merge.

## Evidence (acceptance criteria → test or command output)

- ac-1: `components/files/file-tree.test.tsx` "names before sizes as the rail narrows",
  `components/files/workspace-tree.test.tsx` "names before role badges as the rail narrows".
- ac-2: `components/shell/rail-header.test.tsx` "Team console on the collapsed rail".
- ac-3: the tests above; guide `getting-started/layout.md` (The rail),
  `files/workspaces-and-projects.md#narrow-rail`, `whats-new.md`.
