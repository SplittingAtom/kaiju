---
title: Editing files
summary: How to open, edit and save files in the editor, use the one-row file toolbar (icon buttons with tooltips, the More menu on a narrow column, arrow keys), Save As and the Rendered/Raw switch, preview an HTML page at phone and tablet widths and point the agent at its errors and elements, review the agent's proposed edits (including proposals that build on each other and applying a stale one to the current file), compare versions of files, artifacts and project commits, which places open read-only (including project notes for readers), and how pages the agent writes and shared copies work.
section: Files and editing
order: 2
audience: member
---

Files open in the editor in the canvas. You and the agent can both work on the same
file: you edit and save it yourself, and the agent either writes it directly or proposes a change
for you to review. This page covers the editor, saving, and reviewing proposals.

## Open a file

- Click a file in the Workspace Rail, or use **Open** in its **⋯** menu.
- Ask the agent to open it: it shows the file in a tab for you ("Opened _file_", with **Open
  again** on the card later).
- **Edit as file** on a text artifact (Markdown, code, CSV) copies it into My files as
  `artifacts/<name>`, where you can edit it like any file.

Text files up to 1 MB open in the editor; larger ones open read-only. Other types open in their
viewers.

## What opens how

| File                                                | Opens in                                                                         |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| Text, Markdown, CSV, JSON, code (up to 1 MB)        | The editor (larger files: the first 1 MB, read-only)                             |
| Notebooks (`.ipynb`)                                | The notebook view. See [Notebooks and Python](notebooks.md)                      |
| PDF (up to 25 MB)                                   | The PDF viewer (below)                                                           |
| Images (PNG, JPEG, GIF, WebP) and SVG (up to 10 MB) | The image viewer                                                                 |
| HTML (up to 1 MB)                                   | The editor: Rendered is a locked-down frame with no network access, Raw the code |
| Anything else, or a file over its limit             | A note saying why, with **Download**                                             |

This holds wherever the file lives: My files, a project, or a file you attached to a message
(`uploads/`).

## The PDF viewer

PDFs open in a viewer inside Kaiju; nothing is sent anywhere else and the file's own scripts never
run. The [file toolbar](#the-file-toolbar) above the pages has:

- **Previous page** and **Next page**, a **Page number** box (type a number and press Enter) and
  the page count.
- **Zoom out**, the zoom level and **Zoom in**.
- **Fit to width** (the default) and **Fit page**. Both follow the column when you resize it.
- **Find in document** opens a search row: type a word to see "_n_ of _m_" matches highlighted on
  the pages; **Next match** (Enter), **Previous match** (Shift+Enter) and **Close find**
  (Escape).

You can select and copy the text of a page. Web and email links in the PDF open in a new browser
tab, the same way links in the chat do; links to another place in the document jump to its page;
any other kind of link does nothing. Long documents load page by page as you scroll. The viewer
shows at most the first 2,000 pages of a document; a longer one says so, with **Download** for
the whole file. Very large pictures inside a PDF (over 16 megapixels) are left blank.

With the pages focused (click them, or Tab to them) the keys are: **Mod+F** find, **Mod+=** and
**Mod+-** zoom, **Mod+0** fit to width, and Page Up, Page Down, the arrow keys, Home and End to
scroll.

A PDF that is password-protected, damaged, or larger than 25 MB is not shown: the tab says why and
offers **Download**. Use **Download** in the tab's header any time for the file itself.

## The image viewer

PNG, JPEG, GIF, WebP and SVG files open in the image viewer, over a checkerboard so you can see
transparent areas. SVG files are shown as pictures: anything scripted inside them never runs. The
[file toolbar](#the-file-toolbar) has **Zoom out**, the zoom level, **Zoom in**, **Fit to width** (the default; a small image
stays at its actual size) and **Actual size**, followed by the image's size in pixels and the
file's size. When the image is larger than the column, drag it to pan, or click it and use the
arrow keys. The keys **Mod+=**, **Mod+-** and **Mod+0** (fit to width) work too.

## Files over the preview limits

Each kind of file has a limit: text 1 MB (a larger text file opens with its first 1 MB, read-only),
images and SVG 10 MB, HTML 1 MB, PDF 25 MB. Over its limit the tab names the file's size and the
limit, for example "This file is too large to preview (12 MB). Images over 10 MB are not
previewed.", with a **Download** button.

## The file toolbar

Every open file has one toolbar: a single row under the file's tab, holding the tools for that
kind of file. Its buttons are icons; point at one (or Tab to it) for a tooltip with its name and,
where it has one, its keyboard shortcut. A disabled button stays in place and its tooltip says why.
The toolbar is one stop for **Tab**: the **Left** and **Right** arrow keys move between its
buttons, **Home** and **End** go to the first and last. The kernel's state, a run's clock or an
image's size sit at the row's right end.

When the canvas is too narrow for every button, the least-used ones move into the **More
file actions** menu (**⋯**) one by one, instead of starting a second row: first an HTML page's
preview tools, then smaller extras (**Run selection**, **Show run pane**, **Add code cell**, a
viewer's **Fit page** or **Actual size**), then **History**, **Save As**, the kernel's **Start** or
**Restart**, and **Run** last. **Save**, the **Rendered**/**Raw** switch and **Stop** or
**Interrupt** while code runs always stay in the row. Widen the column and they come back.

Panels that are not tools, such as a proposal's review, the History list, Save As's path or the
kernel's notices, open below the toolbar.

## The editor toolbar

The editor fills the canvas, and its [file toolbar](#the-file-toolbar) holds:

- **Save** (Mod+S) saves your changes; a small dot on it means there are unsaved changes. Each save names the version it started from, so it never overwrites
  someone else's change by accident.
- **Save As** saves the editor's text, unsaved changes included, to a new path you type (by default
  `<name>-copy` beside the file). If a file is already there, Kaiju asks "already exists. Replace
  it?" first. The tab then moves to the copy; if the copy is in a project that is not in your files,
  the tab stays and says where it was saved. Read-only files (a shared file you cannot change, a
  thread upload) offer Save As but not Save; the copy goes into My files.
- The **Rendered**/**Raw** switch, an eye and a code icon side by side, shows Markdown and similar
  files rendered, or as raw text to edit.
  An HTML file (up to 1 MB) gets it too: Rendered shows the page in the locked-down frame, Raw
  shows its code (HTML highlighting and tag completion) to edit and **Save**. Rendered shows the
  saved file, so save to see your changes there; the same row then has the
  [preview tools](#preview-tools-for-html-pages). Most files open Rendered; a `.py` file opens Raw, in the code editor with the cursor ready, and
  Rendered is one click away. Your choice for a file stays while this page is open. A read-only
  Python file (a shared file you cannot change, one over 1 MB) also opens Raw, read-only, with the
  reason shown above it.
- For a `.py` file: **Run** (Mod+Enter), **Run selection** (Shift+Enter), **Stop** (while code runs), **Start** or
  **Restart**, the run's clock and the kernel's state. See [Notebooks and Python](notebooks.md).
- **History** shows the file's versions; see [History, Compare and Restore](#history-compare-and-restore).

Under the text, a small bar shows the cursor's line and column ("Ln 3, Col 5") and a **Wrap**
button for long lines. Wrap is on by default; turning it off makes long lines scroll sideways, and
Kaiju remembers your choice on every device. In the raw text, **Mod+S** saves, and **Find**
(Mod+F), **Find next**, **Replace** and **Go to line** work with the keyboard; see [Keyboard
shortcuts](../reference/keyboard-shortcuts.md).

## Preview tools for HTML pages

An HTML file's **Rendered** view adds its tools to the same toolbar row, after the
**Rendered**/**Raw** switch. They are the first to move into **⋯** when the column is narrow.

- **Width** (a device icon) is a menu of **Phone**, **Tablet** and **Desktop**: the page 390
  pixels wide, 820 pixels wide, or as wide as the tab, so you can check how it looks on a small
  screen.
- **Zoom** shows the current level ("100%"); choose it for a menu of 50% to 150% to scale the page.
- **Reload** loads the page again from the saved file, starting its scripts afresh.
- **Page errors**, a red count, appears when the page's scripts fail (up to 50 per load). Choose it to
  list the error messages, with their line in the file where the browser reports one. **Send to
  agent** puts the list in your message, marked as from the page: read it, then confirm or edit it
  before you send.
- **Pick an element** lets you click one thing in the page (it is outlined as you move over it;
  **Escape** cancels). Instead of the page reacting, a chip appears on your message naming it: its
  tag, the start of its text, a short selector and, when Kaiju can find it, its line in the file,
  for example `<h1> "Christmas Markets" (main > h1) in markets.html, line 12`. Write what you want
  ("make this bigger") and send; the chips go with the message, and **×** removes one first.

The page stays in its locked-down frame: these tools give it no network access and no access to
Kaiju. Error text and picked text come from the page, so Kaiju shows them as plain text only.
Picking and sending need a conversation open next to the file.

## Code completion

In the raw text of a code file you can edit, the editor suggests completions while you type a name
(or press **Ctrl+Space**; on a Mac also **Alt+I**). Use the arrow keys to choose, **Tab** or
**Enter** to accept, **Escape** to close. The suggestions come from the language itself: keywords,
common snippets and the names already used in the file. Python files get built-in names too;
JavaScript and TypeScript files get their keywords and snippets. Read-only views never suggest
anything.

For a `.py` file, the conversation's running Python kernel adds what it knows: variables set by
earlier runs (yours or the agent's), attributes stored on live objects and imported modules, keys
of plain dicts and keyword arguments inside a call. Those suggestions are marked "kernel" and come first. The kernel also
shows a function's signature above the call while you type its arguments, and a docstring when you
hover over a name or press **Ctrl+Shift+Space**. See [Notebooks and Python](notebooks.md#code-completion-from-the-kernel).

The file's header also has **Copy path**: it copies the path the agent sees in its sandbox
(for example `/workspace/notes/plan.md`), the same one an `@` mention uses, and says "Path copied".

On a narrow column the toolbar's less-used buttons move into the **More file actions** menu (**⋯**);
see [The file toolbar](#the-file-toolbar). A disabled button says why in its tooltip.

## Review the agent's proposed edit

When you have a file open, the composer shows "Viewing _file_" and the agent is told to propose
changes to it instead of writing it. A proposal writes nothing until you accept it. For a `.py`
file the agent can also run it (after asking you) and read its run pane: see
[The agent and the file you have open](notebooks.md#the-agent-and-the-file-you-have-open).

1. The conversation shows a "Proposed edit to _file_" card with **Review**. Turn on **Open edits
   automatically** on the card to open every new proposal for review as it arrives.
2. The editor shows a gold **Proposed edit** bubble with the agent's summary. The row under it
   steps through the changes (Previous, Next, "Change N of M") with **Accept** and **Reject** for
   the current change, then **Commit all** and **Discard all**.
3. In the text each change also has its own buttons: a green check (Accept change) and a red cross
   (Reject change).
4. You can keep typing while you review. **Commit all** saves exactly what you see to the file; it
   makes no project commit.

A proposal to an **HTML or Markdown** file opens in three tabs, on **Diffs**, so you can accept
or reject the changes straight away:

- **New version**: the proposed page, rendered (HTML in the same locked-down frame);
- **Diffs**: the change-by-change review above, with Accept and Reject;
- **Old version**: the page as it was when the agent proposed the edit, rendered.

**Commit all** and **Discard all** stay on the tab row, so you can save from any tab. Commit all
saves what the Diffs tab holds: every change, unless you rejected some there. Other files show the
Diffs view alone. The proposal card's own review (a project file, or a proposed new file) has the
same tabs, also opening on Diffs, with **Accept**, **Reject** and **Close** on the tab row; a new
file has no old version.

In a project conversation an editor's agent can propose edits to the project's files; there
**Accept** saves the change to the project for everyone, with the agent's summary as its message in
the History (you can edit it first). A reader's agent cannot propose project edits.

The agent can propose edits to files of a **shared folder** attached to the conversation in the same
way, when you can change the folder. The card names the folder, and **Accept** saves exactly the
proposed contents as one new version for everyone who uses it. Accept is refused, and nothing is
saved, when:

- the file changed after the agent proposed the edit: ask it to propose again;
- you can no longer change the folder, or it was archived;
- the folder is no longer attached to the conversation. Attach it again to accept the edit.

Characters you could not see otherwise, such as zero-width or text-reversing ones, are shown as
codes like `\u200b` in the card and its Diffs.

The card shows at most 2,000 rows of a long diff. It then says next to **Accept** how many lines are
left out, and **Show more in Diffs** shows them; Accept saves all of them either way. Accept is off
when the file changed since, can't be loaded or isn't text. The agent can't propose an edit to a file
that isn't text or is larger than 1 MB.

An agent in a scheduled run can propose edits too. Nothing changes until you open the run's
conversation and accept them.

### Proposals that build on each other

When the agent proposes another edit to a file while its earlier proposal from the same
conversation has not been saved, the new proposal builds on the earlier one. The new card says so,
and the earlier card says **Replaced by a newer proposal** and has no Review. The review always
compares with the file as it is now, so the earlier proposal's changes show as changes too, and
**Accept** or **Commit all** saves what you see. Only a proposal from the same conversation is built
on.

Kaiju does not tell the agent when you reject or discard a proposal, so a later one can bring its
changes back: look for them in the Diffs. In My files you can reject single changes there; for a
project or shared folder file, reject the proposal and ask the agent to propose again without them.

### When the file changed after the proposal

If the file changed after the agent proposed the edit (you or someone else saved it),
Kaiju compares the proposal, the file as it was when proposed, and the file now:

- if the changes do not overlap, the review offers **Apply to the current file**: the proposal is
  merged into the file as it is now, and the Diffs show the merged result for you to accept,
  reject and save as usual (New version still shows the proposal as the agent made it);
- if they overlap, the review offers only **Discard**; ask the agent to propose again.

For an HTML file you can still look at the New version and Old version tabs. Apply to the
current file works for files in My files; a stale proposal for a project file offers only
Discard. Proposals stay available for 7 days after their run. A proposal can be up to 512 KiB;
when a conversation holds many large proposals, a reloaded page shows the newest ones (about
16 MiB of them), and an older card says it is not shown.

## History, Compare and Restore

Kaiju keeps a version of a text file (up to 1 MB) in My files, or in a project you have checked
out, each time you review a change to it:

- each time you **Save** it;
- each time you commit an agent's proposal to it (**Commit all**, or **Accept** for a proposed new
  file);
- each time you restore a version;
- and, when one of those replaces content that is not already the newest version (the agent wrote
  the file directly since), that content first, as **Before review**. So the page the agent wrote
  before you started reviewing is kept, but not every write the agent made along the way.

The agent's own writes (its file tools, files changed by commands) do not add versions.

**History** on the editor toolbar, or **History** in the file's **⋯** menu in Files, lists the
versions newest first. Each says what made it ("You saved", "You committed the agent's proposal"
with the proposal's summary and **Open the conversation**, "You restored an earlier version",
"Before review"), when, and how much bigger or smaller it was than the version before it.

- **Compare**: tick two versions and choose **Compare**. HTML and Markdown files open in the same
  three tabs as a proposal, opening on the first: **New version** (the newer of the two, rendered; HTML in the same
  locked-down frame), **Diffs** (the changes from the older to the newer, read-only) and **Old
  version** (the older one, rendered). Other text files show the Diffs alone. **Back to History**
  returns to the list.
- **Restore**: tick one version and choose **Restore**. Its content becomes the file's newest
  version, recorded as "You restored an earlier version". Nothing is removed or rewritten: every
  earlier version stays in the list, so a restore can itself be undone by restoring again. Save or
  discard unsaved changes first; if the file changed since you opened it, nothing is restored and
  Kaiju asks you to reload it.

Only you see the versions of your files. Versions are kept per file for the newest 50 or for 30
days, whichever keeps more (your site admin can change both numbers); a legal hold keeps them all.
See [Retention and deletion](../reference/retention-and-deletion.md).

The same Compare tabs also compare two versions of an artifact (see
[The canvas](../getting-started/layout.md#the-canvas)) and two commits of a
project: on the project's **History** tab, tick two commits and choose **Compare** to list the
files that differ between them, then **Compare** on a file to open its two versions (an HTML file
renders each commit's version in the locked-down frame; other text files show the Diffs).

## When the file changes under you

- If the agent of this conversation writes the open file and you have no unsaved changes, the tab
  updates by itself.
- Any other change (another tab, another device, another conversation) shows a note at the top:
  "_who_ changed this file _when_" with **Reload**.
- If you have unsaved changes and save over a newer version, nothing is saved and the editor offers
  **Compare** (review the difference change by change), **Keep mine** and **Take theirs**.
- If the agent wrote the file before your save reached it, your version wins and the agent's
  version is kept beside it as `<name>.conflict-<time>`. The agent is told.

## Pages the agent writes for you

When you ask for a web page or a document (an itinerary, a report), the agent writes it as one file
in My files and opens it here. Ask for changes in the conversation: while the file is open, the
agent proposes each change for you to review and accept; otherwise it changes the file directly.
It does not also keep a copy of the page as an artifact, so there is only ever one version to look
at. Artifacts remain for one-off output such as a chart or a diagram.

## Shared copies

When you ask the agent to share a file, the conversation shows a download card with a copy of the
file as it was then. The card says "Shared copy of _path_ from _time_". If the file has changed
since, it says "The file has changed since this was shared" with **Share the current version**,
which asks the agent to share the file again; that share needs the same approval as any other. If
the file was moved or deleted, the card says so. Only the conversation's owner sees whether the
file has changed; people the conversation is shared with see the copy and its source.

## Good habits

- **Save before you ask for a change.** The agent sees only saved text, never your draft.
- **Keep the file open when you want to review every change.** The agent then proposes instead of
  writing; it is not allowed to write the viewed file directly with its file tools. This guard does
  not cover shell commands or Python.
- **Let the agent write directly** for new files, generated output and bulk changes.
- Unsaved drafts live in this browser tab: a full page reload loses them (Kaiju warns first).
- If a file leaves your files while you have unsaved changes in it (someone deleted or renamed it,
  or its project is no longer in your files), its tab stays open with your text and offers **Save it
  again** and **Save as a copy**. Without unsaved changes the tab closes and Kaiju says so.

## Save in a project that saves directly

In a project set to **Save directly** (new projects are; see
[Change project files](workspaces-and-projects.md#change-project-files)) and in a
[shared folder](workspaces-and-projects.md#shared-folders), **Save** makes your text the
file's new version for everyone, and its **History** has every version.

If someone changed the file since you opened it, nothing is saved yet and you choose:

- **Compare** shows the current version beside yours. Edits you make there become your text.
- **Save as a copy** saves your text beside it, for example as `plan-copy.md`, and opens that file.
- **Replace** saves your text over the current version, which stays in the History. If the file
  changed once more while you decided, Kaiju asks again.
- **Take theirs** shows the current version and drops your changes, after asking.

If the file was deleted you can **Save it again** or save a copy; if it was renamed, **Save to**
offers its new name. Your text stays in the tab until one of these worked. Notebooks save the same
way. When you run a cell there, its output shows but is not saved into the project's notebook.

## Read-only places

`uploads/` is read-only, and so is a project or shared folder you can only read or, where changes are reviewed, have
not checked out: Save is refused and the editor says so. See [Workspaces, My files and projects](workspaces-and-projects.md).

Memory notes opened from the **Agent Notes** section of the Workspace Rail use this editor too, but they
are saved to memory, not to your files. A project's notes are read-only for members who can only
read the project (the editor says so). See
[Memory: Edit a note beside the chat](../memory.md#edit-a-note-beside-the-chat).
