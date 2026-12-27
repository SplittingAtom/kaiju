# KOBE-656: MCP Apps: implement ui/open-link (open a link in a new tab)

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #853, #854); earlier: in review (migration PR #853, feature PR stacked on it)
- **Branch / worktree:** `kobe-656-app-open-link` (feature), `kobe-656-link-origins-migration`
  (migration, lands first) in `../Kaiju-wt656`
- **Depends on:** none

## Plan

1. Migration PR: `connectors.link_origins text[]` (site table, no RLS): https origins, optional
   leading `*.`, optional port, no path; at most 32; checked in SQL (`connectors_link_origins`).
2. Feature PR: bridge `ui/open-link`, member route that decides and audits, admin allowlist
   editor next to the template pins, confirm dialog, docs.

## Decisions

- Binding (Chris 2026-12-06): a URL outside the allowlist shows Kaiju's confirm dialog; an
  allowlisted https URL opens directly with `noopener,noreferrer` after a gesture in that frame.
  Frame sandbox unchanged (`allow-scripts` only).
- The allowlist is a column on `connectors` (site-wide, like the pins), not a team setting.
- The server decides (`POST /v1/team/apps/:appId/links {url, confirmed?}` → `open`/`confirm`,
  host): allowlist match, live-app check (MA8), audit `mcp.app_link_opened` (connector, member,
  template uri + sha256, host, `via` allowlist|confirmed). The browser never holds the list.
  Opens are audited before the tab opens; asks and Cancels are not audited.
- Gesture = `navigator.userActivation.isActive` (UAv2 propagates a click in the child frame to
  the page) AND `document.activeElement === that iframe`. One per gesture: one request at a
  time per frame, plus a 1 s per-frame cooldown after an open (browsers also spend activation on
  `window.open`). The transient window is the browser's (~5 s), not the brief's "~2 s".
- Confirm path: the member's Open click is itself a page gesture; Kaiju calls `window.open` within
  that activation.
- Security review (coordinator, 2026-12-07): a Cancel or a blocked tab also starts the per-frame
  cooldown; the dialog never returns focus to the frame (focus goes to the app's card), so the
  next link needs a new click in the frame; Open is disabled for 500 ms after the question shows
  (focus starts on Cancel). Audit only real opens: the browser opens only while the page holds
  activation (else `link_blocked`, nothing audited) and then reports `opened: true`, which the
  server audits after re-checking allowlist or confirmation.
- Cancel → `-32000 {reason: "link_declined"}` with a message. Wildcard `*.host` = any subdomain
  depth, never the bare domain; no port = 443 only.
- Preview bridge (admin template review) still refuses `ui/open-link`, like every call there;
  its test is unchanged.
- Admin editor: **App links** textarea under App templates in Review (shown when the connector
  has templates); `PUT /v1/site/connectors/:id/link-origins`, audited
  `mcp.connector.link_origins_set` on change. No default for Foundry is seeded: an admin enters
  the Foundry apps origin on the test install.

## Open questions (for Chris or the coordinator)

- ac-1/ac-7 real Chromium + Firefox click on the Foundry Application and Workspace Pickers needs
  a gate1 deploy with the allowlist set (not run here: no browser against gate1 in this lane).

## Evidence (acceptance criteria → test or command output)

- ac-1: `host-bridge.test.ts` (openLinks advertised), `host-bridge.interop.test.ts` (ext-apps
  `App.openLink` resolves), `app-frame.test.tsx` (window.open with noopener,noreferrer).
- ac-2: `host-bridge.test.ts` each scheme → -32602; `open-link.test.ts`; route 422 in
  `team-apps.db.test.ts`.
- ac-3: `team-apps.db.test.ts` "app links"; `app-frame.test.tsx` Open / Cancel.
- ac-4: `host-bridge.test.ts` no gesture, one at a time + cooldown; `app-frame.test.tsx`.
- ac-5: `app-frame.test.tsx` sandbox stays `allow-scripts`.
- ac-6: `team-apps.db.test.ts` audit rows (host only, no query).
- Docs: building-mcp-apps, admin/site-admin (App links), connectors-and-apps, whats-new.
