# KOBE-957: MWB-2 Memory Workbench API and admin MCP preview tools

- **Status:** merged (PR #899)
- **Branch / worktree:** `kobe-957-memory-workbench-api` in `../Kaiju-wt957`
- **Depends on:** KOBE-956 (engine `previewRunMemory`, PR #898)

## Plan

Routes for the three places (spec docs/specs/memory-workbench.md §5.2), zod input, the two admin
MCP tools, and the five coordinator additions from the KOBE-956 security review.

## Decisions

- **Routes** (`services/server/src/routes/memory-workbench.ts`), one `POST .../preview` per
  place, one body (`memory/preview/wire.ts`, `memoryPreviewRequestSchema`), the engine's
  `PreviewResult` as the answer (camelCase, as the engine returns it; MWB-3 consumes it):
  - `/v1/memory/workbench/preview` (My memory): requireTeam + `team.chat`; own view only (any
    other viewpoint 400); refused (403) for an admin-tool delegation (MW-14: shared layers only).
  - `/v1/team/memory/workbench/preview` (Workspace console): `team.memory.curate` (Team admins
    and Workspace stewards); `all_members` (default) or `member`; `self` is 400.
  - `/v1/site/memory/workbench/preview` (Site console): `site.memory.curate` (Site admins, the
    Owner, Site stewards); `workspace_id` or the active Workspace, membership checked by the
    engine (403 `not_a_member`, MW-16); `site_layers_only` (MW-15) takes a prompt and budget only.
    A delegated call may name only the run's own Workspace.
  - Engine refusals: 400 invalid prompt/budget, 403 not_a_member/not_allowed, 404 agent/project/
    message not found, 429 `rate_limited` with `Retry-After`.
- **Admin MCP tools** (`kaiju-mcp/tools/memory-preview.ts`): named `team_memory_preview` and
  `site_memory_preview` (catalog convention `<area>_<verb>`; Pi sees
  `mcp__kaiju__team_memory_preview`, which is what the spec's `kaiju_team_memory_preview` means).
  Read-only, shared layers only (a personal/portable layer or personal notes in an answer throws),
  bounded (50 picked, 50 not picked with statements cut to 200 chars, notes as paths), statements
  fenced as untrusted memory. No `source_run_id` for tools (an agent has no message picker).
- **Addition 1 (rate limit):** `chargePreview` is called first inside `previewRunMemory` and
  `previewSiteLayers` (`memory/preview/guard.ts`); routes and tools cannot skip it. One bucket per
  member across levels and tools (tested at engine, route and tool level).
- **Addition 2 (role for shared views):** `PreviewViewer` now carries `siteRole` and `grants`; the
  engine reads the Workspace role and active steward row in its own team transaction and refuses
  a shared view (`not_allowed`) unless the viewer is a Team admin / Workspace steward, or a Site
  admin / Site steward who is a member (MW-13, MW-16). Routes add the level's own rule.
- **Addition 3 (held set):** started from a message under `stable_plus_delta`, the preview applies
  the thread's held set as the run does (`heldFor`, now exported from `items/run-memory.ts`), over
  the lanes the view reads; `heldCount` in the result. A fresh conversation is an epoch start, so
  its own picks are the held set (as for a real first message).
- **Addition 4 (personal agent):** `readAgentMemory` takes `ownerId: string | null`: the viewer in
  their own view; null in shared views, where no personal agent resolves (the viewer's would not
  be the viewed member's, and the viewed member's is theirs alone, MW-7).
- **Addition 5 (MW-15):** needed by the Site route (Site curators in no Workspace):
  `previewSiteLayers` (`memory/preview/site-layers.ts`) reads only Site tables in a teamless
  transaction (`siteMemoryStateQuery`), Workspace switches at defaults, no agent/project/notes,
  keywords only (vector status `no_workspace`: no Workspace pays for the embedding).
- **Docs:** `docs/guide/admin/admin-from-a-conversation.md` lists both tools ("Why these
  memories?"). The Workbench UI pages, `memory.md` section and whats-new are MWB-3/MWB-4 (no UI
  exists yet); OpenAPI catalog entries added (`openapi/catalog/memory.ts`).

## Open questions (for Chris or the coordinator)

- Site layers only has no vector leg (no Workspace to bill). If wanted, bill the viewer's active
  Workspace when they have one.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/memory/memory-workbench-routes.db.test.ts` (member refused at
  Workspace and Site level; Site curators refused for a Workspace they are not in; Site layers
  only), `memory/memory-preview.db.test.ts` (engine refuses a plain member's shared view).
- ac-2: `memory-workbench-routes.db.test.ts` "start from a message" (another member's message 404
  at every level); engine test "only the viewer's own messages".
- ac-3: `services/server/src/kaiju-mcp/kaiju-mcp-memory-preview.db.test.ts` (who lists and calls
  each tool, shared layers only, own view unreachable, rate limit shared with the console).
