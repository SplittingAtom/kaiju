# KOBE-912: Default theme: Catalyst-style grey light-mode page and blue icons (Default and Catalyst presets)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-912-default-theme` in `../Kaiju-wt912`
- **Depends on:** none (runs before the KOBE-898 icon sweep)

## Plan

1. Default light: Catalyst's grey page (`#f0f2f5`) behind white cards, menus, panels and the
   composer; console page grey with white panels; dark unchanged.
2. New preset token `--kaiju-icon-color`: the link blue in Default and Catalyst, unchanged icons
   in the other presets; applied through the shared button and menu components.
3. Tests: presets parity and floors (page tokens and icons), theme.css checks, button classes.
4. Docs: `docs/theming.md`, guide `appearance.md`, `whats-new.md`.

## Decisions

- **The grey is two page tokens, not `--background`.** `--background` (and `--kaiju-console-bg`)
  is the surface of ~60 menus, dialogs, inputs and toolbars inside cards (`bg-background`,
  `var(--admin-bg)`); a grey `--background` would have turned them grey and made their hover
  fills (`--muted`/`--accent`, lighter than the grey) vanish, and moving them to `--popover` would
  have changed Default's dark menus. So `--kaiju-page` (the chat root, `chat.module.css .app`) and
  `--kaiju-console-page` (`components/ui/console/layout.tsx`, the Appearance preview) are new preset
  tokens: `#f0f2f5` in Default light, `var(--background)` / `var(--kaiju-console-bg)` in Default
  dark and in every other preset (no change there). Everything inside a card stays as it was; the
  grey shows in the gutters and under the chat bar and the console header.
- **Console panels.** The console's floating panels (sidebar, page) are `--card`, white already.
  `--kaiju-console-panel` (`#f4f4f6`) stays: it is the inset/hover tint inside those white cards
  (table heads, badges, ghost and secondary hover); white would have made those hovers invisible.
- **Muted text** in Default light `oklch(0.556 0 0)` → `oklch(0.53 0 0)`: the old value is 4.22:1
  on `#f0f2f5` (the bar's search placeholder sits on the page); 4.71:1 now. Status "done" green is
  4.54:1 on the grey, the other fixed colours more. `DEFAULT_SURFACES.light.page` (custom-accent
  floor and logo-on-bar check, `packages/protocol`) is now `#f0f2f5` too, since Custom keeps the
  Default neutrals and the bar sits on the grey.
- **Icon colour.** Default and Catalyst: `var(--kaiju-brand-link)` (`#2449c7`/`#8fa8ff`,
  `#1565c0`/`#4fc3f7`), so Custom's icons follow its derived link. Other presets: `initial`
  (unset); every read has a fallback (`text-icon` → `currentColor`, `text-icon-muted` →
  `--muted-foreground`), so their icons are exactly as before. A single colour per preset could not
  do that (icons today inherit either the text or the muted text).
- **Where it applies:** `ICON_TINT` (`components/ui/icon-tint.ts`) on the shadcn `Button`'s ghost
  and outline variants (every `IconAction`: bar, rail, panel toolbars, composer, tree actions) and
  the console `Button`'s secondary and ghost; `text-icon` on menu icons (`action-menu` except
  destructive items, profile menu via `MENU_ICON`, + menu); `text-icon-muted` on the decorative
  file/folder/project icons of `file-tree`, `folder-tree`, `file-browser-parts`, `workspace-tree`.
  Only lucide icons without a `text-*` class of their own are tinted (status icons, logos, agent
  drawings keep theirs; the preview toolbar's error icon got `text-destructive`). Filled buttons
  (primary, destructive, danger) are untouched.
- **States:** hovered, open, current or active (not pressed: toggles keep their fill, and the theme toggle is pressed in dark), the icon switches to the control's text
  colour (a custom property on the button, so the state wins regardless of utility order). On the
  grey page a hover fill barely differs, so the colour change is what shows the state. Disabled
  keeps the 50% opacity.
- Raw `<button>`s styled by CSS modules (Kaiju's own outline buttons) are not tinted: the long tail
  is for the KOBE-898 icon sweep.

## Open questions (for Chris or the coordinator)

- ac-4 gate1 screenshots (Default and Catalyst, light and dark) are the coordinator's after deploy.
- Hover on text-only controls in the chat bar (profile menu) keeps its `--muted` fill, which is
  subtle on the grey; icon buttons there change colour instead.

## Evidence (acceptance criteria → test or command output)

- ac-1: `lib/theme/presets.test.ts` "default paints a grey light page…", "default reproduces
  app/theme.css byte for byte", contrast floor (page tokens added to every page rule);
  `app/page-and-icons.test.ts` (page values, roots paint them, AA on the page in both schemes);
  `app/theme-css.test.ts` unchanged and green.
- ac-2: `presets.test.ts` "default and catalyst colour icons with their link…";
  `components/ui/icon-tint.test.ts` (tint on quiet buttons only, states, own-colour icons kept);
  `app/page-and-icons.test.ts` "menus, the file tree and the folder tree…".
- ac-3: `presets.test.ts` floor rule 7 (icon colour, or the text it falls back to, ≥ 3:1 on page,
  console page, background, card, popover, muted, console bg and panel, every preset and scheme);
  `app/page-and-icons.test.ts` "icons keep 3:1…" for theme.css.
- ac-4: `docs/theming.md` (§3.1, §4.1, §4.2 page tokens, §4.3 icon colour, §8 rule 7, §11),
  `docs/guide/appearance.md`, `docs/guide/whats-new.md`. Snapshot `app/__snapshots__/chat-theme.css.snap`
  (two new Tailwind colours).
- Commands: web `vitest run` (all), protocol `vitest run`, `tsc --noEmit`, eslint, prettier,
  public hygiene, site wording, rename guard.
