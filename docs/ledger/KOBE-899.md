# KOBE-899: Themed logo follow-ups: own light/dark colours, suggest the switch, preview both themes

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-899-themed-logo` in `../Kaiju-wt899`
- **Depends on:** KOBE-562 (merged)

## Plan

1. Logo colours per scheme, stored as two `site_settings` keys, contrast-checked server-side with a
   shared protocol helper, applied as a CSS custom property and in the themed favicon.
2. Server reads an SVG logo's paints from the TH8 walk; the public branding names them
   (`logo.paint`); Appearance suggests the switch and warns about low contrast.
3. Preview: already light and dark side by side (KOBE-501); it now takes the draft logo colours.
4. Guide, docs/theming.md, whats-new.

## Decisions

- Storage: `branding.logo_color_light` / `branding.logo_color_dark` (`#rrggbb` lowercase; unset =
  theme text). API `logoColors: {light, dark}`; a PUT may name one scheme; `null` clears (the row
  is deleted). Reset clears both. Audit `site.branding.updated`, settings `logo_color_light` /
  `logo_color_dark`, value the colour or `default` (enum extended in `platform.ts`, doc row in
  `platform.doc.ts`, `audit:doc` regenerated).
- Contrast: `checkLogoColours` / `logoContrast` in `packages/protocol/src/theme/logo.ts`: 3:1
  (WCAG 1.4.11) against the page and panel of `DEFAULT_SURFACES` per scheme, the same surfaces the
  accent floor measures; refused 422 `contrast_floor` with `failures` (rule `logo_on_bar`), worded
  by `appearance-contrast.ts`. Presets' own surfaces are not measured (same as the accent floor).
- Applied: `.themed { color: var(--kaiju-logo-color, var(--foreground)) }`; `brandingCss(theme,
scope, logoColors)` declares `--kaiju-logo-color` in both schemes once either is set (the unset
  one as `var(--foreground)`), so the default preset now emits CSS only when a colour is set. The
  preview always declares it on its roots. Favicon: `faviconSchemeStyle(colours)`; the derived
  cache key includes the colours. Hover/current-page colours unchanged.
- Colours are edited (and sent) only while the switch is on in the draft.
- Paint reading: `services/server/src/branding/svg-paint.ts`, a second `SvgSink` over `checkSvg`
  (no second parser), cached per logo sha256 like the variants. `logo.paint` is public (it says
  only what the public SVG already shows).
- The Kaiju MCP `site_branding_*` tools do not expose the colours (console only, like uploads);
  their loose answer schema ignores the new fields.

## Docs

- `docs/guide/appearance.md`: new "A one-colour logo in both themes" section.
- `docs/guide/whats-new.md`: "Logo colours for light and dark".
- `docs/theming.md` §2 (Logo colours row, themed logo colour) and §2.1 (favicon colours, paint
  reading).

## Open questions (for Chris or the coordinator)

- ac-4's gate1 browser check (one-colour transparent SVG in both themes) needs a deploy; not done
  by this agent.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/branding/site-branding.db.test.ts` "Logo colours (KOBE-899)" (store,
  clear, audit, 422 under 3:1, favicon style), `store.test.ts`, `svg-themed.test.ts`,
  `packages/protocol/src/theme/logo.test.ts`, `apps/web/lib/theme/branding-css.test.ts`,
  `components/shell/logo.test.tsx`, `appearance-page.test.tsx` (saves colours, Save off when faint).
- ac-2: `svg-paint.test.ts`; `appearance-logo-colour.test.tsx` (suggestion, warning, quiet cases);
  `appearance-page.test.tsx` (one-click turn on).
- ac-3: `preview-css.test.ts` (both roots take the draft colours); preview layout unchanged.
- ac-4: guide updated; browser check pending (see above).
