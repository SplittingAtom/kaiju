# Next.js 16.5.3 security bump (2026-12-22)

Chris 2026-12-22 (KOBE-1048 question 1): bump Next.js now, outside the Dependabot batches.
16.4.x → 16.5.3: the 16.5.2 security release fixes advisories that touch the proxy, App Router
prefetch and HEAD streaming, all used by Kaiju (KOBE-1048, KOBE-1050 reports).

- New transitive packages: `@next/safe-image-optimization` and its platform builds (MIT,
  vercel-labs/next-safe-image-optimization); inventory `npm.platformPackages` row added.
- Web suite 638 files / 5708 tests pass; licence check passes.

release-note: none: no change members see (framework security update).
