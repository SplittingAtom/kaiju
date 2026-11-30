# KOBE-861: Dependency major bump: mermaid 11 -> 12 (Dependabot #302)

- **Status:** in review
- **Branch / worktree:** `group-178-kobe-861-mermaid12` in `../Kobe-g178`
- **Replaces:** Dependabot PR #302 (11.17.2 -> 12.2.0); the lock resolves **12.4.0** (latest 12.x,
  range `^12.4.0`)
- **Migrations / endpoints:** none.

## Acceptance criteria

- **ac-1 breaking changes listed with what Kaiju changed:** table below.
- **ac-2 bump applied, suites green:** `@kaiju/web` tests 4577 passed (plus the new real-library
  test file), web typecheck, `pnpm lint`, `pnpm format:check`, rename guard, `pnpm license:check`
  ("784 packages, 4 documented exceptions"), web `next build`. No image changes (mermaid is only in
  the web app; the sandbox image is untouched).
- **ac-3 guide evaluated:** `docs/guide/for-agents/concepts.md` updated (see Docs).
- **ac-4 Dependabot PR:** for the coordinator to close #302 once this lands.

## Mermaid 12 breaking changes and Kaiju's answer

Sources: GitHub releases mermaid@12.0.0, 12.1.0, 12.2.0, 12.3.0, 12.4.0.

| Change in 12                                                                                                                                                                                                  | Kaiju                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ES2024 build, Safari 17.4+, Node 22.12+                                                                                                                                                                       | Nothing: Next.js bundles it; Node 24 in CI/images. Members on Safari < 17.4 lose diagram rendering (they see the source fallback).                                                                                                       |
| ELK bundled and made the default layout (flowchart, state, class, ER, requirement, use case)                                                                                                                  | `initialize({ layout: "dagre" })`: diagrams lay out as before, and the ELK chunk (elkjs, ~441 KB gz) is only fetched when a diagram's front matter asks for `layout: elk`.                                                               |
| New default theme/look `redux-color` / `neo` (diagrams recolour)                                                                                                                                              | `theme: "default"`, `look: "classic"`: mermaid 11 appearance kept. A diagram's front matter may still pick another.                                                                                                                      |
| `flowchart.htmlLabels` deprecated in favour of root `htmlLabels` (root wins)                                                                                                                                  | Moved to root `htmlLabels: false`, now applying to every diagram type (labels as SVG text; an `<img>` cannot show `foreignObject` HTML anyway).                                                                                          |
| `defaultRenderer` (flowchart/class/state) removed, ignored                                                                                                                                                    | Not used.                                                                                                                                                                                                                                |
| Layout internals (`createCommonLayoutRenderer`, ...) removed from the API; `@mermaid-js/layout-elk` no longer needed                                                                                          | Not used.                                                                                                                                                                                                                                |
| `dist/mermaid.esm.min.mjs` rejected by es-module-lexer                                                                                                                                                        | Not affected: we import the `mermaid` specifier.                                                                                                                                                                                         |
| New diagram types (use case; 12.x layout options such as `elk.orientFeedbackEdges`, packet `bitOrder`, mindmap `colorBy`)                                                                                     | Render as is; noted in the agents' guide.                                                                                                                                                                                                |
| Dependencies: chevrotain 13 (drops vulnerable lodash-es), katex 0.18 (clears the katex advisory noted in KOBE-691), DOMPurify floor 3.4.17 (12.3.0, two GHSAs), elkjs added; fastdom, strictdom, uuid dropped | Licences refreshed. **elkjs 0.12.2 is `EPL-2.0 OR GPL-3.0-or-later`**, outside the family: exception added with `pending: "gate review"` (reason in `tools/license-check/license-exceptions.json`). Question for Chris at the next gate. |

**Security (unchanged, now tested against the real library).** `render()`/`initialize()` API is
unchanged. `securityLevel` still defaults to `strict` and is still in mermaid's `secure` key list
(`secure, securityLevel, startOnLoad, maxTextSize, suppressErrorRendering, maxEdges`), so front
matter / `%%{init}%%` cannot loosen it; strict output still goes through DOMPurify. Kaiju still
shows the SVG as a `data:` `<img>` (no script, no network). Nothing was loosened.

## What changed in Kaiju

- `apps/web/lib/chat/mermaid.ts` (new): frozen `MERMAID_CONFIG` (`startOnLoad: false`,
  `securityLevel: "strict"`, `htmlLabels: false`, `layout: "dagre"`, `theme: "default"`,
  `look: "classic"`), `renderMermaid()`, `svgDataUrl()`. `components/chat/artifact-views.tsx` uses
  them (behaviour otherwise unchanged).
- `apps/web/lib/chat/mermaid.test.ts` (new, **jsdom**, real mermaid, getBBox stubbed): renders a
  flowchart and a sequence diagram whose labels carry `<img onerror>` + `<script>`, with
  `click ... "javascript:..."` and `click ... call alert(1)`, and a front matter trying
  `securityLevel: loose`; asserts no `script`/`foreignObject`/`img` element, no `on*` attribute,
  no `javascript:` value, and that the payload never ran. Checked it bites: with
  `securityLevel: "loose"` three tests fail (`javascript:` href survives).
- `jsdom` ^31.0.1 added as a web devDependency (MIT; dev-only). Reason: under happy-dom 21
  DOMPurify misbehaves (`sanitize('<b>hi</b><img src=x onerror=1>')` keeps `onerror`, and
  `<svg>` roots are dropped so mermaid returns `""`), so a sanitising test there proves nothing.
  The rest of the web suite stays on happy-dom.
- Licence files regenerated (`THIRD_PARTY_LICENSES.md`; `NOTICE` unchanged).

## Bundle size (local `next build`, gzip -9 of `.next/static/chunks/*.js`)

|                                                        | mermaid 11.17.2                      | mermaid 12.4.0                                     |
| ------------------------------------------------------ | ------------------------------------ | -------------------------------------------------- |
| First-load JS per route (`e2e/browser` `perf:bundles`) | 805–837 KB gz                        | same (±1 KB gz noise on 5 routes)                  |
| All client JS chunks                                   | 8927 KB raw / 2712 KB gz (210 files) | 10910 KB / 3301 KB gz (217 files)                  |
| Chunks naming mermaid (crude grep)                     | 2739 KB / 745 KB gz                  | 4487 KB / 1257 KB gz                               |
| ELK chunk                                              | none                                 | 1487 KB / 441 KB gz (lazy, only for `layout: elk`) |

Mermaid stays lazily imported, so no page's first load grows. The on-demand mermaid download grows
by roughly 0.5 MB gz in total, ~440 KB of it the ELK chunk that Kaiju's dagre default does not
fetch; the rest (~150 KB gz) is spread over the per-diagram chunks.

## Docs evaluation

Members see no change (same look and layout; one more diagram type renders). Agents can now use
use case diagrams and `layout: elk`, and benefit from knowing labels are plain text and clicks do
nothing: added four sentences to the **Artifact** entry of `docs/guide/for-agents/concepts.md`.
No sandbox package changed, so the agents' Python environment pages need nothing.

## Browser check for the coordinator (gate1, after deploy)

1. As owner, in a conversation ask the agent for a mermaid artifact with a flowchart (with a
   subgraph), a sequence diagram and a use case diagram (`usecase` syntax), each its own artifact.
2. Each opens in the artifact column as an image ("Diagram: <title>"), classic look (light purple
   nodes, dagre top-down), no error fallback; the use case diagram renders.
3. DevTools Network: opening the flowchart fetches mermaid chunks but **no** large (~1.5 MB raw)
   elkjs chunk. Then an artifact with front matter `config: {layout: elk}` renders and does fetch it.
4. Injection: an artifact
   `graph TD; A["<img src=x onerror=alert(1)>"] --> B; click A "javascript:alert(2)"` renders, no
   alert, no request to `/x`; console shows no CSP violation from the diagram.
5. Bad syntax (`not a diagram`) shows "This diagram could not be rendered" with the source.
6. Safari 17.4+ (if available): one diagram renders.
