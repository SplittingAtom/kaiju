---
title: Building MCP Apps for Kaiju
summary: For developers of MCP Apps (ui:// templates) that run in Kaiju, what the host offers over the bridge, the names Kaiju uses for its own extensions (the item-kind _meta key, the attach-object _meta key with describe and sample calls for suggestions, the pointer-drag notifications, the host name) and the old names it still accepts until a later release.
section: Connectors and apps
order: 2
audience: admin
---

Kaiju shows MCP Apps (the `ui://` templates of a connector's tools, protocol 2026-01-26) in a
sandboxed frame with an opaque origin. The app talks to Kaiju only over the frame's
`postMessage` bridge; members see these apps as described in
[Connectors and apps](connectors-and-apps.md). This page is for the people who build such apps.

## Your template

- One UTF-8 HTML document with `mimeType` exactly `text/html;profile=mcp-app`, at most **3 MiB**,
  served by `resources/read` as `text` or as a base64 `blob`, and listed by `resources/list`.
- An optional `io.splittingatom/contentHash` in `_meta` (the SHA-256 of the bytes) must match;
  Kaiju hashes the bytes itself either way.
- Kaiju reads at most 16 templates per check, in the order your tools name them. The 17th and
  later are reported to site admins as invalid ("cannot be pinned") and are never shown. If the
  templates it reads add up to more than 12 MiB, it skips the template check for that run (site
  admins see "App templates not checked for changes") and keeps showing the approved ones.
- A new or changed template is shown to no one until a site admin approves it in
  **Site console › Connectors**. A template that breaks these rules cannot be approved.

## What the bridge offers

- **`ui/initialize`** answers with `hostInfo` `{name: "kaiju", version: "1"}`, the host
  capabilities (`serverTools`, `logging`, `message` with text, `updateModelContext` with text and
  structured content, `openLinks`) and the host context (theme, display mode, size, locale, and
  `availableDisplayModes` `inline` and `fullscreen`). It carries no member or team identifiers.
  Decide what to do from the capabilities and the context, not from the host name.
- **`tools/call`** and **`tools/list`** go through Kaiju's server, which decides every call. An
  app may call its own connector's pinned tools that apps may see (`_meta.ui.visibility` includes
  `app`, the default) and the team exposes. A tool without `readOnlyHint: true` is refused with
  the reason `app_tool_not_granted` unless a team admin allowed your app (its `ui://` template)
  to call that tool; `tools/list` lists such a tool only once it is allowed. Deny and ask rules
  still apply and nobody is ever asked for an approval from an app (an ask rule refuses with
  `app_no_prompt`). A refused call answers with the reason and a message you can show; leave your
  state unchanged. Ask the member to confirm destructive actions in your app: the team admin's
  grant is the team's consent, your confirm is the member's. Granted calls share a limit of 10 a
  minute per member and app. A grant ends when your template or the tool's input schema or
  annotations change, and a changed annotation alone disables the tool until a site admin
  approves it again, so set the annotations right before you ship.
- **`ui/message`** puts text, or items (below), into the member's message draft. Kaiju never sends
  it for the member.
- **`ui/update-model-context`** shows a context chip (at most 8 KiB).
- **`ui/request-display-mode`** (`inline` or `fullscreen`), `ui/notifications/size-changed` and
  logging notifications (dropped).
- **`ui/open-link {url}`** opens the URL in a new browser tab. Check
  `getHostCapabilities()?.openLinks` and call `ui/open-link` from your click or key handler; a
  plain `<a target="_blank">` does nothing, because the frame may not open windows. Kaiju opens
  the tab itself (with `noopener,noreferrer`, so the page gets no opener and no referrer):
  - The URL must be absolute `https:` without a user name or password, at most 2048 characters.
    Anything else (`http:`, `javascript:`, `data:`, `blob:`, `file:`, relative URLs) is refused
    with `-32602` and nothing opens.
  - The member must have clicked or pressed a key in your app just before (the browser's user
    activation, a few seconds). Otherwise, or for a second link from the same click, the answer
    is `-32601` with `data.reason: "no_user_gesture"`.
  - A URL whose origin is on the connector's **App links** list (set by a site admin) opens
    straight away. Any other https URL first shows Kaiju's question "This app wants to open
    _host_. Open?"; if the member chooses **Cancel**, the answer is `-32000` with
    `data.reason: "link_declined"` and a message you can show. After a **Cancel**, your app's next
    link needs a new click in it. If the click is too old by the time Kaiju would open the tab,
    nothing opens and the answer is `-32000` with `data.reason: "link_blocked"`.
  - The answer is `{}` once the tab opened. Each open is recorded in the audit log with the
    destination host only.
- Everything else, `ui/download-file`, `resources/*`, `sampling/*` and `elicitation/*` included,
  is refused with JSON-RPC error `-32601` and `data.reason: "not_allowed_in_kaiju"`.

Limits per frame: 40 messages per second, 64 KiB per message, 10 requests per second, one tool
call at a time (at most 4 waiting), results up to 4 MiB, `ui/message` text up to 4 KiB.

## Items in the draft

A `ui/message` whose content holds MCP `resource_link` blocks puts each link in the draft as a
removable chip instead of the text (at most 20, unique by `uri`). Kaiju reads `uri` (a scheme
first, at most 2048 characters; `javascript:`, `data:` and `vbscript:` are refused), `name` (at
most 200 characters, no backtick or control characters; this is what the model sees) and the
item's kind from `_meta["io.kaiju/item-kind"]`, which picks the chip's icon: `catalog`,
`namespace`, `schema`, `table`, `view`, `column`, `file`, `folder`, `query`, `dashboard` or
`document`. Any other value, or none, shows a generic item.

Send a text block before the links as well: a host that does not show chips still gets the text.

### Describe and sample calls for suggestions (`composer.attachObject`)

A picker can help Kaiju suggest what to ask about an item it puts in a new conversation (see
[Suggestions for your attachments](chat/smart-starters.md#suggestions-for-your-attachments)): add
`_meta["io.kaiju/attach-object"]` to the `resource_link`, an object with any of

- `objectKind`: `table`, `view` or `item` (default: the item kind when it is `table` or `view`,
  else `item`);
- `ref`: the object's reference for your tools, at most 512 characters, no control characters
  (default: `name`);
- `describe`: `{tool, arguments}`, a read-only tool of your own connector that returns the
  object's columns and types;
- `sample`: `{tool, arguments}`, a read-only tool of your own connector that returns its first
  rows.

No other key is allowed; a malformed value is ignored and the chip still goes in. Kaiju takes the
connector from the frame, never from the app, and the server checks each tool again before it
runs one: pinned, read-only, offered to apps, in the workspace's exposure and allowed by policy,
with the member's own credential. A tool that fails a check gives suggestions from the name
alone. Only a `ui/message` from the app's own frame carries this; an item dragged out of the frame
gets a chip but no suggestions.

## Dragging an item out of the frame

Browsers do not deliver a native drag from a sandboxed frame to the page around it, so an app
drives the drag with captured pointer events and tells Kaiju over the bridge with four
notifications (no `id`; coordinates are the pointer's position in the frame's viewport, in CSS
pixels, and may be negative or beyond the frame):

| Notification                      | Params              | When                                       |
| --------------------------------- | ------------------- | ------------------------------------------ |
| `kaiju/notifications/drag-start`  | `{item, x, y}`      | The press became a drag (the item ≤ 8 KiB) |
| `kaiju/notifications/drag-move`   | `{x, y}`            | The pointer moved                          |
| `kaiju/notifications/drag-end`    | `{x, y}`            | The pointer was released                   |
| `kaiju/notifications/drag-cancel` | `{}` (or no params) | Escape, a lost capture, the frame hidden   |

Kaiju draws the dragged chip and lights the composer while the pointer is over it; a release over
the composer adds the same chip a click would. A move, end or cancel without a live drag is
ignored, and a new start replaces the live drag. Today the composer takes a dragged item in the
Lakehouse item shape `{kind, catalog, namespace?, name?, identifier, uri}`.

## Names before the rename

Kaiju was called Kobe before, and apps built then use the old names. Kaiju still accepts them,
exactly like the new ones, so those apps keep working with no change:

| New name (use this)               | Old name, still accepted         |
| --------------------------------- | -------------------------------- |
| `_meta` key `io.kaiju/item-kind`  | `io.kobe/item-kind`              |
| `kaiju/notifications/drag-start`  | `kobe/notifications/drag-start`  |
| `kaiju/notifications/drag-move`   | `kobe/notifications/drag-move`   |
| `kaiju/notifications/drag-end`    | `kobe/notifications/drag-end`    |
| `kaiju/notifications/drag-cancel` | `kobe/notifications/drag-cancel` |
| `hostInfo.name` `kaiju`           | was `kobe` (sent, not read)      |

- When a link carries both keys, the new one wins.
- An app may send each drag notification under both names while it moves over: Kaiju keeps one
  drag per frame whichever name a message uses, so the item is dropped once.
- Kaiju sends nothing under the old names; `hostInfo.name` is `kaiju` only.

**Removal plan.** The old names will be removed in a later release, once the apps that use them
(Catalyst's) have switched to the new ones. That removal is tracked on its own and will be
announced in [What's new](whats-new.md) beforehand. Switch to the new names now.

## Related

- [Connectors and apps](connectors-and-apps.md)
- [Site admin overview](admin/site-admin.md)
