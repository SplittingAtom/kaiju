# @kaiju/elkjs-stub

Stands in for [elkjs](https://github.com/kieler/elkjs) (EPL-2.0 OR GPL-3.0-or-later), a
dependency of mermaid 12. `pnpm-workspace.yaml` overrides `elkjs` with this directory, so elkjs is
never installed or bundled. Kaiju makes `layout` a mermaid secure key, so diagrams always lay out
with dagre and never reach ELK; if anything constructs it, it throws. Re-check mermaid's import
path (`elkjs/lib/elk.bundled.js`) on every mermaid bump (KOBE-861).
