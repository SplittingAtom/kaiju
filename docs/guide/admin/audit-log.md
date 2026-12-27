---
title: Reading the audit log
summary: The Site audit log and a workspace's Audit view in the log viewer — one-line rows, the event detail panel with its JSON and permalink, search, time presets and filters saved in the link, chips and filtering from an event, Follow for new events, exporting the filtered view as CSV or NDJSON, keyboard keys, and what the Site does not see of a workspace's events.
section: Site admin
order: 5
audience: admin
---

Kaiju records every audited action in one append-only log. Two places show it, in the same log
viewer:

- **Site console → Audit log** (`/admin/site/audit`), for the **Owner** and **Admins**: every
  event on the site, with a **Workspace** column and filter, the client's IP address and user
  agent while they are kept, and **Verify chain** for the log's integrity.
- **Team console → Audit view** (`/admin/team/audit`), for **workspace admins**: every event of
  that workspace, with its full details. There is no Workspace filter there, and no client
  details. A banner above the log names any site admin who has break-glass access right now.

Nothing in either view can change the log.

## The list

Each event is one line, newest first: when (to the second; hover for the exact time), who, the
workspace (Site log only), the action with an icon for its kind, and its details in short
(`key=value`). The list keeps loading older events as you scroll; **Load older events** under it
does the same. The line under the list says how many events are loaded and when the whole log for
your filters is there. The list holds at most the newest 5,000 events; past that a note says older
ones are left out (narrow the filters, or export the view).

## An event's details

Click a line, or press **Enter** on it, to open its details beside the list:

- **When**, **Who** (with "via agent" and the thread, run and tool call when a person acted
  through the Kaiju connector; see [Administering from a conversation](admin-from-a-conversation.md)),
  **What**, and on the Site log the **Workspace** and **Client**.
- **Event as JSON**: the whole event as a tree you can fold and unfold. Tool and setting names
  recorded before the rename to Kaiju are explained with today's name.
- **Copy JSON** copies the event. **Copy link** copies a link that opens this event in this view
  (a permalink), with your current filters (not the search); anyone who opens it needs the same access to the log.
- **Filter** next to the actor, the action and (Site log) the workspace, and **Search** next to
  each detail value, narrow the log to it and close the panel.

An agent's read of a connector resource (`mcp.resource_read`) records the resource's URI only as
its SHA-256 (`uriSha256`) and scheme, never the URI itself, which can name a customer or a
document. To check whether an event read a URI you know, type it in **URI to compare** in the
event's details and press **Compare**: the URI is hashed in your browser and never sent.

**Escape** or **Close** closes the panel and puts you back on the list.

## Search and filters

The bar above the list holds:

- **Search**: words or part of a value, matched against the action name and the event's detail
  values, ignoring case (for example a repository, a host, an id). From 3 to 200 characters. Each
  admin can run 60 searches a minute.
- **Time**: Any time, Last 15 minutes, Last hour, Last 24 hours, Last 7 days, or **Custom range**
  with **From** and **To** in your time zone (**To** includes its whole minute).
- **Category**, **Action** (the exact name, such as `sandbox.runtime_tampered`), **Actor** and, on the Site log, **Workspace**.

Press **Apply** (or Enter) to use them; **Clear** goes back to the whole log. Each filter in use
shows as a chip under the bar: press it to remove that filter. The filters and the open event are
kept in the page's address, so you can bookmark a view or send the link to another admin. The
search is not: it can hold a person's name, so it stays on your page only.

## Follow

**Follow** shows new events as they are recorded: every few seconds they appear at the top, and a
screen reader hears how many arrived. Follow pauses while you have scrolled down the list or have
an event open, and picks up again when you are back at the top. On a view with no events yet, it
waits for events newer than the newest one in the log. Press **Follow** again to stop.

## Export

**CSV** and **NDJSON** under **Export the filtered view** download every event your filters and
search select (not only the ones loaded), in the format of the audit export: CSV with one row per
event, or NDJSON with one JSON event per line. Each admin can start six exports a minute. Every
export is itself recorded (`audit.exported`), noting whether filters narrowed it but never which.

## Keyboard

| Key                | What it does             |
| ------------------ | ------------------------ |
| `/`                | Go to Search             |
| `j` or `↓`         | Next event               |
| `k` or `↑`         | Previous event           |
| Home, End          | First, last loaded event |
| Page Down, Page Up | Ten events down or up    |
| Enter              | Open the event's details |
| Escape             | Close the details        |

The list is one stop for **Tab**; the keys move within it.

## What the Site sees of a workspace's events

The Site log shows a workspace's events without anything that points into its conversations
(thread, message, run, learning pass, candidate, tool call or approval ids, thread folder names,
skill draft names, a team skill's old and new names when it is renamed, the reason recorded for a connector tool call, and the "via agent" line). Search on the Site log only matches what the Site log shows, so it
cannot find a workspace event by one of those values; the export and permalinks follow the same
rule. The workspace's own **Audit view** keeps the full record.

IP addresses and user agents are shown on the Site log only for the period set in **Settings**
(12 hours unless changed) and are erased after it.
