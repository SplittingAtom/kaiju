---
title: Approvals
summary: When Kaiju asks before a tool call runs, the approval card and its receipt, Allow all and Deny all, View note on a project note's approval, how remembered approvals work and where to revoke them.
section: Internet access and approvals
order: 2
audience: member
---

Kaiju's server decides every tool call the agent makes. Some calls run at once, some are refused,
and some wait for you to say yes. This page explains the approval card, remembering an approval,
and how to take one back.

## When Kaiju asks

Whether a call asks depends on the agent's approval mode and your team's rules:

- **Ask on write** (the usual mode): Kaiju asks before the agent changes something outside its
  sandbox, such as a connector tool that writes, project memory, a save to a shared folder or a project,
  or a commit to a project. Work
  inside the sandbox (files in My files, shell commands, Python) runs without asking unless your
  team added a rule that asks.
- **Ask for every tool**: every call asks.
- **Auto (allow-listed tools only)**: nothing asks; a call that would ask is refused instead.
- Team and site **ask rules** make particular tools always ask, and **deny rules** refuse them.

Scheduled runs never ask either: a call that would need approval is skipped and listed under
**Skipped actions** at the end of the scheduled run's conversation (the "Scheduled run finished"
notification gives the count).

Connector tools, and the tools Kaiju runs for the agent itself (memory, artifacts, sharing and
opening files, file edit proposals, notebooks, skill drafts, saves to shared files and project commits), look at all your
conversations running at the same time: your conversations share one sandbox, and Kaiju can't tell
which of them made a call. Such a call asks whenever any of them would ask for it or refuse it (a
stricter agent or mode in another conversation, or a scheduled run going meanwhile, for example),
even if this conversation alone would run it. The card then says another conversation of yours is
running. A call this conversation's own agent refuses stays refused.

### When a scheduled or automatic run overlaps a chat

The most restrictive of your overlapping runs decides. So while you chat, a scheduled run of yours
(or one in **Auto**) loses every action Kaiju runs for the agent that your chat would ask about:
sharing files, saving project memory and project commits, and running Python where your site asks
before sandbox writes. In a chat set to **Ask for every tool** that is every such action, reads
included (recalling memory, opening a file, proposing an edit, skill drafts). Connector tools behave
the same way. A scheduled run skips them and lists them
under **Skipped actions** in its conversation; an automatic run refuses them on the tool card.
They run as usual when the schedule doesn't overlap a turn of yours.

The other way round, while a scheduled or automatic run goes, your chat asks before actions that
usually run at once (artifacts, personal memory, skill drafts), because that run only does what
your team allow-listed. Remembering such an approval doesn't stop the asking: unattended runs never
use remembered approvals, and the card says so. A team allow rule does (team admins add it), except
for saving shared files while a scheduled run goes: no rule lets a schedule do that.

## The approval card

The card reads "Approval needed to run _tool_" with a badge: **Reads data**, **Changes data** or
**Can delete or overwrite**, and why it asks. Below that, a short list sums up the call's main
arguments (long values are cut; a line break in a value shows as a line break, up to three
lines), and under it "Runs exactly as shown if you allow it:" shows the
complete input in a small scrolling box. That box is always there and never folds away: it is
exactly what runs. Press **Allow** or **Deny**; the card says when it expires. Only you, the
conversation's owner, can decide; people you shared the thread with see "Waiting for the person
who started the run to answer."

- Kaiju signs the exact input you allowed, so only that call runs, once.
- An approval waits up to one hour, then expires and the run stops.
- Stopping the run expires its waiting approvals.
- Cards for risky actions have a red outline, a warning icon and a red **Allow**: connector tools
  that can delete or overwrite, and admin changes that remove, revoke or turn something off,
  and deleting or moving shared files.
  Everything else uses the usual style.

### After you decide

The card shrinks to one line: **Allowed**, **Denied** or **Expired**, the tool, and a
**remembered** tag when you remembered it. **Show details** opens the input and the reason: how to
revoke a remembered approval (in **My approvals**), or why a request expired (after one hour, because the run stopped,
or because the budget ran out). People you shared the thread with see the same line.

- While an approval waits, "Waiting for your approval" shows above the composer and the edge of
  the conversation glows gold until you decide. See
  [Writing messages](../chat/composer.md#when-the-conversation-waits-for-you).

When the agent wants to save a project note, the card also shows **Current note: _path_** with
**View note**, which opens that note as it is now in a tab beside the chat, so you
can compare it with the proposed text on the card. A new note has nothing to show yet ("A new
note: nothing saved yet."). Once you allow it, the card shows **Saved note: _path_** and **View
note** opens the saved version. View note only reads: what you allow is still exactly the input on
the card. See [Open a note from the conversation](../memory.md#open-a-note-from-the-conversation).

### Several approvals at once

When two or more calls of one run wait, a bar above the first card says "_N_ approvals waiting"
with **Allow all** and **Deny all**. Each card keeps its own buttons. Either button first lists the
waiting tools and asks you to confirm (**Allow all _N_** or **Deny all _N_**).

- **Allow all** allows them together, each signed on its own. It is off, with the reason, when any
  of them could delete or overwrite, reaches outside Kaiju in ways that need their own decision,
  writes project memory, commits to a project, changes shared files or is an admin change, or when your team turned it
  off.
- **Deny all** denies each one exactly as its own **Deny** would, one after another; each denial is
  recorded on its own. If one can't be denied (it was answered meanwhile), the bar says how many
  were denied.

A connector can also ask you a question during a tool call it is already running (a
confirmation, a short form or a page to open). That card works like an approval card: the run
waits for you and only you can answer. See
[When a connector asks you for input](../connectors-and-apps.md#when-a-connector-asks-you-for-input).

### Approvals inside a script

An agent with [Codemode](../agents/agents.md#codemode) can write a script that calls several tools.
A call in it that needs approval shows its card under the script's tool card, and the script waits
for you. Your decision is for that call only: the script's other calls are decided on their own,
and each may show its own card. If you deny it, the script is told so and may go on without it.
When the script ends before you answer (it had a time limit, or stopped at another call's error), the
card turns to **Expired**, the tool does not run, and the conversation goes on.

Two actions can answer the script before you do, as they answer the agent outside a script:

- a **project commit** (`commit_project`) that needs your approval;
- **saving project memory** (`remember`) when a rule already lets the agent use the tool: a project
  note still needs your approval.

The script is told that the approval is pending and goes on without waiting, so the card can stay
open after the script has ended. If you allow it, the commit is made or the note is saved then. If you
deny it, stop the run, or the agent finishes its turn first, nothing is written. Unanswered for an
hour, it expires and the run stops, like any approval.

## Admin changes

When the agent changes a Kaiju setting for you through the built-in Kaiju connector (for example a
member's role, a budget or a team connector), the card starts with **Admin change:**. It shows the
**Scope** ("Team _name_" or "Whole site"), a summary Kaiju built from the input (with names, not the
model's words), a **Before and after** table, and the exact input.

- It asks every time, in every approval mode, Dangerous included.
- **Allow** has no menu (it can't be remembered), and it is never part of **Allow all**.
- If the setting changed before you allowed it, nothing is changed and the agent has to ask again.

See [Admin from a conversation](../admin/admin-from-a-conversation.md).

## Git changes

When the agent creates a repository, opens a pull request, comments or creates an issue on a
connected git organization, the card says what will happen on which host, organization and
repository, and shows the title and the full text that will be posted (shown as plain text; long
text has **Show all**), including the last line Kaiju adds with your name and a link to the
conversation. For a new repository it shows the visibility (private, or internal; never public).
The exact input is below.

- Once posted, the text is on the git host, outside Kaiju: Kaiju cannot take it back.
- Creating a branch and reading do not ask, unless your team's policy says so (in scheduled runs
  and auto mode creating a branch is refused unless your team allow-lists it).
- These cards are never part of **Allow all**. You can remember them like other tools;
  prefer remembering exactly this input, since a broader one also allows other repositories and
  texts.

When the agent commits to a **Repo** with `commit_project`, the approval is a separate kind,
`commit_repo`: the card names the host, repository and the pull request or branch the commit goes
to. It always asks: rules that allow `commit_project` do not cover it, and it cannot be
remembered.

See [Git organizations](../admin/git-organizations.md).

## Changes to shared files

When the agent wants to save to a shared folder, or to a project that saves changes directly, the
card says where, shows the agent's message and lists the files: new, replaced, deleted or moved. For a
saved file it also says which of your files it comes from, and whether it is executable (a script or
program).
**Compare** shows a file as it is there now beside the agent's version (text files up to 1 MiB; a
single file is compared at once). The exact input, with a fingerprint of every file, is below.

- One card is one version: **Allow** saves all its files together, **Deny** none.
- Only the contents you allowed are saved. If the agent's file changed while the card was open, or
  someone changed the file in the folder, nothing is saved and the agent has to ask again.
- It asks every time unless you remember it for that one folder, see below. These cards are never part
  of **Allow all**.
- Deleting, renaming and moving have a card of their own, with a red outline. They ask every time and
  can't be remembered or allowed in advance. Earlier versions stay in the history.
- If a rule that blocks the call is added while the card is open, allowing it saves nothing.

The agent can change only the folders attached to the conversation, and only where you can change
them yourself.

### Saving to a folder without asking

**More ways to allow** on a save's card offers the usual choices, such as **Allow in this
conversation**, **Allow until end of today**, **Allow for 30 days** and **Always allow**. What you
pick covers only the folder or project on the card, and only you. Renaming the folder changes nothing,
and another folder that later gets its old name is not covered.

You give up part of a protection with it: you no longer see each change first, and text in a file the
agent reads could make it copy something into that folder, where others read it. The menu says so.
Every save is still a version you can go back from, and the audit log says what allowed it.

- It counts only in runs that a message of yours starts. When the agent goes on by itself because a
  connector's long-running task finished, or in a test chat, a save asks and can't be remembered.
- It still asks in a conversation set to **Ask for every tool**, where your Workspace or site has an
  ask rule for saving, and while a scheduled run of yours is going.
- Where the Workspace allows only exact actions to be remembered, a save can't be.
- It pauses while nothing can be saved there, and **counts again by itself** afterwards: when an archived
  folder is unarchived, when a project that went to **Review changes** saves directly again, and when
  you get back a right to edit that you had lost. Revoke it in **My approvals** if you no longer want
  it. Once the folder is deleted, the approval is listed as no longer applying.

An agent in **Auto** mode can't ask, so it saves only where a team admin added an
[allow rule](../admin/team-admin.md#let-agents-save-to-shared-folders). Without one the save is
refused.

Scheduled runs never change shared files, whatever is remembered or allowed. They list the call under
**Skipped actions**. They can still
[propose an edit](../files/file-editor.md#review-the-agents-proposed-edit): nothing changes until you
accept it. The same goes for a save in a run that continues a scheduled one, when a
connector's task it started finishes later.

## Remember an approval

Open the arrow next to **Allow** (**More ways to allow**) and pick how long: **Allow in this
conversation**, **Allow until end of today**, **Allow this run only**, **Allow for 1 day**, **Allow
for 30 days** or **Always allow** (until you revoke it). Each choice says when it ends. Your team
may offer fewer choices, and the arrow is missing when the call can't be remembered (the card then
says why). For file tools, **Only this path** in the same menu limits it to that one file; for
other tools **Only this exact action** limits it to exactly this input, and the card lists what
will be matched before you pick.

A deny or ask rule on a file path (the site's, the team's, or an agent's tool list) matches the
file under either spelling of its name: a curly or straight apostrophe, accents written as one
character or two, and a narrow or plain space before AM/PM (as in macOS screenshot names). Agents'
file tools can open a file under those spellings, so a rule naming `Capture d’écran.png` also
covers a call that types `Capture d'écran.png`, and the reverse. An allow rule or remembered
approval does the same only for reading, editing, listing and searching files; for writing a file
(and Kaiju's own file tools) it covers exactly the name approved, because another spelling there
is another file.

Exactly this input means the same values of the same kind: the number `5` and the text `"5"` are
different inputs, as are a list and the same list written out as text (the order of the fields
doesn't matter). An approval limited this way before November 2026 asks once more when its input
holds numbers, true/false or nested values; remember it again to keep it.

A remembered approval:

- for saving shared files, covers the one folder or project on its card (see
  [Saving to a folder without asking](#saving-to-a-folder-without-asking));
- applies only to you, in this workspace, and only in conversations where you are present (never in
  scheduled or auto runs);
- never overrides a team or site deny or ask rule;
- cannot be made for tools that can delete or overwrite, or for admin changes;
- for "this conversation" ends for good when the thread is archived, deleted or moved to another
  project.

A tool card allowed by one says "Allowed by your rule (_scope_)". For a connector tool or a tool
Kaiju runs itself, one remembered for **this conversation** or **this run only** applies only while
no other conversation of yours is running: meanwhile Kaiju asks again (it can't tell which
conversation the call came from). A longer one, such as **until revoked**, keeps applying.

## Revoke a remembered approval

Open **Profile → My approvals** (`/me/approvals`). **Remembered approvals** lists yours from every
Workspace you belong to, with a **Workspace** column: the current Workspace first, then the others
A to Z, and by tool within each. Pick one Workspace in the **Workspace** filter (default **All
Workspaces**). Workspaces scheduled for deletion are not listed.

- **Revoke** removes one, in its own Workspace, without switching Workspace; it takes effect from
  the next call.
- **Revoke all in _Workspace_** removes every listed one in that Workspace, after a confirmation
  that gives the count. Your other Workspaces keep theirs.
- **Covers** says what a limited approval matches: an exact path or input, or the folder that saves are
  allowed to.
- Rules that no longer apply (for example after a Workspace tightened its limits, or the tool is gone)
  are hidden. **Show ones that no longer apply (_N_)** lists them, marked "No longer applies" with
  the reason, each with **Remove**, and **Remove all that no longer apply** clears them at once.
- A bulk action goes on past a Workspace that refuses it (for example one being deleted) and says
  what happened in each Workspace.

The page also sets your **Time zone**, used for "until end of today". Team admins can see and
revoke members' rules on the team console's **Policy** page; they see the tool and scope, not the
content of your private conversations.

## The file you are viewing

When you send a message with a file open, the agent cannot overwrite that file with its file tools
in any mode: it proposes the change for your review instead. See
[Editing files](../files/file-editor.md).

## Related

- [Answering the agent's questions](../chat/answering-agent-questions.md): when the agent asks you
  to choose rather than to allow a tool call
- [Internet access](internet-access.md)
- [Agents](../agents/agents.md): approval modes and Dangerous mode
