# Release notes

One YAML file per user-visible change, named `<YYYY-MM-DD>-<HHMM>-<slug>.yaml`: the UTC date and
time you write it, then a lowercase slug (e.g. `2026-12-11-2100-whats-new-dialog.yaml`). The
web's **What's new** dialog (KOBE-1000) shows each member every note they have not seen yet, newest
first, whatever its date (KOBE-1010); the guide's build checks every file and fails on a malformed one, a missing
guide page or an `#anchor` that is not one of the page's headings
(`packages/guide/src/release-notes.ts`).

**Notes are public product text.** This repository is public, and every member's web bundle
carries all notes, the admin ones too (only admins are shown those). Never put an install's
details (host names, addresses, customers, people) or anything secret in a note.

```yaml
title: Skill builder Test tab works beside the chat # short, at most 80 characters
summary: One plain-language line on what changed for the reader. # at most 240 characters
guide: agents/skills.md#the-skill-builder-beside-the-chat # a docs/guide page, optional #anchor
audience: member # member (everyone) or admin (Workspace and Site admins only)
area: Agents and skills # optional: a guide section; default the linked page's section
build: 121226-0 # optional: the build it shipped in (MMDDYY-n); never decides what is new
icon: wand # optional: sparkles (default), zap, shield, database, wrench, message, bot, wand,
#            plug, brain, folder, settings, bell, activity
```

A PR that changes what a member, admin or agent sees adds a note in the same PR. CI
(`scripts/check-release-note.mjs`) fails a branch that changes `docs/guide/**` (pages added or
edited; pure renames and deletions do not count) without adding or changing a file here, unless
the branch's own ticket ledger (`docs/ledger/KOBE-<N>.md`, from the branch name `kobe-<N>-...`;
the branch must add or change that file) says `release-note: none` with the reason on the same line
(the script checks the marker, not the reason).

Notes sort by file name, and a note may sort before notes already on `main` (KOBE-1010, WN-4):
each member's preferences remember the ids of the notes they were shown (`seen_release_notes`)
and, per audience, a mark at or before which every note counts as seen (`last_seen_release_member`
and `_admin`; a mark from before KOBE-1010 was the newest note shown). So a note shows once to
everyone who has not seen it, even when it merges after newer ones. The list stays short: only
notes still in the bundle, at most 24, and notes dated 14 days or more before the newest note
fold into the mark once they and every older note were seen. A brand-new account, or an audience
without a mark, gets only the latest batch (the notes of the newest date), and only if dated after
the account's creation day.
