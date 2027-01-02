---
title: Storage limits
summary: How big a file can be and how many files and bytes My files, projects, uploads and the whole workspace can hold, and where the files are stored.
section: Files and editing
order: 4
audience: member
---

Kaiju limits files, file counts and bytes. It does not limit folders: make as many as you like,
nested as deep as you like. The numbers below are Kaiju's defaults; your site can set different
ones, and the workspace's own storage page shows what applies to you.

## At a glance

| Where                         | Largest file                | Files                | Bytes                        |
| ----------------------------- | --------------------------- | -------------------- | ---------------------------- |
| **My files**                  | 1 GiB backed up (see below) | 100,000 per person   | 10 GiB per person (volume)   |
| **A project**                 | 50 MiB                      | 500 in the file tree | counts against the workspace |
| **A shared folder**           | 50 MiB                      | 1,000                | counts against the workspace |
| **Message attachments**       | 100 MiB                     | 100 per message      | 500 MiB per message          |
| **The workspace (all above)** | —                           | 2,000,000 objects    | 50 GiB storage quota         |

## My files

My files is your own volume, mounted at `/workspace` in every conversation's sandbox.

- **Size:** 10 GiB per person.
- **Files:** up to 100,000.
- **Backup:** Kaiju copies your files to the site's object storage about once a minute, after every
  run and before your sandbox sleeps, so they come back when it wakes or moves to another machine.
  Files larger than 1 GiB (the site's limit, which can be at most 5 GiB) are not copied: they stay on the volume only and are lost if the volume
  is. Keep anything that large somewhere else as well.
- **Editing:** text files up to 1 MB open in the editor; larger ones open read-only. See
  [Editing files](file-editor.md).

## Projects

Projects are shared and versioned, so their limits are tighter than My files:

- **Largest file:** 50 MiB (or the site's attachment limit, if lower).
- **Files:** 500 in a project's file tree.
- **History:** where changes are [saved directly](workspaces-and-projects.md#save-directly), every
  version is kept for 30 days after it was replaced, then the last one of each day for a year. Where
  changes are reviewed, the newest 1,000 commits are kept. A team admin can keep less (by count or by
  age) under **Workspace settings → Storage and history**.
- **One action:** at most 1,000 files uploaded, moved or deleted at once in a project that saves
  directly.
- **Paths:** a file's path, counted as it appears in sandboxes (`projects/<slug>/<folder>/<name>`),
  is at most 1,024 bytes. A file and a folder cannot have the same name (no file inside a file).
  Names like `notes.conflict-resolution.md` are fine; only real conflict copies
  (`<name>.conflict-<time>`) cannot be committed.

A My files folder with a file over 50 MiB, more than 500 files, or a path that would be too long in
the project, cannot be promoted to a project as it is. A folder you
[share with the workspace](workspaces-and-projects.md#share-a-folder), or a project you copy to a
shared folder, can have up to 1,000 files. A file added before the path rule whose path
is too long is marked "Path too long" in the project's **Files**: it does not appear in members'
files until an editor deletes it and adds it again with a shorter folder or name. Older versions of a project's files count against the workspace's storage until the
history that holds them is dropped.

## Message attachments

Each file you attach to a message can be up to 100 MiB, and one message can carry up to 100 files
and 500 MiB in total. Attachments land in `uploads/<thread>/` in My files and count against the
workspace's storage quota. See [The composer](../chat/composer.md).

## The workspace quota

Everything above adds up against two limits for the whole workspace (your team):

- **Storage quota: 50 GiB.** Attachments, the backed-up copy of every member's My files and every
  project's files and history count towards it. So do uploads that are not saved yet, until they are
  saved or, after a few hours, deleted; **Storage and history** shows a team admin how much that is.
- **Object budget: 2,000,000 stored objects** across the same places. A team admin can change it
  under **Workspace settings → Storage and history**.

Past either limit, new attachments, My files backups and changes to projects and shared folders are refused with a
message that the workspace's storage quota (or object budget) is full. Nothing already stored is
removed. Free space by deleting files, dropping project history, or asking a team admin.

## When your volume is reclaimed

Your site may free the volume of a sandbox asleep for a long time (30 days by default; off unless
turned on). It does so only when your sandbox, as it went to sleep, proved the backup complete:
every process stopped, a last backup ran, and nothing was left on the volume only. A symlink, a
socket or pipe, a file the backup refused (too large, unreadable) or a name it cannot store
(backslash, control character, longer than 1024 bytes) means the volume is kept. Your next message
starts a new sandbox and restores My files from the backup. Not restored, by design: `.venv`,
`node_modules` and `__pycache__` folders (rebuild them), empty folders, and the agent's own
`.kaiju/` folder (conversations are rebuilt from Kaiju's records).

## When your sandbox's storage is lost

Your site may keep each sandbox's My files volume on the disk of one server only (fast, but a
single copy). If that server stops answering, your next message says so ("the server that holds
its storage is not answering"): it may come back with your files, so wait and try again later. If
it stays down for a while (30 minutes by default), Kaiju counts the storage as lost: the message
says so, and the conversation and the Workspace Rail offer **Rebuild sandbox…**. The dialog shows
the time of the **last sync** and what cannot come back: every change made after it, and what the
backup never copies (`.venv`, `node_modules` and `__pycache__` folders, empty folders, and file
permissions other than the executable bit). **If that server comes back later, those changes are
not recovered:** the rebuild deletes the old storage. Confirm with **Rebuild sandbox**; your next
message then starts a new sandbox that restores My files from the backup (the first start takes a
little longer). The rebuild is never automatic, and conversations are never affected. A team admin
can rebuild a member's sandbox for them (**Workspace settings → Storage and history**).

## Sandbox temporary space

Besides My files, each sandbox has two small scratch areas that are emptied whenever the sandbox
sleeps or restarts:

- **Home folder** (`$HOME`, `/home/kaiju`): **1 GiB** by default.
- **`/tmp`**: **2 GiB** by default.

Your site admin can change both (chart values `sandbox.homeSize` and `sandbox.tmpSize`). If either
fills up, Kubernetes stops the sandbox; Kaiju starts a fresh one on your next message and tells you
it "ran out of temporary space". My files are never affected. Packages installed with a plain
`pip install` and npm's download cache go to the home folder, so ask the agent to install packages
inside My files instead (for example a Python virtual environment in `/workspace/.venv`): they then
survive sleep, and the backup skips them (`.venv`, `node_modules` and `__pycache__` folders are not
copied).

## Where your files are stored

- **My files** live on your sandbox's own disk volume while you work, with the backup copy in the
  site's S3-compatible object storage.
- **Projects** and **attachments** are stored in that object storage only, as content-addressed
  objects (identical files are stored once); Kaiju's database keeps their names, folders, versions
  and who may see them.

Every workspace's objects are kept apart under the workspace's own prefix, and sandboxes never hold
storage credentials: the Kaiju server moves the bytes.

## Related

- [Workspaces, My files and projects](workspaces-and-projects.md)
- [Editing files](file-editor.md)
- [Team admin guide](../admin/team-admin.md)
