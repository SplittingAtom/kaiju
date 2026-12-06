---
title: The Kaiju screen
summary: What the top bar, the rail, the conversation column and the artifact column are for, and how the screen changes on a phone.
section: Getting started
order: 2
audience: member
---

Kaiju's screen has four parts: a bar along the top, the rail on the left, the artifact column in
the centre (while something is open in it) and the conversation on the right. Each column is a
floating card you can show or hide.
This page tells you what lives where.

## The top bar

From left to right:

- **The site name or logo.**
- **Thread search**: type to find a conversation by its title or content.
- **My area**: **Agents** and **Skills**.
- **Site console**, shown only to site admins. See [Site admin overview](../admin/site-admin.md).
- **Notifications**: scheduled runs, catalog skill and team changes, memory reviews that need
  you (see [Memory](../memory.md#memory-in-your-notifications)), Repo conversions you started (see
  [Workspaces and projects](../files/workspaces-and-projects.md#notices)) and, for Workspace admins,
  git tokens about to expire. Each opens where you act.
- **Docs**: opens this guide in a panel over your conversation, the way the consoles open. Pick a
  page from its contents; **Close** or Escape takes you back to the conversation as you left it.
  Each page has its own address (`/docs/<page>`), so you can share a link to it.
- **Dark theme**: switches between light and dark. See [Appearance](../appearance.md).
- **Profile** (the person icon at the right end): **Projects**, **My memory** (its **Memories** and
  **Notes** tabs), **My schedules**, **My connectors**, **My approvals**, **My shared cases**,
  **Sign-in methods** (your organization's sign-ins linked to your account, with **Unlink**; shown
  when your site uses single sign-on) and **Sign out**, each with its icon. `/memory` and
  `/schedules` in the message box, and the command palette, open My memory and My schedules too.

## The rail

The rail is the left column. Its top line holds, in order:

- the **Workspace** switcher (the workspace's name; a menu when you belong to several);
- **New conversation**;
- **Threads panel**, which opens your conversations over the screen (see
  [The Threads panel](../chat/threads-panel.md));
- **Files panel**, which shows or hides your files in the rail;
- **Team console**, shown only to team admins (see [Team admin overview](../admin/team-admin.md));
- **Collapse the rail** (Ctrl+B or Cmd+B toggles it).

Below the top line are two tabs. **Files** shows the workspace tree: your projects and **My
files**. The gear icon beside the **Projects** heading (**Manage projects**) opens the projects
page. **Apps** appears only when a site admin has placed an app in the rail for you; it runs one
picker app you choose from its list. With the keyboard, Left and Right (or Home and End) move
between the tabs. The message box's **+** menu (**Browse apps**), **Mod+Shift+X** and the command
palette also select the Apps tab; **Mod+Shift+F** selects Files. The rail opens on whichever tab
you used last. See [Connectors and apps](../connectors-and-apps.md).

Drag the rail's right edge to make it wider or narrower. As it narrows, the Files rows keep their
names: file sizes and badges such as a project's role hide first, and names are shortened only
after that; hover a row to see what is hidden. See
[Narrow rail](../files/workspaces-and-projects.md#narrow-rail).

**Collapse the rail** leaves a strip of icons: **Expand the rail**, your workspace's initials (its
name and your role on hover; a menu of your workspaces when you have several), **New
conversation**, **Show threads**, **Show files** (or **Show apps** when you were last on Apps) and,
for team admins, **Team console**.

## The conversation column

The conversation column, on the right, is the conversation on screen; it takes all the room
beside the rail while the artifact column is closed. At the top are its title (for a conversation in
a project, "Project / name"; click the name to rename it) and the **Conversation tree** button.
The thread's other actions are in its row menu in the Threads panel, in the command palette and as
slash commands. If the
thread was forked from another one, a lineage strip above it links back to the original. The
message box sits at the bottom with its toolbar: the **+** menu, the agent, the model and the
thinking level. Under it a context gauge shows how full the model's context is; click it to see
what the model was sent (see [The Context panel](../chat/context-panel.md)). See
[Writing messages](../chat/composer.md).

## The artifact column

The centre column, between the rail and the conversation, holds tabs for things you open: files from the Files panel, artifacts the agent
made, app cards and notebooks. It keeps up to 20 tabs. Show or hide it with **Show or hide the
artifact column** or Ctrl+Shift+A (Cmd+Shift+A), and drag its right edge to make it wider or
narrower. Below 820 pixels wide it opens as a full-screen sheet over the conversation, with **Back
to the conversation**. Files open in the editor or a viewer there; see
[Editing files](../files/file-editor.md).

Files and artifacts are for different things. A page or document you will want changed, such as an
HTML itinerary or a Markdown report, is one file in My files: the agent opens it here and changes
that file (it proposes the change for you to review while the file is open), and never keeps a
second copy as an artifact. Artifacts are for one-off output that is not revised, such as a chart,
a diagram or a table. An artifact keeps every version the agent made: step through them with the
version arrows, and choose **Compare with previous** (or a version in **Compare with…**) to see
two versions in **New version**, **Diffs** and **Old version** tabs (HTML and SVG in the same
locked-down frame, Markdown rendered; other kinds show the Diffs alone); **Close Compare** goes
back. A file the agent **shares** is a download card in the conversation: a copy
of the file as it was then, which says when the file has changed since; see
[Shared copies](../files/file-editor.md#shared-copies).

## On a phone

Below 768 pixels wide the rail becomes a drawer. The bar shows a button with the workspace's name
(**Show the workspace**) that opens it, and a **Menu** button for the rest of the bar. Close the
drawer with **Close the workspace**. Wide-only features, such as the lines between threads and
files in the Threads panel, are not shown on narrow screens; their lists still work.

## Getting around by keyboard

Press Ctrl+K (Cmd+K) to search actions, threads and files, or **?** to see every shortcut. See
[Keyboard shortcuts](../reference/keyboard-shortcuts.md).
