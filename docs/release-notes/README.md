# Release notes

One YAML file per user-visible change, named `<YYYY-MM-DD>-<slug>.yaml` (the date the PR merges,
a lowercase slug). The web's **What's new in Kaiju** dialog (KOBE-1000) shows each member the
notes added since they last closed it, newest first; the guide's build checks every file and fails
on a malformed one (`packages/guide/src/release-notes.ts`).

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
(`scripts/check-release-note.mjs`) fails a branch that changes `docs/guide/**` without adding or
changing a file here, unless a ledger file the branch changes says `release-note: none` (with
the reason on the same line).

Notes sort by file name. A member's last seen note is the newest name they saw, so a note is new
to them when its name sorts after it: when one day has two builds, give the later build's notes
slugs that sort after the earlier ones'.
