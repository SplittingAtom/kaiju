# KOBE-906: Smart Starters spend as Workspace spend (KOBE-894 follow-up)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-906-ss-usage` in `../Kaiju-wt906`.

## Decisions

- **Usage breakdown** (`services/server/src/models/usage-store.ts`): rows are told apart by
  `run_usage.kind = 'smart_starters'`, not by user. The by-user query groups them under the
  Workspace's own id (`WORKSPACE_SPEND_USER_ID`, the nil UUID the spend trigger already uses) with
  the name **Smart Starters (Workspace)** and no e-mail; the carrier's name is never joined to
  them. Same JSON shape (`user_id` stays a UUID), so the web table, the OpenAPI catalog and the
  Kaiju MCP usage tool show the line unchanged. The Site view merges by user id, so it shows one
  line summed over Workspaces; per-team rows still show each Workspace's part.
- **In-flight hold** (`services/model-gateway/src/budget-gate.ts`): a Workspace-billed call
  (`serverCallWorkspaceBilled`) now reserves with `p_user` = the nil UUID. **No migration:**
  `budget_reservations.user_id` has no foreign key, and `kobe_reserve_budget` (0152) only uses
  `p_user` for the member line (none for these calls, filtered in `linesFor`), the member share
  key on team lines and the hashed member key on Site lines, so the hold now counts against the
  Workspace's own share and the team/Site totals only. The function, its invoker rights and pinned
  `search_path` are untouched.
- Not changed: the carrier's per-minute request count still takes the one call (KOBE-894 notes);
  the web Kind table still shows `smart_starters` as its id (its kind list predates the new
  kinds; SS-D names it).

## Guide (docs/guide)

`admin/team-admin.md` (Usage), `admin/site-admin.md` (Usage and spend) and `chat/composer.md`
(Suggestions) say where Smart Starters spend appears and that no member pays for it. The Smart
Starters admin page (SS-D, KOBE-896) is not on main yet: it should repeat the Usage line when it
lands. Design note `docs/design/server-model-calls.md` updated.

## Evidence

- ac-1: `services/server/src/budgets/usage.db.test.ts` "Smart Starters spend (KOBE-906 ac-1)":
  team and Site usage show a `Smart Starters (Workspace)` line, the carrier admin's calls
  unchanged.
- ac-2: `services/model-gateway/src/reservations.db.test.ts` "holds a Smart Starters call on the
  Workspace, never on its carrier admin" (real `kobe_reserve_budget`: the carrier's own 1 000-token
  line still takes two 500-token calls while the hold is live; the hold row's `user_id` is the
  nil UUID); `budget-gate.test.ts` checks the holder.
