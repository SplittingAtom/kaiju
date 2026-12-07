# KOBE-868: Mermaid diagrams log blocked inline-style CSP errors while rendering

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-868-mermaid-csp` in `../Kaiju-wt868`
- **Depends on:** none

## Cause

Two refused `<style>` per diagram under the page CSP (`style-src 'self' 'nonce-…'`), both
mermaid's diagram stylesheet:

1. `renderDiagram` puts it as a `<style>` into the scratch SVG in the live page while measuring.
2. DOMPurify (inside mermaid, strict mode) parses the serialised SVG with `DOMParser`; Chromium
   gives that document the page's policy and reports the `<style>` again.

Chromium also refuses an empty `<style>` and one with a non-CSS `type` (both tried), so neither
helps.

## Fix (`apps/web/lib/chat/mermaid.ts`)

While a render runs, `document.createElement` is shadowed (own property, removed afterwards).
The one `<style>` whose `innerHTML` is set to rules scoped to `#<id>` while the scratch SVG
exists is diverted: the rules are kept aside and the scratch SVG's next `insertBefore` inserts a
placeholder `<desc data-kaiju-style>` (never rendered) instead. No `<style>` reaches the page or
DOMPurify. The placeholder is replaced in the sanitised output by `<style>` with the rules
escaped as XML text (rules containing `<` are dropped, as DOMPurify `SAFE_FOR_XML` would).
Every other `<style>` made meanwhile is untouched. Renders are queued one at a time (mermaid
queues them too) so the patch belongs to one diagram.

## Decisions

- Not a nonce on mermaid's `<style>`: it would apply model-written diagram CSS (`themeCSS`,
  classDefs) to the live page while measuring, so `url(…)`s could fetch from this origin; and the
  DOMPurify parse would still be refused. Layout stays exactly as before (the stylesheet never
  applied to the scratch SVG).
- Not a detached document: mermaid measures text with `getBBox`, which needs layout.
- CSP unchanged (`lib/security/csp.ts` untouched): still no `style-src 'unsafe-inline'`.
- securityLevel strict, htmlLabels false, svg data URL in an `<img>`: unchanged.
- Guide: no change. Members see the same diagram; only console noise goes away. Agents' guide
  pages on mermaid describe what to write, which is unchanged.
- No new dependency.

## Tests

- `apps/web/lib/chat/mermaid.test.ts` (real mermaid, jsdom): no `<style>` without nonce is
  connected to the page during a render (fails on main: mermaid's stylesheet), the finished SVG
  holds one plain `<style>` with the rules and no placeholder; other `<style>` elements made while
  the scratch SVG exists are left alone; `document.createElement` is restored after overlapping
  and failing renders. Existing injection cases unchanged and green.
- Browser at unit level is not in CI (no Playwright/Chromium in the web package). Checked once in
  real Chromium (Playwright core + the local Chromium build), page served with the app's real
  `buildCsp` header, mermaid bundled with esbuild, old code path vs `renderMermaid`:
  flowchart, sequence, class, state, ER, gantt, pie, and a `themeCSS`+classDef flowchart each
  logged **2** violations before and **0** after; SVG output byte-identical except the class
  diagram, whose rough-path control points differ from run to run on main too; no request other
  than page and bundle.
- `e2e/browser/tests/mermaid-csp.spec.ts` (new, for the test install, ac-1): a mermaid artifact
  renders as an `<img>` with an svg data URL and no `securitypolicyviolation` of any directive.

## Evidence

- ac-1: unit test above; Chromium check above; gate spec `mermaid-csp.spec.ts` to run on gate1
  after deploy.
- ac-2: identical SVG output in Chromium (dagre, classic); injection tests in `mermaid.test.ts`
  green (no script, handler, `foreignObject`, `img`; `__kaijuPwned` unset). A label that itself
  contains a literal `<style>` still logs one report: mermaid's label sanitiser (DOMPurify)
  parses the model's text; it is refused and inert, so left as is.
- ac-3: `csp.ts` / `csp.test.ts` unchanged.

## Open questions

- none
