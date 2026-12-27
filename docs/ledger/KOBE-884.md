# KOBE-884: MCP Apps: raise the ui:// template limit from 512 KiB to 3 MiB

- **Status:** merged (PRs #790, #792); earlier: in review (migration PR, then the stacked feature PR)
- **Branch / worktree:** `kobe-884-app-template-3mib` (migration) and
  `kobe-884-app-template-3mib-feature` (feature, stacked) in `../Kaiju-wt884`
- **Depends on:** none. Binding decision: Chris 2026-12-04, MA9 amended to 3 MiB.

## Plan

1. Migration PR: `UI_RESOURCE_MAX_BYTES` 3 MiB in `@kaiju/db`, migration `0271` swaps the
   `connector_ui_resources_html` CHECK to `octet_length(html) <= 3145728`. No new table, so no
   probe fixtures; the cross-team probe suite is unchanged.
2. Feature PR: mcp-proxy caps, probe answer bound, review diff, messages, docs.

## Decisions

- **Proxy response cap for `resources/read` only.** `RESOURCE_READ_MAX_RESPONSE_BYTES` = 8 MiB
  (constant, `max(KAIJU_MCP_MAX_RESPONSE_BYTES, 8 MiB)`), chosen per request by the JSON-RPC
  method in `upstream-session.ts`. A 3 MiB template is 4 MiB as base64 plus JSON; text grows with
  escaping (quotes, newlines, servers that escape `<`/`>` as `<`). `tools/call` and
  `tools/list` keep the general cap. No env var or chart value, so no chart change.
- **Per-probe template budget in the proxy, not more server memory.** `UI_RESOURCES_MAX_TOTAL_BYTES`
  = 12 MiB of template text counted JSON-escaped (exactly what the answer carries; four 3 MiB
  templates). The proxy stops reading at the template that passes it and skips the **whole**
  template part (`ui_resources_skipped: "too_large"`). Reporting only the rest per template was
  rejected: the server maps a per-template error to `ui_resource_invalid` and would mark stable
  pinned templates drifted on every refresh. A whole-part skip uses the existing path: stored
  templates stay as they are, admins see "App templates not checked for changes" with a new
  `too_large` text (UI and mail).
- **Server answer cap** `PROBE_MAX_ANSWER_BYTES` 16 → 20 MiB = 12 MiB templates + the same 8 MiB
  headroom tools had before (16 MiB − 16 × 512 KiB).

### Memory reasoning (ac-3)

- Server: `readCapped` holds the chunks and their `Buffer.concat` (2 × N), then the UTF-8 string
  (N–2N) and the parsed answer (~N) while validating: ~5 × N at worst, ~100 MiB for N = 20 MiB,
  transient, one probe at a time per connector (refresh pass and pins). Server limit 1 GiB.
  Before: 16 MiB → ~80 MiB. Just raising the cap to ~48–64 MiB would have meant ~250–320 MiB.
- Proxy: one `resources/read` (≤ 8 MiB raw + parsed) plus the kept templates (≤ 12 MiB) plus the
  answer it serialises (≤ ~20 MiB): ~50 MiB per probe against a 512 MiB limit.
- Postgres: a 3 MiB `text` is TOASTed; the row and the snapshot/export carry it like before.
  `packages/db/src/connectors/snapshot.ts` holds tool snapshots only, no template bytes.
- Template store, `/v1/team/apps/:id/template` and the frame route pass the stored bytes through
  without size caps of their own; nothing else needed changing.

### Template review (ac-4)

`reviewRows()` in `apps/web/lib/apps/line-diff.ts`: unchanged runs collapse to 3 lines of context
around each change ("⋯ N unchanged lines"), each line is cut to 400 characters ("… N more
characters", for minified bundles), at most 2000 rows rendered. Before, the first 4000 lines were
shown, so a change deep in a large template was invisible.

## Open questions (for Chris or the coordinator)

- ac-6 (re-probe `catalyst_2` on gate1 and approve lake-query) is for the coordinator after deploy;
  the proxy must be deployed with the server.

## Evidence (acceptance criteria → test or command output)

- ac-1: `packages/db/src/connector-ui-resources-upgrade.db.test.ts` (3 MiB stored, 3 MiB + 1 and
  multi-byte over refused by the CHECK); `services/mcp-proxy/src/ui-resources.test.ts` constant.
- ac-2: proxy `ui-resources.test.ts` "passes a 3 MiB template as text and as base64 blob past the
  2 MiB tools cap", "3 MiB + 1 byte as too large", "resources/read cap", "tools/list under the
  general cap"; server `connector-templates.db.test.ts` "pins, stores and serves a 3 MiB template",
  `apps-size` / `apps-size-utf8` → `ui_resource_invalid`; `templates.test.ts`.
- ac-3: proxy "skips the template part once the templates pass the per-probe byte budget",
  "counts the budget in JSON-escaped bytes"; server `probe.test.ts` full budget + 7 MiB tools fit.
- ac-4: `line-diff.test.ts` `reviewRows` (incl. two ~3 MiB texts, < 20 rows);
  `connectors-page.test.tsx` "keeps the source diff of a 3 MiB template small".
- ac-5: `connector-messages.ts`, `drift-notify.ts` (+ `drift-notify.test.ts`), review text,
  `docs/guide/building-mcp-apps.md#your-template`, `connectors-and-apps.md`, `whats-new.md`,
  MA9 amendment in `docs/specs/mcp-apps-host.md`, `docs/install.md` upgrade note.
- ac-6: open (coordinator, gate1).
