# Kaiju — Creating and revising HTML pages in a conversation

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-873..880 (P1..P5b), KOBE-920; PRs #786, #795, #797, #799, #800, #814, #815, #848.
> - **Diverged from this spec:** KOBE-920: proposed file edits open on the Diffs tab (an amendment to HI8).
> - **Open:** none.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: **decisions by Chris, 2026-12-04** (section 6). Builds on the file editor spec
([file-editor.md](file-editor.md), FE1–FE12), artifacts (D25) and the workspace frame (KOBE-268).

## 1. Summary

A member asks the agent for a web page (an itinerary, a report, a small dashboard), then asks for
changes over several turns. Today that work scatters and cannot be reviewed:

- the agent keeps the page as a **workspace file and an artifact at once** and updates them
  separately, and `share_file` adds a third, frozen copy;
- a **proposed edit to an HTML file cannot be reviewed**: the file opens only as a rendered frame,
  so there is no diff, no preview of the proposal and no Commit;
- **workspace files have no history**: `write`, `edit`, saves and committed proposals overwrite
  the file, and the collector frees the old content;
- **artifact versions can be stepped through but never compared.**

This spec makes one page one document, lets the member see and compare every version (rendered
side by side and as code), review and commit HTML proposals, and iterate faster on a page
(element picking, device widths, page errors).

## 2. What happened in "Christmas Markets" (gate1, 2026-12-04)

The case that prompted this spec, from the thread's events and audit log:

| Time  | Step                                                                  | Result                            |
| ----- | --------------------------------------------------------------------- | --------------------------------- |
| 06:07 | `write` `christmas markets/itinerary-13-22-dec.html`                  | file v1 (no review, no history)   |
| 06:07 | `create_artifact` with content `PLACEHOLDER`                          | artifact version 1 = 11 bytes     |
| 06:08 | `update_artifact` with the page                                       | artifact version 2 (24,808 bytes) |
| 06:08 | `edit` on the file only (opening hours fix)                           | file and artifact now differ      |
| 06:08 | `open_file`, then `share_file` (approved 06:09)                       | a third copy, frozen at 06:09     |
| 06:20 | `propose_file_edit`, whole new page (55,857 chars) against the file   | **never reviewed or committed**   |
| 06:25 | Review: the frame loads the **current** file (nine times until 06:39) | the proposal is not shown         |

End state: four copies (file, artifact v2, shared copy, pending proposal), none equal; the first
draft and the hours fix are unrecoverable; the artifact's version 1 is a placeholder.

## 3. Decisions

### One page, one document

**HI1. A page the member will revise is a workspace file.** (Chris: file only) For HTML and Markdown the agent keeps
one file in My files (or the conversation's project) and revises it: directly while the file is
not open, by `propose_file_edit` while it is (FE7). It does not also create an artifact of the
same content. Artifacts stay for one-off output (a chart, a snippet) that is not revised.
Enforced by tool descriptions and the system prompt's file guidance, and by HI2.

**HI2. `create_artifact` refuses placeholders and duplicates.** The server refuses content
under a minimum (empty, whitespace, or a single word such as `PLACEHOLDER`: error
`content_required`), and refuses an HTML or Markdown artifact whose content equals a workspace
file the run wrote (error `use_file`, message pointing to `open_file`). Both errors tell the
model what to do instead.

**HI3. A shared copy knows where it came from.** `share_file` records the source path and
version. The shared file's card says "Shared copy of _path_ from _time_"; when the file has
changed since, it says "The file has changed since this was shared" with **Share the current
version** (the same approval as `share_file`).

### Versions of workspace files

**HI4. Reviewed changes keep a version.** (Chris: reviewed changes only) A version is recorded
when the member saves a file, commits a proposal, or restores a version; the agent's direct
writes (`write`, `edit`, files changed by commands) are not versioned. The version holds the
content **before** the change as well as after: the first reviewed change to a file also records
the content it replaced (origin `before_review`), so the agent's last direct write before a review
is kept. A new team table `workspace_file_versions` (`team_id`, `user_id`, `path`, `version` per
path, `sha256`, `size`, `origin` = `before_review` | `member_save` | `proposal_commit` |
`restore`, `run_id` and `tool_call_id` (a committed proposal's), `summary` (a proposal's summary,
else null), `created_at`). The content stays where it is: content-addressed blobs, which the
collector keeps while a version references them. RLS as every team table (`team_id`, forced,
probe suite). Text files only (the editor's kinds plus HTML), at most the 1 MB text limit.

Consequence to know: with reviewed changes only, the Christmas Markets thread would still have
lost the agent's first draft (overwritten by `edit` before any review); `before_review` keeps
the state the review started from, not every agent write.

**HI5. Retention.** (default, not separately decided) Per file, the last 50 versions or 30 days, whichever keeps more; a version
under a legal hold is kept; Workspace deletion removes them with the Workspace (deletion plan).
The numbers are Site settings with these defaults. Versions count against the workspace quota
only for content no current file references.

**HI6. History in the editor.** The editor toolbar (and the file's **⋯** menu) gets **History**:
a list of versions newest first, each with what made it ("You saved", "You committed the agent's
proposal" with its summary and a link to the message, "Before review"), when, and the size
change. Choose two to **Compare**, or one to **Restore**
(writes a new version with origin `restore`; never rewrites history). Project files keep their
existing commit history and get the same Compare view over commits.

### Reviewing and comparing

**HI7. HTML gets Raw and Rendered.** HTML files up to 1 MB open with the Rendered/Raw switch:
Rendered is today's locked-down frame, Raw is the code editor (HTML language). Editing and Save
work in Raw like any text file.

**HI8. A proposal to an HTML file is reviewed in tabs.** (Chris: a tabbed view) The review has
three tabs, in this order, opening on the first (amended by KOBE-920, Chris 2026-12-06: a
proposal's review opens on **Diffs**, so the member can accept or reject straight away; History
Compare still opens on New version):

- **New version**: the proposed page, rendered full width;
- **Diffs**: the existing change-by-change review of the code, with Accept, Reject, Commit all
  and Discard all;
- **Old version**: the current page, rendered full width.

**Commit all** and **Discard all** stay visible on every tab (Commit all commits what the Diffs
tab holds: every change unless some were rejected there). Markdown proposals get the same tabs
(rendered Markdown); other text files keep the Diffs view alone.

The frame route serves a proposal's content by proposal id
(`GET /v1/workspace/proposal-frame?proposal=&team=`), with exactly the workspace frame's
headers, checks and audit (owner from the session; opaque origin; no network; 1 MB cap).

**HI9. One Compare view everywhere.** The same tabs (New version, Diffs, Old version) compare two versions
of a workspace file (HI6), two artifact versions (the artifact's version arrows get **Compare
with previous** and a version picker), and two project commits.

**HI10. Proposals build on each other.** A new proposal to a file that has a pending proposal
from the same conversation is based on that proposal (amended by KOBE-1213: the review compares with
the current file, so the earlier changes show too, as Accept saves them); the older one is marked "Replaced by a newer proposal". When the file changed after a proposal and
the changes do not overlap, the review offers **Apply to the current file** (three-way merge in
the web) instead of only Discard.

**HI11. A smaller edit tool.** `propose_file_edit` also accepts `edits: [{old, new}]` (exact,
unique matches) instead of `content`; the server applies them to the base version and records
the whole result, so the review is unchanged. A failed match is an error naming the edit. This
cuts tokens and time for small changes to large pages.

### Iterating on a page

**HI12. Preview tools on a rendered HTML tab.** (Chris: later phase, P5) In the frame's toolbar:

- **Width**: Phone (390), Tablet (820), Desktop (full); zoom; **Reload**;
- **Page errors**: script errors in the page, counted on a badge and listed; **Send to agent**
  puts them in the composer;
- **Pick an element**: click an element in the page to add a chip to the composer naming it
  (tag, text, a short selector and the line in the file), so "make this bigger" points at it.

Errors and picks travel from the frame over `postMessage` to the host, which checks the message
source is that frame and the message shape; the frame gains no network and no same-origin
access.

## 4. Out of scope

- Multi-file pages (linked CSS, scripts and images from the workspace inside the frame): a
  change to the frame's security design (D-6/D25); separate spec if wanted.
- Screenshots of the page for the agent (needs a browser on the server or in the sandbox).
- Comments on versions.

## 5. Phases and tickets

| Phase | Content                                                         | Areas                                      |
| ----- | --------------------------------------------------------------- | ------------------------------------------ |
| P1    | HI7, HI8 (Raw/Rendered HTML; tabbed review; proposal frame)     | web, server route, security review         |
| P2    | HI1, HI2, HI3 (one document; placeholders; shared copy status)  | tools, prompt, server, web                 |
| P3    | HI4, HI5, HI6 (file versions: migration first, then history UI) | db (migration + RLS + probes), server, web |
| P4    | HI9, HI10 (Compare everywhere; chained proposals and merge)     | web                                        |
| P5    | HI11, HI12 (edit-list proposals; preview tools)                 | protocol, server, sandbox tools, web       |

Tickets: P1 KOBE-873 (proposal frame route) and KOBE-874 (Raw/Rendered, tabbed review); P2
KOBE-875; P3 KOBE-876 (migration) and KOBE-877 (versions and History); P4 KOBE-878; P5 KOBE-879
(edit-list proposals) and KOBE-880 (preview tools).

Each phase updates the guide in the same PR: `files/file-editor.md`, `getting-started/layout.md`
(artifacts), `for-agents/working-in-a-sandbox.md` (when to use a file, an artifact, a proposal)
and `whats-new.md`. P3's migration lands in its own PR (schema, RLS, probe fixtures) before the
feature.

## 6. Decisions record (Chris, 2026-12-04)

1. HI1: **file only**. Pages the agent may revise (HTML, Markdown) are one workspace file; no
   parallel artifact.
2. HI4: **reviewed changes only** are versioned (saves, committed proposals, restores), plus the
   state a review started from (`before_review`). Retention keeps the proposed default (50
   versions or 30 days, Site settings) unless Chris changes it.
3. HI8: a **tabbed review: New version, Diffs, Old version**.
4. HI12: element picking and the other preview tools in a **later phase** (P5).
5. Order: **P1, P2, P3, P4, P5**.
