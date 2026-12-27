---
title: The Threads panel
summary: How to find, file, archive, delete, clean up, restore and export conversations, see which thread and folder has new activity, (with your notes, memories and Learn from this chat records), and see which files each thread used.
section: Chat and threads
order: 2
audience: member
---

Every conversation is a thread. The Threads panel is where you find, organise and clean up
threads. Open it with **Threads panel** on the Workspace Rail's top line (on a phone, from the workspace
drawer). Clicking a thread's title opens it and closes the panel. While the list loads, grey
placeholder rows stand in for your threads (and, on wide windows, the Workspace Rail waits), so
nothing jumps sideways when the titles arrive.

## Search and export

Search sits at the top of the panel: **Search threads** looks through thread titles and content,
and a hit opens on the branch where it was found. The bar's thread search does the same from
anywhere.

**Export my conversations** downloads all your threads in this workspace as a zip, as Pi sessions
and Markdown, including every branch and each thread's folder. The zip also holds your personal
notes and, in `memory-items.json`, your own memories: the ones you keep in this workspace and your
portable preferences, each with its kind, tags, status, dates and every kept version you wrote (with
the conversation of yours it came from and quotes of your own messages). Workspace and Site
memories, and anything other people wrote (including messages copied into a fork), are not
included; an item's `notes` says when something was left out. A legal hold does not change what
you get. `memory-learning.json` holds what Learn from this chat kept for you in this workspace:
your learning passes, the suggestions they found for you (saved, dismissed, expired or still open),
your dismissals, how far each conversation was read, and the Workspace proposals and project
suggestions you made with their outcome and any reason given. Quotes are kept only from your own
messages in your own conversations, and who decided is not included. Memories you kept in a
workspace you have left are not in any export. To download one
conversation as Markdown, use `/export` in it.

## Folders

On windows 820 pixels and wider the folder tree is on the left and the chosen folder's threads
beside it; on narrower windows a folder dropdown sits above the list. The tree holds:

- **Current**: your threads that are not filed, with **Archived** folded under it;
- the workspace's folders, which every member sees (each member sees only the threads in them they
  may read);
- **Deleted**: threads in Trash.

The list beside it groups the threads under headings, in this order, each shown when it has
threads: **Pinned**, each project by its name, **Your threads**, **Scheduled** (conversations a
[schedule](../agents/agents.md#schedule-an-agent) started), **Workbench** (test chats), **Shared
with me**, **Archived** and **Trash**.

**+ New folder** adds a folder. A folder's **⋯** menu has **Rename**, **New folder inside**
(folders nest up to three levels), **Move to…** and **Delete**. To file a thread, use **Save to
folder…** in its **⋯** menu, drag it onto a folder, or type `/folder <name>` in it. A thread lives
in one folder at most. A fork of a filed thread starts in the same folder.

## Where the new activity is

The **Threads panel** button shows a red dot while one of your threads is running, waits for your
approval, or has new activity you have not seen (a run that ended while you were in another
thread). The panel shows you which:

- a thread's row has a dot beside its title: **green and pulsing** while it runs, **amber** while
  it waits for your approval, and **red** (the button's own dot) for new activity you have not
  seen. The red dot clears when you open the thread;
- a folder holding such a thread shows a red dot too, in the tree (**Current**, **Archived** and
  the workspace's folders; a folded folder also shows its subfolders') and in the folder dropdown
  on narrower windows (for example `Reports (4) ● 1 new`);
- **Next new activity**, beside search while any thread has some, opens the next such thread.

Screen readers hear the state with the row ("New activity", "Running", "Waiting for your
approval") and the count with the folder ("Reports, 1 with new activity").

## A thread's row

A thread's pin, trash can and **⋯** menu sit right after its title. Pointing at a row (or reaching
it with the keyboard) shows a pill behind it. The **⋯** menu (**Thread actions**) holds **Copy** (the
branch on screen as Markdown), **Regenerate** and **Regenerate with** (the last answer, again or
with another model), **Pin** (or **Unpin**), **Move to project**, **Save to folder…**, **Archive**
(or **Unarchive**), **Share**, **Make a skill from this**, **Build an agent**, **Make an agent
from this conversation** (see [Agents](../agents/agents.md)), **Files (N)…** (when the thread used files), **Open in split** (the thread beside the one on
screen; see [Two conversations at once](../getting-started/layout.md#two-conversations-at-once))
and **Delete**.

The conversation on screen has its row highlighted. With two conversations open, both rows are
highlighted, each with **1** or **2** for the conversation it is in, and screen readers hear "On
screen, conversation 1 of 2" with the row. A thread on screen never gets the red new-activity dot,
unless its conversation is collapsed to a strip: then a run that ends there gets the dot like any
thread you have not seen.

## Archive, delete and restore

- **Archive** moves a thread out of Current into Archived; **Unarchive** brings it back.
- **Delete** moves a thread to Trash (the **Deleted** folder) at once, without asking; a
  notification offers **Undo** for 8 seconds (see
  [Notifications](../getting-started/layout.md#notifications)). In Trash,
  **Restore** puts it back where it was, folder included, and **Delete forever** asks first, then
  removes it. Threads in Trash are deleted for good after 30 days.

Archiving or deleting a thread also ends the approvals you remembered for "this conversation".

## Clean up dormant threads

**Clean up**, next to Export at the top of the panel, finds threads you haven't used for a while
and moves them to Trash in one go.

1. Choose **Clean up**. A bar opens under the search: **Threads idle for** 30 days, 90 days
   (the default), 6 months, 1 year, or **Custom** with a number of days (1 to 3650). Idle means no
   message and no run since then.
2. In the place you are looking at (Current, Archived or a folder), your matching threads show in
   **bold** with a ticked checkbox each, and the bar counts them ("12 threads idle for 90 days").
   Untick any you want to keep; the count says how many are still ticked.
3. **Show only these** lists just the matches, with when each was last active; press it again to
   go back to the full list. Your ticks stay either way.
4. **Move N to Trash** asks once ("Move 12 conversations to Trash? You can restore them for 30
   days.") and moves the ticked threads. Cancel leaves everything as it was.

What is matched:

- only your own threads: threads others shared with you, also in a shared folder, are never
  matched;
- pinned threads only when you tick **Include pinned threads**;
- never a thread with a run going or waiting for your approval, and never threads already in
  Trash (Clean up does nothing in **Deleted**).

The threads go to Trash exactly as with **Delete**: **Restore** brings each back for 30 days, after
that they are deleted for good, and their remembered approvals end. **Done** closes the bar. The
checkboxes, the period choices and the buttons work with the keyboard, and a screen reader hears
the count and, after the move, how many went to Trash and how many were skipped.

## Which files a thread used

Kaiju records a link whenever a thread's agent reads or writes a file in My files or in a project
with its file tools, and when a file is attached, uploaded or shared in that thread. Shell commands
are not looked at, so a file the agent only touched through `bash` has no link.

- **Three rails.** On windows 1,100 pixels and wider the panel shows folders, threads and a
  workspace rail with your file tree. The workspace rail is read-only here: open folders, and click
  a file to open it in the canvas.
- **Resize.** Drag the line between the threads and the workspace rail, or focus it and use the
  arrow keys (Left widens the rail), Page Up/Down and Home/End; Enter or a double-click goes back
  to the default. Your width is remembered on every device you sign in on.
- **Lines.** Point at a thread (or focus it) and lines run to the files it used: a **solid** line
  for a file it wrote or changed, a **dashed** line for one it only read. A file inside a closed
  folder links to the folder, with a count; files scrolled out of view show as "N more
  above/below". Point at a file or folder to see the threads that used it; threads not in the list
  (for example archived ones) are named below the rail.
- **Pin the lines.** The pin button on a thread or file row ("Keep lines shown for …") keeps its
  lines on screen after the pointer leaves. It shows when you point at or focus the row (always on
  touch screens); press it again to let go.
- **Lists.** **Files (N)…** in a thread's **⋯** menu lists the thread's files under the row, as
  links (written or read; deleted files say "(deleted)"); Escape or **Hide files (N)** closes the list.
  A file's **⋯** menu has **Used in (N threads)**. These lists work by keyboard and screen reader,
  and on narrow windows, where there are no lines.

In a thread a teammate shared with you, files in projects you can read are shown by name. Files in
the teammate's own My files are never named: they count towards Files (N)… and show as "N files
you can't see". The same holds the other way round for threads you share.

## Related

- [Sharing, forks and the conversation tree](sharing-and-branches.md)
- [Workspaces, My files and projects](../files/workspaces-and-projects.md)
