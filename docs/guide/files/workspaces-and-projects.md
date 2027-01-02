---
title: Workspaces, My files and projects
summary: What a workspace, My files (your scratchspace), a project and a shared folder are, how to archive or delete a shared folder, the Workspace Rail's Agent Notes section (your notes and the project's), who can do what in a project, and how to work on a project in a conversation.
section: Files and editing
order: 1
audience: member
---

Kaiju keeps files in a few places. The **workspace** is your team's place. **My files** is your
own private space inside it. **Projects** are shared, versioned folders the workspace works on
together, and [**shared folders**](#shared-folders) hold files the whole workspace uses. The
Workspace Rail shows them in its sections: **Projects** (the Workspace's projects), **Shared
Folders** and **My Files** (yours); below them come a section for each picker app a site
admin placed in the Workspace Rail and, last, **Agent Notes**. Open several at once and drag the line between them; see
[The Workspace Rail](../getting-started/layout.md#sections).

The **Agent Notes** section holds **My notes** and, in a project conversation,
**Project notes** of that project. These are the agent's memory notes, not files: they open
beside the chat in the file editor and save to memory (read-only for a project's readers). See
[See your notes](../memory.md#see-your-notes).

## The workspace

A workspace is one team: its members, conversations, projects, agents, connectors and settings.
Nothing crosses from one workspace to another. If you belong to several, switch with the
**Workspace** switcher at the top of the Workspace Rail; only one is active at a time. The team console calls
its people side **Team** and the settings side **Workspace settings**; it is the same thing.

## My files

**My files** (Kaiju calls the idea your _scratchspace_) is your own volume in the workspace. Only you
and your agent see it. Every conversation you have runs in your own sandbox with My files mounted at
`/workspace`, so the agent in one conversation can pick up a file the agent in another wrote.

- **New folder** (the folder-plus icon in the **My Files** header, named **New folder in** _the
  folder_) creates an empty folder in the folder you are in: type its name in **Folder name** and
  press Enter or **Create** (Escape or **Cancel** closes the field). If Kaiju refuses the name, a
  notification says the folder could not be created and the field stays open to correct it. Folder names follow the same rules as file
  names (no `/`, not `.` or `..`). Kaiju keeps an empty folder with an empty file named `.keep`
  inside it, which you and your agent see; the folder goes away when you delete it or its last
  file. Not offered in `uploads/` (it takes files only) or where a project is read-only for you.
- **Upload** (the upload icon in the **My Files** header, named **Upload a file to** _the folder_)
  adds files to the folder you are in. A file's **⋯** menu has **Open**, **Mention in message**,
  **Download**, **History** (text files, see
  [History, Compare and Restore](file-editor.md#history-compare-and-restore)), **Rename**,
  **Move to…**, **Copy path**, **Used in** (the threads that read or wrote it), **Promote to
  project…** and **Share with workspace…** (a folder, below), **Add to shared folder…** and
  **Delete**; a project's row adds the project actions below.
- Files you attach to a message land in `uploads/<thread>/` and are read-only to the agent.
- **Add to project** on a file (or on an artifact) copies it into a project you can edit.
- **Promote to project…** on a My files folder's **⋯** menu (team admins and contributors) turns the
  folder into a new project you own, as its first commit. Everyone in the workspace can read it then;
  like **Share with workspace…**, the dialog says how many files move and names hidden ones.
- **Share with workspace…** beside it turns the folder into a [shared folder](#share-a-folder).
- **Add to shared folder…** puts a file or folder into a shared folder that exists, as
  [dragging it there](#add-files-from-my-files) does.

Your files are kept while your sandbox sleeps and come back when it wakes.

## Projects

A project gathers instructions, a versioned file tree, project memory and shared conversations for
people working on something together. Find them under **Profile → Projects** (`/me/projects`) or
with the gear icon (**Manage projects**) in the **Projects** section's header in the Workspace
Rail. The
page lists your projects first, with their number in the heading ("Projects (3)"); **Show archived
projects** beside it adds archived ones. The **+** beside the heading (**New project**) opens the
form in a side panel from the right, as **New project** in the rail's section does; team admins and contributors can create projects, and the
creator becomes the owner.

On a project's page, **Members** and **Files** are lists in the same way. Owners (and team admins)
add someone with the **+** beside **Members** (**Add a member**: a person and a role), change a
role with the pencil icon (**Change the role of** the person, then **Save role**) and remove
someone with the red icon (**Remove** the person, after a confirmation); **Transfer ownership**
stays below the list. Editors and owners upload with the **+** beside **Files** (**Add a file**:
the file and an optional folder, then **Upload file**) and delete a file with the red bin icon
(**Delete** the file, after a confirmation). Where changes are saved directly, **Add a file** never
replaces a file that is there already. Every icon names what it does in a tooltip, on hover
and on keyboard focus; **Escape** closes a side panel and asks first if you typed something not yet
saved.

Every member of the workspace can read every project. Keep confidential work in My files or in a
separate workspace.

| Role       | Can                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reader** | Browse the files and history, read shared conversations and project memory, and start conversations on the project. The agent cannot change the project's files.                   |
| **Editor** | Everything a reader can, plus add, change, move and delete files, and accept the agent's proposed edits.                                                                           |
| **Owner**  | Everything an editor can, plus change the project's settings (instructions, default agent, how files are saved), add and remove people, hand over ownership, archive or delete it. |

Team admins can do everything in every project of their workspace. Everyone not named as an owner
or editor is a reader.

## Shared folders

A shared folder holds files the whole workspace uses, such as templates or reference material. It
has versions and history like a project, but no instructions, memory or conversations of its own,
and every change is saved as a new version at once.

Find them in the **Shared Folders** section of the Workspace Rail, between **Projects** and **My
Files**, or under **Profile → Shared folders** (`/me/folders`). In the rail, open a folder and click
a file to read it beside the chat. Team admins and contributors create one with **New shared
folder** (the **+** in the section's header or on the page). When there is none yet, the section
shows **Share a folder**, where you pick one of your folders or create an empty one.

If you can edit a shared folder, you change its files where you see them, as in a project that
[saves directly](#save-directly): **Save** in the [editor](file-editor.md#save-in-a-project-that-saves-directly)
saves for everyone; **Rename**, **Move to…** and **Delete** are in the **⋯** menu of its files and
the folders inside it; **Upload a file to** and **New folder in** are in the **My Files** header while
the folder is selected. Files dragged from your computer onto the folder, or a folder inside it, are
uploaded there. If you can only
read it, its files open read-only. If you lose the right to edit, or the folder is archived, while you
have unsaved changes, your text stays in the tab: **Save As** keeps a copy in My files.

### New and updated files

Files that someone added or changed since you last opened a shared folder are marked **New** or
**Updated**, in the rail and on the folder's page. In the rail, the folder's row, and each folder
inside it, says how many there are, such as **2 new**. Nobody is notified.

- **Opening** the folder is opening its page, its row in the rail, or one of its files from the rail.
  Inside a project it counts too, because it is the same folder; opening only the project doesn't.
- **The marks stay for 30 minutes** after you open the folder, on all your devices, so you have time
  to look. Then they go: what was marked counts as seen. The rail takes them away the next time its
  list is read, for example when you reload the page. Files changed while you were looking stay
  marked until your next visit.
- **The first time** you open a folder nothing is marked.
- **Your own changes** are not marked for you, files you add from My files or your computer included. What an agent saved for you is, so you can check it.
  After a month or more away, your own may be marked too: the version that says who saved them may no
  longer be kept.
- An **archived** folder shows marks on its page only, not in the rail.
- A file that was only renamed or moved is not marked, nor one that has its old contents again.

Only you see your marks. Nobody else, admins included, can see when you opened a folder.

### Share a folder

Team admins and contributors can turn a folder they already have into a shared folder. Both dialogs
ask for a name and say who will be able to read and edit the files before anything happens. You own
the new folder, and team admins and contributors can edit it; change that under **People**.

- **Share with workspace…** on a My files folder's **⋯** menu **moves** the folder: its files leave My
  files. Files you or your agent add or change while it is being shared go along or stay in My files;
  none is lost. Unsaved text in an open file of the folder stays in its tab and is not shared until
  you press **Save**. The dialog says how many files move and names the first hidden files and folders
  (such as `.env` or `.git`), which go along and can hold passwords or keys.
- **Copy to a new shared folder…** on a project's **⋯** menu, or on the project's page, **copies** the
  project's current files; where changes are reviewed, the files as last committed. The project, its
  conversations and its memory stay as they are. Repos can't be copied.

Once started, sharing or copying can't be stopped, and a large folder takes a moment. If you leave
the dialog meanwhile, for example by collapsing the Workspace Rail, a notification says how it ended.

The new folder's history starts with these files; earlier versions don't come along. Kaiju checks the
limits first (1,000 files, 50 MiB a file, the workspace's [storage](storage-limits.md)). If something
can't go along, it names the file and changes nothing. Sharing a folder is refused while the
workspace is under a legal hold, or while the folder has a conflict copy. Agents can't promote or
share a folder or copy a project this way: only you can.

### Add files from My files

Drag a file or folder from **My Files** in the Workspace Rail onto a shared folder you can edit, or
onto a folder inside it. With the keyboard or on a touch screen, choose **Add to shared folder…** in its **⋯**
menu and pick the folder. A project that [saves directly](#save-directly) takes the same drop, and
**Move to…** into either one asks the same questions.

If the folder can't take it, for example because you can only read that folder, nothing is added and a
message says why.

Nothing happens until you answer the dialog. It says that everyone in the workspace will be able to
read the files, how many there are, and which hidden ones go along. If files are added or removed while
the dialog is open, nothing is shared and it shows the new list first. **Share with workspace…** and
**Promote to project…** do the same.

- **Copy** leaves the originals in My files. **Move** takes them out of My files once the shared
  version is saved. Move isn't offered while a legal hold keeps your files. Open tabs follow a moved
  file, with any unsaved text. If the file it replaces is open with unsaved text of its own, both tabs
  stay, and the moved file's says that it is no longer in your files.
- If a name is **already taken**, choose **Save under a new name** (an unused one is filled in) or
  **Overwrite**, for each file or for all of them. Names that differ only in capitals or in how an
  accent is stored count as the same. An overwritten version stays in **History**, where you can
  restore it. If someone changes one of those files before you finish, you are asked again about
  that file.
- **Cancel** changes nothing.

Everything you drop becomes one version, or nothing is saved: up to 1,000 files at once, within the
limits below. A folder you can only read refuses the files and says why. Only files and folders of
My files can be added this way, so not another shared folder's files. Agents can't do this; they
save to a shared folder with their own tool.

### Who can read and edit

Everyone in the workspace can read every shared folder. **Who can edit** (add, change and delete
files) is one of:

- **Workspace admins and contributors** (the default), and any member an owner adds as an editor.
- **Only people I choose**: the owners and editors listed under **People**, and team admins.

A folder's page has five tabs:

- **Files**: every file, with **Download** on each and **Download as zip** for all of them. Editors
  add files with the **+** (**Add files**: one or more files and an optional folder inside; they are
  saved together as one version) and delete a file with the red bin icon. If a name is already taken,
  nothing is saved until you choose **Keep both**, **Replace** or **Cancel**.
- **History**: the versions, newest first, with the same compare and download as a project's
  commits. **Author** names the member who saved each one, or the agent and the member it worked for,
  and says when that was on a schedule. Versions from before this was kept, and those of a member's
  personal agent, say only **Agent for** and the member. Editors can **Restore** one file from an older version; only owners and team admins can
  **Revert** the whole folder. Both add a new version, so nothing is lost. Every version is kept for
  30 days, then one a day for a year.
- **People**: **Who can edit**, and the owners and editors. Owners and team admins change them. When
  a folder's last owner leaves, the folder keeps working and team admins see **No owner: assign
  one** in the list.
- **Used in**: the projects the folder is attached to. Conversations are never listed, because they
  are private.
- **Settings**: the name, the description (both one line; characters that hide text or turn its
  direction around are refused, and shown as codes like `\u202e` where an older name has one),
  [**Attach to new conversations**](#give-a-folder-to-every-new-conversation), the storage the
  folder uses, and [**Archive** and **Delete**](#archive-or-delete-a-shared-folder).

Members who cannot edit see the same page without the actions that change something.

### Attach a shared folder

The agent reads a shared folder once it is attached to the conversation or to its project. Attaching
copies nothing: everyone keeps working with the same files.

- **To a conversation**: press **Shared folders** (the folders icon) beside the message box and tick
  the folders, before the first message or later. Or open the **⋯** menu of a folder in the rail and
  choose **Attach to this conversation** or **Detach from this conversation**. Only the
  conversation's owner can do this; anyone else who reads it sees the names of its folders. A
  conversation can have 10 folders of its own, and your conversations together can use 20.
- **To a project**: on the project's page, under **Shared folders**, press **Attach a folder**. Every
  conversation in the project can read it. Owners, editors and team admins can attach and detach; a
  project can have 10 folders. A project's folders can't be taken off one conversation.

In the rail, a project's folders are inside it, after its own files, with the mark **attached**. They
are links: opening one shows the same files as the **Shared Folders** section. Files can be
dragged onto them there too. A green dot marks the
folders the conversation on screen can use. With two conversations side by side, the rail shows and
changes the one you last clicked in.

If a folder is ticked but the agent can't read it, the list says why. You may have too many shared
folders open: take some off other conversations. Or the folders every new conversation gets are too
large together: untick the folder, then tick it again to use it in this conversation.

An [archived folder](#archive-or-delete-a-shared-folder) stays where it is attached, and can't be
attached anywhere new.

### Give a folder to every new conversation

A folder's owners and team admins can press **Attach to new conversations…** in the folder's
**Settings**. From then on, every new conversation of everyone in the workspace starts with the
folder. Conversations that exist already and scheduled runs don't change.

Everyone's agents then read what is in the folder, and a text can carry instructions for them. Only
attach a folder whose editors you trust: under **People** you can choose who can edit it.

Before your first message, these folders show above the message box: press **×** on one to leave it
out of this conversation. You can also untick it later.

At most 5 folders can be attached to new conversations, and they can only hold a limited amount
together, because every member's sandbox gets a copy. When there are 5 already, you choose which one
to replace: owners can replace their own folders, team admins any. The five places are for the whole
workspace, not per person: one contributor can take all of them with folders of their own, and a team
admin can then replace any. The **Settings** show how much
these folders hold together, beside the limit. **Stop attaching to new conversations** ends it;
conversations that have the folder keep it.

### Archive or delete a shared folder

A folder's owners and team admins do this in the folder's **Settings**. An agent can't.

- **Archive…** keeps the folder for reading only. Nobody can edit it or attach it anywhere new, and
  new conversations no longer get it. Where it is attached, people and agents can still read it, and
  see that it is **Archived**. The rail lists it only while the conversation on screen has it;
  **Show archived folders** on the **Shared folders** page lists them all.
  Its owners and team admins can still change its **People**, so that somebody can become its owner
  and bring it back.
- **Unarchive…** brings it back. If every new conversation got the folder before, turn that on again
  yourself: it doesn't come back with the folder. Permission for agents to save to the folder without
  asking, remembered by a member or given by a rule of the workspace, does work again.
- **Delete…** is there only when the folder is empty. Its history is deleted too, and it disappears
  wherever it is attached. Nothing can be deleted while the workspace is under a legal hold.

Before you confirm, Kaiju lists the projects the folder is attached to, and says if new conversations
get it. Conversations are private, so it doesn't list or count them. If somebody attaches the folder
while the question is open, nothing happens yet: Kaiju asks again with the new list.

## Work on a project in a conversation

Start a conversation in a project with **New conversation in this project** or **Open in a
conversation** on the project page, or pick the project with the control next to the composer
("Add to a project") before you send the first message. The title then reads **Project / name**;
its project part has **Open project**, **Move to project…** and **Move out of the project**.

While you have a conversation in a project (or a checkout of it), the project is mounted in your
sandbox at `/workspace/projects/<slug>/`. The Workspace Rail lists every project: the conversation's
project is marked "Active in this conversation", the others "Not in this conversation" and open
read-only. A conversation has one project at a time.

### Narrow rail

Each row in the Workspace Rail shows its name first. A project's row also shows your role (**owner**,
**editor** or **reader**) and the **editing** mark, a Repo's row its branch and ahead or behind, a
file's row its size, and `uploads/` a **Read-only** badge. When you make the Workspace Rail narrower (drag
its right edge), these extras disappear before the name gives up any room: badges and chips first
on narrow rows, sizes a little earlier, and deeper rows sooner because of their indent. Only then is
the name shortened with an ellipsis. Hover a row to read what is hidden (for example `report.csv ·
2 KB` or `budget · editor · editing`); screen readers always read the size and the role with the
row.

## Change project files

A project saves changes in one of two ways. Its page shows which under **How files are saved**, and
its owners (and team admins) can change it there:

- **Save directly**: every save is a version that everyone in the project sees at once. New projects
  start this way.
- **Review changes**: editors check the project out, change files on their own and commit when they
  are done. Projects made before this choice existed work this way, and Repos always do.

Open pages follow a change of this setting by themselves. Changing to **Save directly** is refused while someone has changes they have not committed; Kaiju
names them, so you can ask them to commit or discard first.

### Save directly

Editors and owners change files where they see them, with nothing to do first:

- **Save** in the [editor](file-editor.md#save-in-a-project-that-saves-directly) saves the file for
  everyone. The bar above it links to the project's **History**.
- In the Workspace Rail, drop files on the project or one of its folders, or use **Upload a file
  to** and **New folder in** in the **My Files** header with a folder of the project selected. The
  **⋯** menu of a file or folder has **Rename**, **Move to…** and **Delete**.

Each of these is one version, however many files it touches. If part of it can't be done, nothing
of it is saved. One action takes at most 1,000 files.

Kaiju never overwrites or deletes something you have not seen. If a file you upload has the name of
one that is there, nothing is uploaded until you choose: **Keep both** (yours becomes
`plan-copy.md`), **Replace** or **Cancel**. If someone changed a file just before you deleted or
renamed it, Kaiju says so and leaves it. What was replaced or deleted stays in the History.

Files and folders of My files go into such a project the way they go
[into a shared folder](#add-files-from-my-files). The other way, **Move to…** takes a single file back to
My files; if it was copied but could not be removed from the project, Kaiju says it is in both places.
Folders of a project move only inside it.
An empty folder holds a file named `.keep`, as in My files.

The agent sees these files read-only. It proposes a change for you to review, or asks you before it
saves files; see [The agent's changes](#the-agents-changes-to-a-project).

### Review changes

The mounted folder is read-only until you check it out:

1. **Check out to edit** (on a project file or in the project's menu; editors and owners). The
   folder becomes writable for you only, and the bar counts your changes.
2. Edit files yourself in the editor, or let the agent edit them.
3. **Commit…** names the change (up to 500 characters) and saves it as a new commit. If someone
   committed in the meantime, press **Update** to bring their changes into your copy, then commit
   again. **Discard** ends the checkout and throws your changes away.

### Committing to a Repo

A Repo is a project converted to a repository on a connected git host (GitHub, Gitea or
Forgejo); its record is the repository's default branch, and Kaiju keeps a copy of it. On a Repo,
**Commit…** says where your commit goes before you commit:

- usually to a new branch on the host (`kaiju/<you>/...`) with a **pull request** into the
  default branch. The result names the branch and links the pull request (**Open pull request
  #N**). Commit again from the same working copy and your commit is added to that pull request
  while it is open, also when Kaiju opened it before the rename on a `kobe/<you>/...` branch;
- straight to the default branch, if a Workspace admin allowed that for the connection and the
  host does not protect the branch (otherwise you get a pull request and are told why).

Commits carry your name as author, as the Workspace's [git settings](../admin/git-organizations.md#commit-author-email)
say. If a file you changed was also changed on the host since your copy, Kaiju refuses the
commit and changes nothing on the host: press **Update**, then commit again. Changes to other
files on the host are kept. When the agent commits a Repo with `commit_project`, you approve each
commit (the card says which host, repository and branch it goes to); no rule allows it without
asking.
Committing needs the Contributor role in the Workspace and editor or owner of the project.

In a conversation on a Repo, the agent also gets a real git working copy of it at
`/workspace/.kaiju/repos/<slug>/` (next to the read-only copy at `/workspace/projects/<slug>/`):
it can work on a branch, commit, push and open a pull request there. The working copy stays in the
sandbox: it is not synced to your files (so it never counts against your storage, and the Repo's
read rule, retention and legal hold are those of the project and the host). Work the agent has not
pushed lives only on the sandbox's disk and is lost if that disk is replaced; Kaiju then clones the
Repo again. Kaiju keeps the branch and how many commits it is ahead of or behind the host. It
lives in the sandbox's own `.kaiju/` area, so it never mixes with your files: a folder of yours
named `repos/` stays an ordinary synced folder. (Before the rename that area was `.kobe/`; each
sandbox moved it, with any unpushed work, the first time it started on the new version.)

### The agent's changes to a project

In a project conversation an editor's agent can propose an edit to a project file; **Accept**
saves it to the project at once, with no checkout. Where changes are reviewed, the agent can commit a checkout itself with its
`commit_project` tool, after your approval or a team rule allows it. See
[Editing files](file-editor.md).

In a project that saves changes directly, and in a shared folder attached to the conversation, there
is no checkout: the agent prepares its files in My files and asks you before each save, unless you
allowed saves to that folder before. See
[Changes to shared files](../internet-and-approvals/approvals.md#changes-to-shared-files). For a
single text file it can also propose an edit for you to review: see
[Review the agent's proposed edit](file-editor.md#review-the-agents-proposed-edit).

### Deleting and archiving a project

Deleting a project is possible only once it has no files, conversations or project memory left.
Members may still have working copies of it: the confirmation names how many hold uncommitted
changes, and deleting the project discards them. If someone starts more uncommitted work before
the delete goes through, Kaiju asks again with the new count.

An archived project's files are frozen: uploads, deletes, saves, commits, reverts and accepted proposals
are all refused until an owner unarchives it.

### History

**History** on the project page lists every version (a **commit**, where changes are reviewed), newest
first. Open one to see its changes, download a file as it was then or the whole project with
**Download as zip**, and **Revert** to make the files equal to an earlier version. That adds a new
version; nothing in the History is rewritten. Where changes are saved directly,
the revert is refused if someone saved after you opened the History, so you never undo a change you
have not seen.

How long versions are kept depends on how the project saves:

- **Save directly**: every version for 30 days after it was replaced, then the last one of each day
  for a year.
- **Review changes**: the newest 1,000 commits.

When an owner changes how files are saved, nothing is dropped at once: for 30 days a version stays
if either rule keeps it. After that the new rule covers the whole History, older versions too. So a
long History on **Review changes** is thinned to one version a day, for a year, 30 days after
changing to **Save directly**. A team admin can keep less for the whole Workspace; see
[Storage limits](storage-limits.md#projects).

**Memory** on the project page lists readers' suggestions for the project's notes: editors, owners
and Team admins approve (adds the line under `## Learned` in the project's `MEMORY.md`) or dismiss
them, and readers see their own suggestions and what happened to them. See
[Suggest to editors](../memory.md#suggest-to-editors).

## Repos

A project converted to a Repo lives on a git host (GitHub, Gitea or Forgejo): the repository's
default branch is its record, and Kaiju shows a mirror of it. A Repo is still a project in every
other way: same roles, same place in the Workspace Rail, same conversations.

### Repos in the Workspace Rail

Repos sit among the projects, in the same order. A Repo has a git icon instead of the folder, and
its row shows:

- the host and `organization/repository` (hover the row, read it with a screen reader, or open
  **Repo details…** from the row's **⋯** menu, which keyboard and touch reach too);
- the branch: your working copy's branch if a conversation of yours has one, else the default
  branch;
- how many commits your working copy is **ahead** (↑) of or **behind** (↓) the host, or ✓ when it
  is even;
- **read-only**, **too large to mirror** or **refresh failed** when one of those applies.

A project that is being converted shows **converting to a Repo…**, and **conversion failed** after
a failure; it takes no Kaiju commits until the conversion ends or is abandoned.

The Repo's **⋯** menu has **Open on &lt;host&gt;** (the repository on the host, in a new tab) and
**Repo details…**, which shows:

- the host and repository, the default branch and where commits go (a pull request, or straight
  to the default branch where a Workspace admin allowed it), your working copy and your open pull
  request;
- when the mirror was last refreshed, that it is refreshing, or why the last refresh failed and
  when Kaiju tries again;
- the newest commits on the host;
- **Refresh**: the mirror refreshes when Kaiju pushes, when you open the Repo (if older than 5
  minutes), every 5 minutes, and when you press **Refresh** (30 per 10 minutes each, within the
  connection's hourly limit; if a limit is reached Kaiju says so). A commit made on the host
  appears after the next refresh.

If the repository is archived or deleted on the host, or the Workspace's connection to it is
removed, the Repo stays readable from its last mirror and **Repo details…** says why. Workspace
admins also see **Relink…** (link it to another repository of a connected organization) and
**Detach…** (turn it back into an ordinary project, starting from the mirrored files as one
commit) in **Repo details…**, for any Repo. See
[Git organizations](../admin/git-organizations.md#repos-the-mirror-read-only-repos-relink-and-detach).

### Convert a project to a Repo

**Convert to repo…** is on a project's **⋯** menu in the Workspace Rail for the project's owner and
Workspace admins, when the Workspace has a git connection at **Read and write**. The dialog asks:

- **Git connection**, when there are several at Read and write;
- **Repository name**: the project's slug with the connection's name prefix, which you can change
  (letters, digits, `.`, `-` and `_`, at most 100 characters, not ending in `.git`);
- **History**: carry the history (each commit becomes a git commit with its author, time and
  message, oldest first) or one commit of the current files;
- for Workspace admins only, **Use an existing empty repository with this name** instead of
  creating one (it must be private, empty and in the connection's organization).

Converting is one-way. The repository gets the connection's default visibility, which the
dialog names: private, or, on GitHub only, internal where a Workspace admin chose that for the
connection (everyone in the GitHub enterprise can then read it). The conversion stops if it becomes public. Commits carry each author's Kaiju email, or a
no-reply address if the Workspace's [git settings](../admin/git-organizations.md#commit-author-email)
say so; members who have left always get the no-reply address, and the committer reads
"&lt;name&gt; via Kaiju". Files under `.github/workflows/` run on the host if it runs Actions.

Kaiju refuses to start, and says which, when:

- the project is archived, is already a Repo, or already has a conversion running or failed;
- a legal hold covers the Workspace;
- working copies hold changes that are not committed (commit or discard them first);
- the connection is not at Read and write, may not create repositories, or its host is not
  allowed by the Site;
- the name is not valid, or a repository with it exists;
- a file is one git hosts refuse (`.git` in any spelling, `.gitmodules`, very long
  `.gitattributes` lines); the dialog lists the files and the commit each first appears in;
- a file is over 100 MiB (hosts refuse it);
- the current files are more than a Repo's mirror can show: 500 files, 50 MiB per file, 256 MiB in
  all ("too large to mirror");
- the files across the history carried are more than one conversion may push: the connection's
  push limit, at most 2 GiB (convert without history if the current files are smaller).

The conversion runs in the background. The dialog shows its progress (creating the repository,
pushing commits, finishing) and you can close it; when it ends you get a notification in the bell
(see [Notices](#notices)), an email, and a notice in the Workspace Rail if it is open. After a failure
the dialog says why, with **Retry** (it resumes
where it stopped) and **Abandon…** (the project is an ordinary project again; a repository the host
already created stays there for a Workspace admin to delete or reuse).

Afterwards the repository on the host is the record: Kaiju shows the files read-only from the
mirror and commits go to the host (see [Committing to a Repo](#committing-to-a-repo)). The
repository is outside Kaiju's retention, erasure and legal hold.

### Notices

When a conversion you started ends, the notifications bell tells you, once for each end:
"_project_ is now a Repo", or "Converting _project_ to a Repo failed" with the same reason the
Convert to repo dialog shows. Each names the repository; **Show in Files** opens the Workspace Rail,
where the project's **Convert to repo…** retries or abandons a failed conversion. Retrying and
failing again tells you again. Only the member who started the conversion is told, and only while
they are an active member of the Workspace.

The Workspace Rail also tells you when a conversion you are watching finished or failed. Workspace
admins also see a notice when a git connection's credential expires within 14 days, with a link
to the Git section to replace it (they get a notification in the bell and an email too, see
[Token expiry](../admin/git-organizations.md#token-expiry)). Dismiss hides a Workspace Rail notice until you
reload; notifications in the bell stay until they are read and removed like any other.

## Related

- [Storage limits](storage-limits.md): file sizes, file counts and the workspace quota
- [Editing files](file-editor.md)
- [Memory](../memory.md): personal and project memory
- [Glossary](../glossary.md)
