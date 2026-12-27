# Memory notes: where members see them (KOBE-922)

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-1053..1059 (MN-B1..MN-B7; research KOBE-922, PR #1016); PRs #1038, #1042, #1044, #1046..#1049.
> - **Diverged from this spec:** none recorded in the ledgers.
> - **Decisions changed later:** MN-1..MN-9 answered 2026-12-23 (recorded in `docs/ledger/KOBE-1053.md`); the status line below (draft) is out of date.
> - **Open:** `@note` mentions in the composer were deferred (KOBE-1059).
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: **draft for Chris** (research + design; no code). Decisions MN-1..MN-9 below are to be
asked one at a time; answers get recorded here before build tickets are filed (ac-2, ac-3).

## 1. Problem

In a new Workspace (Travel, gate1) the agent wrote personal notes with `remember` (`MEMORY.md`,
`topics/trips/2026-12-christmas-markets.md`) next to `Research/…` files it wrote in the
Scratchspace. Chris looked for the `topics` folder in the Files panel and could not find it. Notes
are stored in Postgres + the object store, not on the volume, and are shown in one place only:
**My memory › Notes** (`/me/memory?tab=notes`). The chat's **Note saved** chip names the path but
links nowhere. Members therefore (a) cannot find notes from where they work, (b) cannot tell notes
from files, and (c) see two "memory" ideas (Memories, Notes) with little guidance on which is which.

## 2. Current behaviour

**Storage.** `memory_docs` (one row per path; `scope` `user` = per member per Workspace, or
`project`) and `memory_doc_versions` (one immutable object-store blob per version, `actor_kind`
user/agent, run and tool-call ids), `packages/db/src/schema/memory.ts`. Paths: 1-4 segments,
`.md`, at most 200 chars; files at most 64 KB; `MEMORY.md` index cut at 200 lines
(`packages/protocol/src/memory.ts`). Soft delete + revive; writes lock the row and take an
`expected_version` (`services/server/src/memory/store.ts`, `version_conflict`).

**Agent tools.** `remember` / `recall` / `show_memory_item` run in the sandbox
(`services/sandbox-agent/src/kaiju-tools/memory-tools.ts`) and are decided and executed by the
server over the wire (`services/server/src/sandbox-wire/frames/memory.ts`,
`services/server/src/memory/agent.ts`). Personal writes apply at once and append `memory.updated`;
project writes need a signed approval of exactly that call; a reader's project write is refused.
Only the `MEMORY.md` indexes enter the run (`run.start.memory`, `runMemoryContextSchema`), plus
whatever `recall` returns. Tool guidance today: "keep MEMORY.md a short index of the topic files".

**Access.** Personal notes: owner only (a team admin gets 404; Site break-glass covers both tables,
`packages/db/src/break-glass/tables.ts`). Project notes: every project reader reads, editors /
owners / team admins write (`services/server/src/memory/access.ts`). Switches: Allow memory, Allow
project notes (site + Workspace), agent Memory setting (All / Notes only / Off).

**Lifecycle.** Retention purges superseded versions and soft-deleted docs after the team window,
skips legal holds (`services/server/src/retention/memory.ts`); offboarding purges a departed
member's personal notes; project notes follow the project (a project with notes cannot be deleted,
`packages/db/src/deletion-plan.ts`); Workspace deletion batches `memory_docs` with files; the data
export includes personal notes (`services/server/src/memory/export.ts`).

**UI.**

- My memory › Notes: list + plain-text view, Edit/Save, Delete, Version history, project picker
  (`apps/web/components/memory/memory-panel.tsx`, `memory-doc.tsx`); project page **Project
  memory** opens the same tab.
- Chat: **Note saved: <path> (my notes | project notes)** with Undo, no open link
  (`apps/web/components/chat/memory-notice.tsx`). Saved memories (items) do have **Open in Memory**
  (`open-in-memory-chip.tsx`).
- Files panel = Projects + My files from the volume (`apps/web/components/files/workspace-tree.tsx`,
  `/v1/workspace`); no memory entries. Command palette searches thread titles and workspace file
  names only (`apps/web/components/shell/use-palette-search.ts`); the `@` picker offers files only.
- Artifact column: artifacts, workspace files (file tabs), skill and agent drafts
  (`artifact-panel.tsx`, `use-pane-artifacts.ts`); phones show it as a sheet (`artifactAsSheet`).
- Context viewer: the indexes count under **Saved memory** (`packages/protocol/src/context-viewer.ts`).
- Memory Workbench (My memory › Workbench; spec `docs/specs/memory-workbench.md` MW-D3) lists which
  `MEMORY.md` files are sent and where the 200-line cut falls.

**Docs.** `docs/guide/memory.md` (Two kinds of notes, See and edit your notes, switches,
retention); `docs/guide/for-agents/working-in-a-sandbox.md#memory`; `for-agents/concepts.md`.
Neither says when to write a note versus a Scratchspace file.

## 3. Prior art (brief)

- **ChatGPT**: a "Memory updated" marker in chat links to a flat Manage memories list in
  settings; no files. Discoverable, but one global list.
- **Claude (apps)**: memory summaries per project, viewable and editable in settings / the project.
- **Claude Code**: memory is plain files (`CLAUDE.md`, auto-memory files) in the repo or home dir,
  opened in the editor (`/memory`); people find them as files.
- **Cursor**: rules and memories as files under `.cursor/rules` plus a settings list.
- **Notion AI**: no separate memory; it reads pages.

Lesson: where memory is files, people look for it in the file tree; where it is a list, chat links
take them to it. Kaiju notes are file-shaped, so both apply.

## 4. Member journeys

1. "The agent said it saved a note: where is it?" → chip link opens it beside the chat.
2. "What does the agent know about my trips?" → Files panel › Memory › My notes › `topics/trips`.
3. In a project conversation: "what did the project decide?" → Memory › Project notes.
4. "Fix a wrong line" → edit in the file editor, saved as a new version; Undo / history kept.
5. "Turn this note into a real document" → Copy to My files.

## 5. Questions, options and recommendations

### Q1 Where notes appear

| Option                                                                                          | For                                     | Against                                         |
| ----------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------- |
| A. My memory only, plus links                                                                   | No new surface                          | The trigger problem stays: people look in Files |
| B. Virtual **Memory** section in the Files panel, read-only, opens a tab in the artifact column | Found where files are; reuses file tabs | Two edit paths (view here, edit in My memory)   |
| C. As B, editable in the file editor                                                            | One place to read and fix               | Must keep memory semantics in the editor (Q2)   |
| D. Artifact column only (opened from chips)                                                     | Small                                   | Nothing to browse                               |

**Recommend C** (built as B first, then editing): a **Memory** section below My files with **My
notes** and, in a project conversation, **Project notes (<project>)**; folders from the path
segments; read through `/v1/memory` (never the volume), so access and switches are exactly today's.
Project notes sit in the Memory section, not inside the project's folder: they are not project
files (no git, no proposals) and must not look committed. My memory stays the management home
(all projects, history, Workbench).

### Q2 Editing, versions and approvals

Edits go through the memory API, not the workspace file API: save = new version with
`expected_version` (a `version_conflict` shows the editor's existing "changed under you" notice
with Reload / Compare); **History** lists memory versions (who: you, agent, agent + approval,
restore) and **Restore** uses the memory restore route; Delete = soft delete with Undo. Project
notes: editors save directly, as the panel already does (panel edits apply at once, the approval
is for the agent's writes only); readers get read-only. The agent's concurrent `remember` is just
another version; the open tab shows the outside-change notice. Legal hold and retention are
unchanged (they act on versions, whoever wrote them). No markdown WYSIWYG (declined 2026-12-10).

### Q3 Discoverability in the conversation

- **Note saved** chip gains **Open** (opens the note tab at that version's content); the project
  approval card for `remember` gets **View note** showing the current note next to the proposed text.
- `recall` read results get the same **Open** link.
- Context viewer **Saved memory** part: an **Open** link per index (no other change; the Workbench
  already explains what is sent, KOBE-955 overlap below).
- Not recommended: auto-linking topics the agent mentions in prose (fragile, spoofable text).

### Q4 Notes vs Scratchspace files

Notes are short, durable, reused next time; files are deliverables and research. Recommend:

- agent guidance (tool description, run prompt, For agents page): "notes are a few lines a future
  conversation should know; research, drafts and reports are files; link a file from a note
  rather than copying it";
- **Copy to My files** on a note (writes a normal file; the note stays). No file → note action in
  v1 (a 64 KB cap and the index rule make bulk copies a poor fit; the agent can `remember` a summary).

### Q5 Notes vs Memories naming

Today: **Memories** (short statements, Learn, curated) and **Notes** (agent's Markdown files).
Options: keep both names and explain; rename Notes to "Agent notes"; merge into one list. Recommend
**keep both, label the Files section "Memory › My notes / Project notes"**, and add a one-line
explainer at the top of both tabs ("Notes are files the agent writes; Memories are statements you
or Learn save"). "Notebook" is taken by notebooks.

### Q6 Should sandboxes see notes as files (e.g. `/memory`)?

| Option                                      | Assessment                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A. Tool-only (today)                        | Server decides every read and write; project approvals hold                                                                          |
| B. Read-only copy materialised at run start | Copies land on a synced volume: outlive retention, deletion, legal-hold release and Undo; stale after a write; another copy to purge |
| C. Writable mount synced back               | Bypasses `remember` decisions and project approvals: violates "server decides every tool call"                                       |

**Recommend A.** Notes are not secrets (the agent is told never to store them), so the secrets rule
is not the blocker; the blockers are server-decided writes, approvals and lifecycle. If shell
tools need a note, the agent `recall`s it into the conversation or copies it to a file explicitly.

### Q7 Search and mentions

Recommend: the command palette searches note paths (own personal notes, notes of projects the
member reads), server-side scoped like the file search and on the same rate limit; `@` mentions of
notes deferred (the index is already in every run; the agent can `recall`).

### Q8 Phones

Memory section in the Files sheet; a note opens in the artifact sheet; editing as files on phones
(no special work).

### Q9 Workspace boundaries, export, deletion, break-glass

No change recommended: the section shows the current Workspace's notes only; export, Workspace
deletion, offboarding, retention, legal hold and Site break-glass already cover both tables. Audit
of panel edits stays ids and versions only.

## 6. Security, RLS and retention

- All reads and writes go through `/v1/memory` under `withTeam()` with today's checks: personal =
  owner only (404 otherwise), project = `projectMemoryAccess`, switches per scope. No new table, no
  new tenancy exception, no break-glass change.
- Nothing new enters sandboxes (Q6 A). Note paths and content are agent-written text: render with
  `visible()` escaping as `memory-notice.tsx` does; Markdown preview, if any, uses the file
  editor's sanitised preview, never raw HTML.
- Project note editing by people stays immediate for editors (as today); the agent path keeps its
  signed approval. Readers are read-only in the UI and refused by the API (403 `read_only`).
- Retention/legal hold: unchanged; panel edits create versions retention already handles.

## 7. Overlap with KOBE-955 (Memory Workbench debugging)

KOBE-955 is Chris's to spec. Overlaps only: (a) Q3's Context viewer **Open** link and the
Workbench's Notes rows should open the same note tab; (b) both should use one "which index was
sent at which version" read so they agree. No Workbench design here.

## 8. Decisions for Chris

- **MN-1 Where notes appear.** A My memory only + links · B read-only Memory section in Files ·
  C editable Memory section in Files · D artifact column only. **Recommend C** (ship read-only first).
- **MN-2 Where project notes sit.** A in the Memory section beside My notes · B inside each project's
  folder in Files · C My memory only. **Recommend A.**
- **MN-3 Editing semantics.** A read-only in Files, edit in My memory · B edit in the file editor
  through the memory API (versions, conflict notice, restore; project editors save directly).
  **Recommend B.**
- **MN-4 Chat links.** A Open on Note saved + recall + View note on project approvals · B Note saved
  only · C none. **Recommend A.**
- **MN-5 Context viewer.** A Open link per index in Saved memory · B nothing (leave to KOBE-955).
  **Recommend A.**
- **MN-6 Notes vs files.** A guidance only · B guidance + Copy to My files · C both directions.
  **Recommend B.**
- **MN-7 Naming.** A keep Memories / Notes + explainer · B rename Notes to "Agent notes" · C merge
  into one list. **Recommend A.**
- **MN-8 Sandbox view.** A tool-only · B read-only `/memory` copy at run start · C writable mount.
  **Recommend A.**
- **MN-9 Search.** A palette searches note paths, `@note` later · B palette + `@note` now ·
  C no search. **Recommend A.**

## 9. Proposed build tickets (not filed)

1. **Memory section in the Files panel (read-only).** My notes + Project notes of the conversation's
   project, folders from paths, opens a note tab in the artifact column (new tab kind `note`), phone
   sheet. Reads `/v1/memory`; switches off → section hidden. Guide: memory.md "See your notes",
   files/workspaces-and-projects.md; release note.
2. **Edit notes in the file editor.** Save with `expected_version`, conflict notice, memory history
   - restore in the History pane, delete with Undo, readers read-only. Guide: memory.md,
     files/file-editor.md (read-only places); release note.
3. **Open links from chat.** Note saved **Open**, `recall` result **Open**, **View note** on the
   project `remember` approval card. Guide: memory.md, internet-and-approvals/approvals.md; release note.
4. **Context viewer Open link** for Saved memory indexes (coordinate with KOBE-955). Guide:
   chat/context-panel.md; release note.
5. **Notes vs files guidance + Copy to My files.** Tool description and run prompt wording, For
   agents memory section, memory.md "Notes or files?"; action on the note tab; release note.
6. **Explainer lines on My memory tabs** (MN-7). Guide: memory.md; release note.
7. **Palette search over note paths.** Server route scoped like file search, shared rate limit.
   Guide: getting-started/layout.md, reference/keyboard-shortcuts.md; release note.

Order: 1 → 3 → 2 → 5 → 4, 6, 7. Each carries its own guide change and release note.
