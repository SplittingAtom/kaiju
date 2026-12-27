# KOBE-880: HTML iteration P5b: preview tools on rendered HTML (HI12)

- **Status:** merged (PR #815)
- **Branch / worktree:** `kobe-880-preview-tools` in `../Kaiju-wt880`
- **Depends on:** KOBE-873/874 (frame routes, Rendered tab), merged

## Plan

Toolbar over the workspace file's Rendered frame (widths, zoom, Reload, Pick an element, errors
badge); a bridge script inside the page posts errors and picks to the host; picks become composer
chips, errors go to the composer through the gated insert used for MCP App text.

## Decisions

- **How the bridge reaches the page.** The frame CSP (`FRAME_HEADERS`) already allows inline
  scripts (`script-src 'unsafe-inline'`), and the routes already prepend the WebRTC guard. The
  bridge (`PREVIEW_BRIDGE` in `packages/protocol/src/preview-bridge.ts`) is prepended right after
  it by `workspaceFrameDocument`, so all four workspace frames (file, proposal, file version,
  project commit) carry it; artifact and app frames do not. Headers unchanged, pinned by a
  `toEqual` test in `services/server/src/artifacts/frame-document.test.ts`. No newline is added,
  so error line numbers are the file's.
- **Bridge security.** No network, eval or HTML sinks (static test). Listens only to messages
  whose `source` is `window.parent`, shape `{tag, type: "pick", on: boolean}`. Posts with target
  `*` (the frame cannot know the parent origin; frame-ancestors 'self' keeps it Kaiju; it sends
  only page content). Error reports capped at 50 per load, strings cut in-frame.
- **Host checks.** `frameMessageOf` (`apps/web/lib/files/preview-tools.ts`): `event.source` must
  be this iframe's `contentWindow`, `event.origin` must be `"null"` (opaque), and the data must
  parse with the strict, bounded zod schema `previewFrameMessageSchema`. Page text is rendered as
  React text only; invisible/bidi characters are dropped and `<app-context` is neutralised in
  chip labels. The page's own scripts can post the same shapes (they share the window): the worst
  case is a fake error or chip, which the member sees before sending.
- **Send to agent** uses `composerInserts` (the MCP App insert channel): the text arrives with a
  "From the page's errors" marker and Send stays blocked until the member confirms or edits it;
  limited to 4 KiB (extra errors counted).
- **Chips** are a new `PagePickStore` on the session (the composer on screen attaches its draft);
  on send they are appended to the message text as `[Picked in the page: …]` lines, so no protocol
  or server change for messages.
- **Source line** is found host-side: the n-th start tag of that name in the saved file (comments
  skipped), rejected when the picked id does not match; never for `script` elements. Unknown when
  scripts added elements or the file was truncated.
- Preview tools are on the workspace file's Rendered tab (and the plain frame view of an HTML
  file); proposal and Compare tabs keep the plain frame.

## Open questions (for Chris or the coordinator)

- None blocking. Possible follow-up: the tools on proposal / Compare tabs.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/files/preview-frame.test.tsx` "toolbar (ac-1)"; `preview-tools.test.ts` widths.
- ac-2: `preview-frame.test.tsx` "page errors"; `lib/files/preview-bridge.test.ts` (error reports, cap).
- ac-3: `preview-frame.test.tsx` "pick an element"; `lib/chat/page-picks.test.ts`; `preview-tools.test.ts` sourceLineOf/describePick; bridge test.
- ac-4: `packages/protocol/src/preview-bridge.test.ts` (schema, no sinks, parent-only); `preview-tools.test.ts` frameMessageOf; `frame-document.test.ts` headers pinned; db frame tests updated to the new prefix.
- ac-5: `docs/guide/files/file-editor.md` (Preview tools for HTML pages), `docs/guide/whats-new.md`, `docs/guide/for-agents/working-in-a-sandbox.md`.
