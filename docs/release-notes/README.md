# Release notes

One YAML file per user-visible change, named `<YYYY-MM-DD>-<HHMM>-<slug>.yaml`: the UTC date and
time you write it, then a lowercase slug (e.g. `2026-12-11-2100-whats-new-dialog.yaml`). The
web's **What's new** dialog (KOBE-1000) shows each member the notes added since they last closed
it, newest first; the guide's build checks every file and fails on a malformed one, a missing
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
the branch's own ticket ledger (`docs/ledger/KOBE-<N>.md`, from the branch name `kobe-<N>-...`)
says `release-note: none` with the reason on the same line.

Notes sort by file name. Each member's last seen member note and admin note are the newest names
they were shown, so a note is new to them when its name sorts after that. A note that sorted
before one already on main would never be shown to those who saw that one, so CI also fails a
branch whose new note does not sort after every note on `origin/main` (checked again in the merge
queue): rename it to the current UTC date and time.
