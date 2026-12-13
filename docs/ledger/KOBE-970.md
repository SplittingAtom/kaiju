# KOBE-970: one-row, file-type-aware file toolbar

Branch `kobe-970`. Decisions TB-1..TB-6 (Chris 2026-12-10) in the Hadron ticket.

## What changed

- `apps/web/components/files/file-toolbar.tsx`: `FileToolbar`, one fixed-height row (`h-9`, no
  wrap), `role=toolbar` with roving tabindex (Left/Right wrap, Home/End; arrows stay in text
  fields), status at the right, More (⋯) menu. A hidden measuring layer + ResizeObserver feed
  `foldTools` (`lib/files/toolbar.ts`), which folds the lowest `fold` rank first.
- `toolbar-tools.tsx`: icon buttons (tooltip with name, shortcut and disabled reason;
  `aria-disabled` so they stay focusable), choice dropdowns, segmented Rendered/Raw (eye/code),
  text, custom controls (PDF page field); More menu entries (submenus for choices).
- `toolbar-slot.tsx`: a viewer publishes its tool groups to the enclosing editor's row
  (rendered HTML preview tools, TB-3); otherwise it renders its own row.
- Fold ranks (`FOLD`): preview 10 < extras 20 < History 30 < Save As 40 < kernel Start/Restart
  50 < Run 60. Never fold: Save, view switch, Stop, a busy kernel's Interrupt, PDF page nav.
- PDF and image viewers, notebooks and `.py` files use the same row. `EditorToolbar`/`ModeSwitch`
  removed; Raw is now a pressed-state button, not a switch.
- Shortcuts in tooltips (`TOOL_SHORTCUTS`) are editor/viewer keys only; clash test in
  `lib/shell/shortcuts.test.ts`.

## Docs

Guide: `files/file-editor.md` (new "The file toolbar" section, preview tools as dropdowns),
`files/notebooks.md`, `getting-started/layout.md`. Release note
`2026-12-12-1623-one-row-file-toolbar.yaml`.

## Verification

Unit/component: `lib/files/toolbar.test.ts`, `components/files/file-toolbar.test.tsx` (kinds,
tooltips, keyboard, folding, slot, axe), updated file/notebook tests. Browser spec
`e2e/browser/tests/file-toolbar.spec.ts` for the coordinator to run on gate1 after deploy.
No DB tests touched.

## Review fixes (PR #935)

Focus moves to More (or the first stop) when the focused tool folds or unmounts; disabled More
entries are `aria-disabled`, focusable, with the reason as visible text; pressed/expanded tools
are checkbox items in More; History keeps its name (pressed when open); PDF/image zoom out, level
and zoom in fold as one `unit`; the row scrolls horizontally instead of clipping; count badge
uses the danger tokens. Tests in `file-toolbar.test.tsx` and `lib/files/toolbar.test.ts`.
