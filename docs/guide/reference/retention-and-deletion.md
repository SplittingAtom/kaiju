---
title: Retention and deletion
summary: When Kaiju deletes threads, memories and file versions, what members see while their workspace is scheduled for deletion (banner, read-only, Export my data), and how long deleted file contents can stay in the site's storage.
section: Reference
order: 4
audience: member
---

## What Kaiju deletes, and when

- **Threads you delete** go to Trash and are deleted for good after 30 days, or at once with
  **Delete forever** (see [Threads](../chat/threads-panel.md#archive-delete-and-restore)).
  Threads moved there by **Clean up** are no different (see
  [Clean up dormant threads](../chat/threads-panel.md#clean-up-dormant-threads)).
- **Threads past the workspace's retention period** are deleted for good; your team admin sets it.
- **Memories** follow that period too (see [Memory](../memory.md#how-long-memories-are-kept)).

- **Versions of your files** (see [History, Compare and Restore](../files/file-editor.md#history-compare-and-restore))
  are kept per file for the newest 50 or for 30 days, whichever keeps more; the nightly clean-up
  deletes the rest. Your site admin can change both numbers. They are deleted with your workspace,
  and when you leave the workspace.

- **Unfinished uploads** (a file or a skill upload that never finished, for example after a
  crash) are removed by the nightly clean-up once they are a day old.
- **Housekeeping records** go after periods your site admin sets (chart `retention.sweeps`):
  processed background events after 30 days (never pending work or a schedule's latest run), read
  notifications after 180 days (unread ones stay), per-call model usage after 13 months (so the
  Usage pages show at most that far back; the daily spend totals budgets count stay), and finished
  agent evals after 12 months (each agent's latest and those that published a version stay). The
  audit log is never swept.
- **A sandbox's volume** may be freed after it has slept a long time, if your site turns this on
  (see [Storage limits](../files/storage-limits.md#when-your-volume-is-reclaimed)).

- **Git repositories are outside Kaiju's retention and erasure.** A Repo's history lives on the git
  host, and Kaiju never deletes or rewrites anything there: not when a thread is deleted, a member
  leaves or a legal hold ends. Disconnecting a git organization deletes only its stored credential.
  Delete or archive repositories on the host itself (see
  [Git organizations](../admin/git-organizations.md)).

A legal hold keeps everything it covers until it is released. A hold on you in any workspace, or a
hold on a whole workspace you are a member of, also keeps your unfinished personal skill uploads,
since a personal skill belongs to no workspace; they are removed by a later clean-up once no such
hold is left.

## When a workspace is deleted

A site admin can ask to delete a whole workspace; a second site admin (or the Site owner,
depending on the site's rule) approves. From the approval you have **30 days**:

- You get a notice in Kaiju and by email at the approval, 7 days before and 1 day before the date.
- A banner at the top of the workspace says "This workspace will be deleted on _date_", with
  **Export my data**, which downloads your own conversations from it.
- The workspace is **read-only**: you can open it, read your threads, files, projects and
  memories, and download your own data with **Export my data**, but you can't start
  conversations, run agents, upload or change anything. The message box is replaced by a note
  saying so, and anything else you try is refused with that message. Runs that were going are
  stopped and schedules paused.
- Your **account stays active**. If this was your only workspace, you'll see that you are not in
  any workspace yet until a site admin adds you to another.
- A site admin can cancel the deletion during the 30 days; the workspace then works as before and
  paused schedules resume. You get a notice in Kaiju, "_Name_ (site admin) cancelled the
  deletion of this workspace; it is active again.", and an email titled "The deletion of the
  _workspace_ workspace was cancelled; it is active again (_site name_)". Workspace admins get the
  admins' email instead, with the reason. Invitations revoked at the approval stay revoked.

Kaiju never deletes anything in a workspace before the 30 days are over. Then the deletion runs
on its own: your membership goes first, so the workspace leaves your list, then its
conversations, files, projects, memories, agents, skills and settings, a little at a time (a large
workspace can take a while), and then the contents of its files in the site's object storage. A legal hold placed meanwhile stops it, and what is left is kept. Copies outside Kaiju
are not touched: the site's **backups** and versioned storage keep the workspace's data until they
age out under the site's own schedule (ask your site's operators how long), and audit events your
site already forwarded and repositories on a git host stay where they are. Download what you want
to keep with **Export my data** before the date.
When nothing is left, only a record of the workspace stays for the site admins (its name, dates
and totals such as counts and spend, never content), and its name in the address (the slug) can
be used for a new workspace. Skills it published to the site catalog stay in the catalog; Site
memory proposals it made stay as they were decided, and those still waiting are withdrawn.

## When the bytes are gone

A deletion removes the data at once from Kaiju and its database. File contents in the site's object
storage are removed by Kaiju's nightly clean-up, so within about a day; longer if the clean-up
falls behind or the site's operators have paused it (for example after restoring a backup). Many
sites keep that storage versioned, so files deleted by mistake can be recovered: there, deleted
contents stay recoverable by the site's operators for a set period after that (Kaiju recommends
**30 days**; ask them which applies), then are erased.
