# KOBE-891: Site tab of the Agents page: gallery agents as tiles with site-wide metrics

- **Status:** merged (PR #826)
- **Branch / worktree:** `kobe-891-gallery-tiles` in `../Kaiju-wt891`
- **Depends on:** KOBE-901 (agent icon, merged)

## Plan

1. Contract `packages/protocol/src/gallery-metrics.ts` (`galleryMetricsResponseSchema`, 30-day window).
2. Server `services/server/src/gallery/metrics.ts`: `GET /v1/site/gallery/agents/metrics` on the
   existing site gallery router (`site.gallery.manage`, so 403 for anyone else), OpenAPI entry.
3. Web: the Site tab renders `SiteTiles` (`apps/web/components/agents/site-tiles.tsx`); Team and
   Personal keep the table. Shared row pieces moved to `roster-parts.tsx`.
4. Guide: `agents/agents.md#the-site-tab`, `admin/site-admin.md`, `whats-new.md`.

## Decisions

- **Aggregation:** one `scanTeams()` pass over `VISIBLE_TEAM_STATES` (as `siteUsage` does), one
  query per Workspace: runs and last run from `runs` joined to threads pinned to the gallery agent
  (test and skill-eval threads excluded, the roster's definition of Runs), tokens from `run_usage`
  (input + output, like the inventory), schedules from `schedules` (active / paused now, not
  windowed). Every query states `team_id`. Per-Workspace rows are summed in the module and never
  returned; the answer is counts and timestamps per gallery agent only.
- **Workspaces using it:** a Workspace with a run or attributed tokens in the window, or an active
  schedule. A Workspace whose only schedule is paused counts in `paused` but not as using it.
- **Cost:** gallery agents are read once (site table); per Workspace one indexed query
  (`threads_site_agent_idx`, `runs_thread_idx`, `run_usage_agent_idx`, `schedules_agent_idx`).
  The answer is cached for 60 s per server process with a shared in-flight load (`briefCache`);
  a failed load is not kept.
- **Tiles for every Site tab row** (gallery agents and personal agents lent to the site), so the
  tab has one layout; the usage block only on gallery tiles and only for site admins (members never
  call the endpoint).
- **Tile menu:** the existing row actions plus, for site admins on gallery tiles, **Edit**,
  **Compare with repository** (dialog) and **Reset to repository…** (asks first), offered when the
  agent is customized. The "newer repository version" notices above the tiles stay.
- **Click:** the name link's `after:` box covers the tile (one tab stop); the menu and the version
  link sit above it. Keyboard order: name, menu, version link.

## Open questions (for Chris or the coordinator)

- ac-3 Opus security review and ac-4 browser check on gate1 are for the coordinator.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/agents/agents-site-tiles.test.tsx` (identity, version, status, score
  with date, menu actions, editor link); existing Site tab tests in `agents-admin.test.tsx` and
  `agents-page.test.tsx` updated to tiles.
- ac-2: `services/server/src/gallery/gallery-metrics.db.test.ts` (two Workspaces add up; 40-day-old
  runs and tokens and test-pane runs excluded; idle agent all zeros); `metrics.test.ts` (sums, cache).
- ac-3: same DB test: no Workspace id or name in the body, 403 for a team admin, 401 signed out;
  `galleryMetricsResponseSchema` is strict (extra fields refused).
- ac-4: one column below `md`, two at `md`, three at `xl`; tiles are `article`s in a named list,
  headings label them; keyboard order asserted in the component test.
- ac-5: guide pages above.
