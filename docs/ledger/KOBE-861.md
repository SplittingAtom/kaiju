# KOBE-861: Dependency major bump: mermaid 11 -> 12 (Dependabot #302)

- **Status:** merged (PR #772)
- **Branch / worktree:** `group-178-kobe-861-mermaid12` in `../Kobe-g178`
- **Replaces:** Dependabot PR #302 (11.17.2 -> 12.2.0); the lock resolves **12.4.0** (latest 12.x,
  range `^12.4.0`)
- **Migrations / endpoints:** none.

## Acceptance criteria

- **ac-1 breaking changes listed with what Kaiju changed:** table below.
- **ac-2 bump applied, suites green:** `@kaiju/web` tests (see Evidence), web typecheck, `pnpm lint`, `pnpm format:check`, rename guard, `pnpm license:check`
  ("783 packages, 3 documented exceptions"), web `next build`. No image changes (mermaid is only in
  the web app; the sandbox image is untouched).
- **ac-3 guide evaluated:** `docs/guide/for-agents/concepts.md` updated (see Docs).
- **ac-4 Dependabot PR:** for the coordinator to close #302 once this lands.

## Mermaid 12 breaking changes and Kaiju's answer

Sources: GitHub releases mermaid@12.0.0, 12.1.0, 12.2.0, 12.3.0, 12.4.0.

| Change in 12                                                                                                                                                                                                                                         | Kaiju                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ES2024 build, Safari 17.4+, Node 22.12+                                                                                                                                                                                                              | Nothing: Next.js bundles it; Node 24 in CI/images. Members on Safari < 17.4 lose diagram rendering (they see the source fallback).                                                                                                                                                                                                                   |
| ELK bundled and made the default layout (flowchart, state, class, ER, requirement, use case)                                                                                                                                                         | `layout: "dagre"`, and `layout` added to mermaid's `secure` keys so no front matter or directive can pick ELK (or any other layout; it renders with dagre). elkjs is replaced by a throwing Apache-2.0 stub (`tools/elkjs-stub`, `pnpm-workspace.yaml` override `elkjs: link:./tools/elkjs-stub`).                                                   |
| New default theme/look `redux-color` / `neo` (diagrams recolour)                                                                                                                                                                                     | `theme: "default"`, `look: "classic"`: mermaid 11 appearance kept. A diagram's front matter may still pick another.                                                                                                                                                                                                                                  |
| `flowchart.htmlLabels` deprecated in favour of root `htmlLabels` (root wins)                                                                                                                                                                         | Root `htmlLabels: false`, applying to every diagram type, and `htmlLabels` added to the `secure` keys (mermaid strips it recursively, so `flowchart.htmlLabels` too). Was not locked in 11 either: front matter could turn on `foreignObject` labels, whose `<img>` mermaid puts in the live page while measuring (same-origin fetch under the CSP). |
| `defaultRenderer` (flowchart/class/state) removed, ignored                                                                                                                                                                                           | Not used.                                                                                                                                                                                                                                                                                                                                            |
| Layout internals (`createCommonLayoutRenderer`, ...) removed from the API; `@mermaid-js/layout-elk` no longer needed                                                                                                                                 | Not used.                                                                                                                                                                                                                                                                                                                                            |
| `dist/mermaid.esm.min.mjs` rejected by es-module-lexer                                                                                                                                                                                               | Not affected: we import the `mermaid` specifier.                                                                                                                                                                                                                                                                                                     |
| New diagram types (use case, keyword `usecase-beta`; 12.x options such as packet `bitOrder`, mindmap `colorBy`; ELK-only options do nothing)                                                                                                         | Render as is; `usecase-beta` noted in the agents' guide and tested.                                                                                                                                                                                                                                                                                  |
| Dependencies: chevrotain 13 (drops vulnerable lodash-es), katex 0.18 (clears the katex advisory noted in KOBE-691), DOMPurify floor 3.4.17 (12.3.0, two GHSAs), elkjs 0.12.2 added (`EPL-2.0 OR GPL-3.0-or-later`); fastdom, strictdom, uuid dropped | Licences refreshed. elkjs never installs (stub, above), so no exception and no gate question; `pnpm-lock.yaml` holds only the `link:` and the web build has no ELK code (the stub's message only). Re-check the override on each mermaid bump: mermaid imports `elkjs/lib/elk.bundled.js`.                                                           |

**Security (unchanged, now tested against the real library).** `render()`/`initialize()` API is
unchanged. `securityLevel` still defaults to `strict` and is in mermaid's `secure` key list
(`secure, securityLevel, startOnLoad, maxTextSize, suppressErrorRendering, maxEdges`); Kaiju now
passes that list plus `htmlLabels` and `layout` (`MERMAID_SECURE_KEYS`), so neither front matter
nor `%%{init}%%` can loosen strict, turn on HTML labels or pick a layout. Strict output still goes
through DOMPurify; Kaiju still shows the SVG as a `data:` `<img>`. Nothing was loosened. Open,
pre-existing (review L3): image-shape nodes (`A@{ img: "/..." }`) make mermaid load the image in
the live page during render, limited by the CSP to same-origin GETs.

## What changed in Kaiju

- `apps/web/lib/chat/mermaid.ts` (new): frozen `MERMAID_CONFIG` (`startOnLoad: false`,
  `securityLevel: "strict"`, `htmlLabels: false`, `layout: "dagre"`, `theme: "default"`,
  `look: "classic"`), `MERMAID_SECURE_KEYS`, `renderMermaid()`, `svgDataUrl()`. `components/chat/artifact-views.tsx` uses
  them (behaviour otherwise unchanged).
- `apps/web/lib/chat/mermaid.test.ts` (new, **jsdom**, real mermaid, getBBox stubbed): renders a
  flowchart and a sequence diagram whose labels carry `<img onerror>` + `<script>`, with
  `click ... "javascript:..."` and `click ... call alert(1)`, plus a `usecase-beta` diagram; then
  11 front matter / `%%{init}%%` cases trying `securityLevel: loose` (also with `secure: []`),
  root and `flowchart.htmlLabels: true`, and `layout: elk` / `elk.stress`. Asserts no
  `script`/`foreignObject`/`img` element, no `on*` attribute, no `javascript:` value, that the
  payload never ran, and that mermaid's `elkjs/lib/elk.bundled.js` resolves to the stub, which
  throws. Checked it bites: `securityLevel: "loose"` fails three tests; dropping `htmlLabels` and
  `layout` from the secure keys fails the seven htmlLabels/layout cases.
- `tools/elkjs-stub` (new, `@kaiju/elkjs-stub`, private, Apache-2.0, CommonJS): `lib/elk.bundled.js`,
  `lib/elk-api.js`, `lib/main.js` export an `ELK` class whose constructor and `layout()` throw
  "elkjs is not shipped in Kaiju (KOBE-861) ...".
- `jsdom` ^31.0.1 added as a web devDependency (MIT; dev-only). Reason: under happy-dom 21
  DOMPurify misbehaves (`sanitize('<b>hi</b><img src=x onerror=1>')` keeps `onerror`, and
  `<svg>` roots are dropped so mermaid returns `""`), so a sanitising test there proves nothing.
  The rest of the web suite stays on happy-dom.
- Licence files regenerated (`THIRD_PARTY_LICENSES.md`; `NOTICE` unchanged). No new exception.

## Bundle size (local `next build`, gzip -9 of `.next/static/chunks/*.js`)

|                                                        | mermaid 11.17.2                      | mermaid 12.4.0                                                |
| ------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------- |
| First-load JS per route (`e2e/browser` `perf:bundles`) | 805–837 KB gz                        | same (±1 KB gz noise on 5 routes)                             |
| All client JS chunks                                   | 8927 KB raw / 2712 KB gz (210 files) | 9459 KB / 2874 KB gz (217 files)                              |
| Chunks naming mermaid (crude grep)                     | 2739 KB / 745 KB gz                  | 3036 KB / 830 KB gz                                           |
| ELK chunk                                              | none                                 | 36 KB / 13 KB gz (mermaid's ELK adapter + stub, never loaded) |

Mermaid stays lazily imported, so no page's first load grows. The on-demand mermaid chunks grow by
about 160 KB gz in total, spread over the per-diagram chunks. Before the stub, elkjs added a
1.5 MB raw / 441 KB gz chunk.

## Docs evaluation

Members see no change (same look and layout; one more diagram type renders). Agents need to know
the `usecase-beta` keyword, that labels are plain text, clicks do nothing, and `layout`,
`htmlLabels` and `securityLevel` in front matter or directives are ignored: added to the
**Artifact** entry of `docs/guide/for-agents/concepts.md`.
No sandbox package changed, so the agents' Python environment pages need nothing.

## Browser check for the coordinator (gate1, after deploy)

1. As owner, in a conversation ask the agent for a mermaid artifact with a flowchart (with a
   subgraph), a sequence diagram and a use case diagram (`usecase-beta`, `actor User`,
   `User --> Login`), each its own artifact.
2. Each opens in the artifact column as an image ("Diagram: <title>"), classic look (light purple
   nodes, dagre top-down), no error fallback; the use case diagram renders.
3. An artifact with front matter `config: {layout: elk, htmlLabels: true}` (or
   `%%{init: {"layout": "elk"}}%%`) renders like the plain one (dagre, SVG labels), with no error
   fallback and no "elkjs is not shipped" error in the console.
4. Injection: an artifact
   `graph TD; A["<img src=x onerror=alert(1)>"] --> B; click A "javascript:alert(2)"` renders, no
   alert, no request to `/x`; console shows no CSP violation from the diagram.
5. Bad syntax (`not a diagram`) shows "This diagram could not be rendered" with the source.
6. Safari 17.4+ (if available): one diagram renders.

## Evidence

- Review `review-g178` (0 H, 3 M, 2 L) addressed in the second commit: M1 elkjs dropped (stub +
  `layout` secure key), M2 `htmlLabels` secure key and corrected comment/guide, M3 `usecase-beta`,
  L1 `%%{init}%%` cases; L2 moot (no exception); L3 recorded above as pre-existing.
- `pnpm --filter @kaiju/web test`: 495 files, 4589 tests passed (`lib/chat/mermaid.test.ts` 18).
- Web typecheck, `pnpm lint`, `pnpm format:check`, rename guard, web `next build`: pass.
- `pnpm licenses:update`; `pnpm license:check`: "783 packages, 3 documented exceptions"; `elkjs`
  appears in `pnpm-lock.yaml` only as `link:./tools/elkjs-stub`, and no `.next/static` chunk holds
  ELK code.
