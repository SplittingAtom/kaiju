# KOBE-898: Review the whole site for missing graphics and icons

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-898-icon-sweep` in `../Kaiju-wt898`
- **Depends on:** KOBE-897, KOBE-912 (both on gate1 at main `af47b31d`)

## Plan

1. A repeatable Playwright crawl (`e2e/browser/tests/icon-sweep.spec.ts`, checks in
   `tests/support/icon-scan.ts`) that fails on any finding; documented in `e2e/browser/README.md`
   ("Icon sweep"), in no CI job.
2. Run it on gate1 in light and dark at 1440 and 390 px; list findings here.
3. Fix the small ones; list the larger ones under "To file".

## Decisions

- **What is checked.** Icon-only controls (button, `[role=button]`, link with an svg and no
  visible text): svg with no size (the KOBE-897 case), an svg that draws nothing, no stroke or fill,
  glyph under 3:1 on the control's effective background (WCAG 1.4.11; disabled controls exempt),
  glyph transparent at rest and still transparent on hover and on focus. Plus drawings squeezed to
  zero by a parent with room, `<img>` that finished loading with no picture, and favicons that do
  not answer with an image. A first test plants one defect of each kind and expects each to be
  reported, so a clean run means a clean site, not dead checks.
- **What is visited.** Fixed routes from `apps/web/app/**/page.tsx`, both consoles' nav links
  (read at run time, so new sections are covered), the docs Guide nav (37 pages), the first detail
  page of each list (team agent, my agent, team skill, skill draft, catalog skill, project, skill
  review, skill tag), the newest thread, and the signed-out pages in a fresh context: 114 signed-in
  routes per pass. On each: every `aria-haspopup` control in view, one per kind (row ⋯ menus
  are one kind; delete/revoke/reset openers skipped), plus on the chat the command palette, the
  `?` sheet, the phone drawer, the hovered last answer and the Conversation tree (its rows hovered
  and its ⋯ menu opened).
- **Empty-state illustrations.** No component ships one (`EmptyState` in
  `components/ui/console/empty-state.tsx` is text only; the chat's empty state is a heading), so
  the generic squeezed-drawing and broken-image checks stand for them.
- **"Icon imports that resolve to nothing"** cannot happen silently: every lucide import is a
  typed named import (`tsc` fails on a missing one) and the command registry types `icon`; the
  crawl's empty-glyph check covers the runtime side.
- **Not tinted (informational).** The scan also lists quiet icon controls whose lucide glyph does
  not take `--kaiju-icon-color` (KOBE-912) where the preset sets one (`untinted-*.txt`, not a
  failure: filled buttons such as Send keep their glyph on purpose).
- **Speed.** One pass is 5 to 10 min against gate1; the four run side by side with
  `KAIJU_WORKERS=4` (about 22 min with screenshots of every state). Kept out of CI (needs a
  deployment with data and an Owner; Gate 5 lists its specs explicitly, so it is not picked up).

## Findings (gate1, main af47b31d, 2026-12-06)

Screenshots stay out of git (deployment data): each run writes
`e2e/browser/test-results/icon-sweep/shots/<scheme>-<width>/NNN-<route>.png` (a crop around the
element) and, with `KAIJU_SWEEP_SHOTS=1`, `shots/<pass>/states/<route>-<state>.png` for every page
and popup looked at.

| #   | Route                                         | Scheme / width      | What                                                                                                                                                            | Screenshot                                                                                                                                       | Outcome                                                                                                                    |
| --- | --------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | `/?thread=…` [conversation tree, row hovered] | light + dark / 1440 | Row actions ⋯ (`data-slot=tree-actions`, raw button with a CSS-module class) in the text colour, not the preset's icon colour; every other quiet icon is tinted | `shots/light-1440/states/thread-…-conversation-tree-row-hovered.png`: the tree with the ⋯ in black (light) / grey-white (dark) beside blue icons | **Fixed**: `ICON_TINT` on the trigger (`tree-actions.tsx`), test in `node-menu.test.tsx`                                   |
| 2   | `/threads`                                    | light + dark / 390  | 20 reports on the rows' Trash buttons (contrast 1.5:1, opacity 0.03)                                                                                            | `shots/dark-390/001-threads.png`…`014`: trash icons half faded in                                                                                | **Crawler timing**, not the site: measured mid fade-in. The crawl now waits for running transitions (`quiet()`); re-run: 0 |

Final runs: light-1440, dark-1440, light-390, dark-390: **0 findings** each (114 routes,
about 170 states and 700 icon-only controls per wide pass, 420 per narrow pass), plus the four
signed-out pages; the planted-defect test passes.

Visual review of the state screenshots (every page, popup and drawer, both schemes, both widths)
found nothing else missing, boxed or invisible.

## To file (for the coordinator)

- None from the site itself. Coverage the crawl cannot reach on gate1 today, for a later run:
  routes with no data there (`/admin/site/gallery/[id]`, eval reports and cases of agents,
  `/me/skills/evals/[id]`), `/invite` and `/setup` (need a token / a fresh install), and
  KOBE-913's collapsible columns (re-run after it merges).

## Incident (gate1 branding changed by mistake)

A helper script of mine ran the whole browser suite instead of one debug spec for about 3 minutes
(an empty filter argument). It was stopped mid `appearance.spec.ts`, before that spec's reset, so
gate1's Site branding was left changed (audit seq 10556–10558, 2026-12-06 05:26–05:27 UTC):
name `Acme 9408` (was `Kaiju`), logo and favicon replaced by the spec's 1×1 PNG (were sha256
`83d28edb…` and `8fcd62b8…`, set 2026-12-02 21:07). Preset (Catalyst), logo theme colour and the
dark logo are unchanged. Restoring needs an Owner: rename to Kaiju; upload the dark logo's file
(same bytes, `83d28edb…`) as the logo; re-upload the favicon (`8fcd62b8…`, not in any gate1 dump:
the newest is 2026-11-30) or remove it.

## Open questions (for Chris or the coordinator)

- Restore gate1's branding (above).

## Evidence (acceptance criteria → test or command output)

- ac-1: four passes on gate1 (light/dark × 1440/390), every route and its popups; findings table
  above, screenshots under `test-results/icon-sweep/` of each run.
- ac-2: fix #1 (`apps/web/components/chat/tree-actions.tsx`, `node-menu.test.tsx`); nothing to
  file from the site.
- ac-3: `e2e/browser/tests/icon-sweep.spec.ts` + `tests/support/icon-scan.ts`, README "Icon sweep";
  exits non-zero on any finding.
- Commands: web `vitest run` (528 files, 4824 tests), web `tsc --noEmit`, eslint, prettier,
  `e2e/browser` `tsc -p .`.
- Docs: no guide change. The crawl is test tooling; the one UI change gives the tree's ⋯ the icon
  colour `docs/guide/appearance.md` already describes for icons.
