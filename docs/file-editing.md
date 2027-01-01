# File editing with the agent

Member guide: [Editing files](guide/files/file-editor.md), [Notebooks and Python](guide/files/notebooks.md) and
[Workspaces, My files and projects](guide/files/workspaces-and-projects.md). This page is the engineering view.

How a member and the agent create and edit workspace files together in Kaiju's code editor: the
file tab in the artifact column, with CodeMirror for raw text. Audience: engineers and the product
owner. Contract and decisions FE1–FE13: `docs/specs/file-editor.md`; protocol types:
`packages/protocol/src/file-editor.ts` and `packages/protocol/src/file-open.ts`.

## 1. Overview

What a member can do today (on `main`):

- **The agent creates or changes a file.** Pi's built-in `write` and `edit` tools (and `bash`) run
  in the sandbox against `/workspace`. Every call is decided by the server first. Workspace sync
  then copies the file to the server, and it shows up in the member's file browser.
- **The agent opens a file for the member** (`open_file`, KOBE-484). The file's tab opens and
  takes focus in the artifact column: text files open in the editor, other types in their viewers.
- **The agent proposes an edit for review** (`propose_file_edit`, KOBE-462/463). The proposal
  writes nothing. The member reviews an inline diff, accepts or rejects each change, then picks
  **Commit all** or **Discard all**.
- **The agent proposes an edit to a project file, and accepting commits it** (KOBE-591/592).
  In a conversation in a project the member can edit, `propose_file_edit` also takes the project's
  files (section 3h); **Accept** commits the change, no checkout needed.
- **The member edits and saves the file** in the editor's Raw mode. A save names the version it
  was based on, so a concurrent change is never overwritten. The editor fills the artifact column
  and has one toolbar (KOBE-615): **Save**, **Save As** (a copy at a new path, opened in the tab;
  also for read-only files, into My files) and the **Rendered/Raw** switch; on narrow columns Save
  As moves into the **More** menu. A `.py` file adds **Run**, **Interrupt** and **Start/Restart**,
  and a run splits the editor with the output below.
- **The agent commits to a project** (`commit_project`, KOBE-580). In a project the member has
  checked out, the agent edits the project's folder like any other file and saves it as a commit
  (section 3g). `propose_project_file`, which used to add one file after an approval, was removed
  in WS-7 (KOBE-582).
- **Edit as file** (KOBE-485). A text artifact (markdown, code, csv) is copied into the member's
  workspace as `artifacts/<slug>.<ext>`. That copy can then be edited like any other file.

- **Thread file badges** (KOBE-488). Badges under the thread title list the files the agent wrote.
- **Open proposals for review** (KOBE-489). A switch opens proposed edits for review automatically.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser: apps/web, Next.js"]
    TV["Thread view<br/>tool cards: OpenFileCard, FileEditCard"]
    TC["thread-controller<br/>live run stream, history seq"]
    AC["Artifact column file tab<br/>FileEditor + CodeMirror"]
    ES["editor-state<br/>editDrafts, fileReviews"]
    ATV["ArtifactTextView<br/>Edit as file"]
  end

  subgraph Server["Server: services/server, Hono"]
    SSE["GET /v1/runs/:id/events<br/>Kaiju Event Stream, SSE"]
    MSG["POST /v1/threads/:id/messages"]
    POL["policy.check engine<br/>approvals broker"]
    WIRE["sandbox-wire connection<br/>file-edit-propose.ts, file-open.ts"]
    WF["/v1/workspace routes<br/>GET file, PUT file save"]
    TFE["GET /v1/threads/:id/file-edit-proposals"]
    EAF["POST /v1/artifacts/:id/versions/:n/edit-as-file"]
    WSS["workspace-sync store<br/>/v1/sandbox/workspace"]
  end

  subgraph PG["Postgres, RLS via withTeam"]
    RE["runs, run_events<br/>file.edit_proposed, file.opened"]
    WT["workspace_files, workspace_blobs,<br/>workspace_sync, workspace_moves"]
  end

  OS["Object storage<br/>content-addressed workspace blobs"]

  subgraph Pod["Sandbox pod, gVisor or Kata"]
    SA["kaiju-sandbox-agent<br/>FileEditBroker, FileOpenBroker, WorkspaceSync"]
    PI["Pi 1.0.x, RPC mode<br/>write, edit, bash"]
    KP["kaiju-policy extension, fd 3"]
    KT["kaiju-tools extension, fd 4<br/>propose_file_edit, open_file"]
    WS["/workspace volume"]
  end

  TV --> TC
  TC -->|"SSE"| SSE
  TV --> MSG
  AC --> WF
  TV --> TFE
  ATV --> EAF
  AC --- ES
  SA ==>|"outbound WSS, sandbox dials out"| WIRE
  SA -->|"sync HTTP, same listener"| WSS
  PI --- KP
  PI --- KT
  KP --> SA
  KT --> SA
  PI --> WS
  SA --> WS
  WIRE --> POL
  WIRE --> RE
  POL --> RE
  SSE --> RE
  WF --> WT
  WF --> OS
  WSS --> WT
  WSS --> OS
  EAF --> WT
  TFE --> RE
```

| Component                 | Location                                                                                               | Responsibility                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool cards                | `apps/web/components/files/open-file-card.tsx`, `file-edit-card.tsx`                                   | "Opened <name>" with Open again; "Proposed edit" with Review. Built only from the server's events or lists.                                               |
| File tab                  | `apps/web/components/files/file-tab.tsx`                                                               | Reads the synced copy (`GET /v1/workspace/file`, text up to 1 MB) and picks a viewer or the editor.                                                       |
| File editor               | `apps/web/components/files/file-editor.tsx`, `code-editor.tsx`                                         | Rendered and Raw (CodeMirror) modes, Save, conflict notice, and the proposal review (inline diff).                                                        |
| Editor toolbar (KOBE-615) | `apps/web/components/files/editor-toolbar.tsx`, `save-as.tsx`, `proposal-review.tsx`, `split-pane.tsx` | One toolbar (Save, Save As, Rendered/Raw switch, Run and kernel controls, More menu), Save As, the proposal bubble and review row, the code/output split. |
| Editor state              | `apps/web/lib/files/editor-state.ts`                                                                   | `EditDraftStore` (unsaved drafts plus their base SHA-256) and `FileReviewStore` (one review per file, committed or discarded per call).                   |
| Thread controller         | `apps/web/lib/chat/thread-controller.ts`                                                               | Streams run events and turns a live `file.opened` into `fileOpenRequest`.                                                                                 |
| Edit as file              | `apps/web/components/chat/artifact-text-view.tsx`                                                      | Owner-only button that calls the edit-as-file route, then opens the new file.                                                                             |
| Message route             | `services/server/src/routes/runs.ts`                                                                   | Starts a run; the optional `viewing` field names the file the member has open.                                                                            |
| Policy check              | `services/server/src/sandbox-wire/policy-check.ts`, `services/server/src/policy/`                      | Decides every tool call: allow, deny, or require approval. Records allowed bound calls.                                                                   |
| Frame handlers            | `services/server/src/sandbox-wire/file-edit-propose.ts`, `file-open.ts`, `connection.ts`               | `file.edit_propose` and `file.open`: capability, lease, allowed-call hash, single use, path; then append the run event.                                   |
| Allowed calls             | `services/server/src/artifacts/allowed.ts`                                                             | SHA-256 of the canonical input of each allowed bound call, consumed once.                                                                                 |
| Save route                | `services/server/src/routes/workspace-save.ts`, `workspace-files/save.ts`                              | `PUT /v1/workspace/file?path=&base_sha256=`: base-version check under the workspace lock, then a new server revision.                                     |
| Proposals list            | `services/server/src/routes/thread-file-edits.ts`                                                      | The thread's `file.edit_proposed` events, for the owner only.                                                                                             |
| Edit-as-file route        | `services/server/src/routes/artifact-edit-as-file.ts`                                                  | Copies a stored artifact version into the owner's workspace through the upload path.                                                                      |
| Workspace sync (server)   | `services/server/src/workspace-sync/`                                                                  | Manifest, blobs, commit and pull for sandboxes. Brokers every byte to object storage.                                                                     |
| kaiju-sandbox-agent       | `services/sandbox-agent/src/agent.ts`, `tools/file-edit-broker.ts`, `tools/file-open-broker.ts`        | Announces `file_edits`, relays kaiju-tools requests as wire frames, answers each request exactly once.                                                    |
| kaiju-tools tools         | `services/sandbox-agent/src/kaiju-tools/file-edit-tool.ts`, `open-file-tool.ts`                        | Model-facing `propose_file_edit` and `open_file`, registered only when `file_edits` is on.                                                                |
| Workspace sync (sandbox)  | `services/sandbox-agent/src/workspace/sync.ts`                                                         | Restore at startup, pull before each run and periodically, push on an interval, soon after a run ends, and before hibernation.                            |

## 3. Flows

### 3a. The agent creates a file

`write` and `edit` are Pi tools with risk `write` and scope `sandbox`
(`packages/protocol/src/tools.ts:86`). In `ask-on-write`, sandbox writes prompt only when the site
setting `promptSandboxWrites` is on (default off, `services/server/src/policy/settings.ts:20`), or
when a site or team ask rule matches. `ask-all` always prompts. In `auto` and scheduled runs,
non-read tools run only when a team allow rule lists them.

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant W as Web
  participant S as Server
  participant DB as Postgres
  participant A as sandbox-agent
  participant P as Pi
  participant OS as Object storage

  M->>W: types a message
  W->>S: POST /v1/threads/:id/messages
  S->>DB: insert run, run.queued
  S->>A: run.start over the agent's WSS
  A->>A: workspace pull before the run
  A->>P: prompt over RPC
  P->>A: kaiju-policy fd 3: check write
  A->>S: policy.check tool write, input
  alt approval needed
    S->>DB: approval.requested
    S-->>A: policy.pending
    DB-->>W: SSE approval.requested
    M->>W: Approve
    W->>S: POST /v1/approvals/:id, HMAC-bound
    S->>DB: approval.resolved
  end
  S-->>A: policy.result allow or deny
  A-->>P: allowed, else the call is blocked
  P->>P: write file in /workspace
  P-->>A: pi.event tool_execution_start, tool_execution_end
  A->>S: pi.event frames
  S->>DB: tool.call, tool.result
  DB-->>W: SSE tool.call, tool.result
  Note over A: push on the interval, soon after the run ends, before hibernation
  A->>S: POST /v1/sandbox/workspace/blobs/missing
  A->>S: PUT /v1/sandbox/workspace/blobs/:sha256
  S->>OS: store the blob by content hash
  A->>S: POST /v1/sandbox/workspace/commit with base revisions
  S->>DB: workspace_files revision, origin sandbox
  M->>W: opens the file from the file browser
  W->>S: GET /v1/workspace/file?path=
  S->>OS: read the synced copy
  S-->>W: bytes, so the editor's version is their SHA-256
```

To show the file right away, the agent calls `open_file`; that call pushes the file first (3b).

### 3b. The agent opens a file

```mermaid
sequenceDiagram
  autonumber
  participant P as Pi
  participant KT as kaiju-tools fd 4
  participant A as sandbox-agent FileOpenBroker
  participant S as Server
  participant DB as Postgres
  participant TC as Web thread-controller
  participant FT as File tab

  P->>A: kaiju-policy fd 3: check open_file
  A->>S: policy.check, risk read: allowed, input hash recorded
  P->>KT: open_file path
  KT->>A: op file.open, tool_call_id
  A->>A: confine the path under /workspace
  A->>S: push that one file through workspace sync
  A->>S: frame file.open request_id, run_id, thread_id
  S->>S: has file_edits, not an eval, run leased and active
  S->>S: consume the allowed call: same tool, same input hash, once
  S->>DB: live synced row for the run owner, else not_found
  S->>DB: append file.opened tool_call_id, path
  S-->>A: file.open_result ok, op file_open, path
  A-->>P: tool result
  DB-->>TC: SSE file.opened
  TC->>TC: seq above the run's history seq?
  alt live event, owner's client
    TC->>FT: fileOpenRequest: open and focus the tab once
  else replayed backlog or after reload
    TC->>TC: nothing opens, the card shows Open again
  end
```

The live-only rule is in `#liveFileOpen` (`apps/web/lib/chat/thread-controller.ts:587`). A run this
tab started counts nothing as history. For any other run, history is the `last_seq` known when the
stream opened, so a reload or a second tab never reopens old files. A shared reader sees the card
without Open again: the file tab reads the viewer's own workspace, not the owner's.

### 3c. The agent proposes an edit

`propose_file_edit` has risk `read` and scope `kaiju`, so `ask-on-write` does not prompt for it. Deny
and ask rules and `ask-all` still apply. The model sends the whole new content, not a patch.

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant W as Web card and FileEditor
  participant S as Server
  participant DB as Postgres
  participant A as sandbox-agent FileEditBroker
  participant P as Pi

  P->>A: kaiju-policy fd 3: check propose_file_edit
  A->>S: policy.check, risk read: allowed, input hash recorded
  P->>A: kaiju-tools fd 4 op file.edit_propose
  A->>S: frame file.edit_propose request_id, run_id, thread_id, input
  S->>S: file_edits capability, not an eval, run leased and active
  S->>S: consume the allowed call, single use, else not_allowed
  S->>S: path under /workspace, not internal, not read-only
  S->>DB: current synced entry of the run owner, else not_found
  S->>DB: append file.edit_proposed path, base_sha256, content, summary
  S-->>A: file.edit_propose_result ok, status awaiting_user, base_sha256
  A-->>P: tool result: nothing was written
  DB-->>W: SSE file.edit_proposed
  W->>M: card: Proposed edit, summary, Review
  M->>W: Review
  W->>W: fileReviews.start, open the file tab
  W->>S: GET /v1/workspace/file
  alt file sha256 differs from base_sha256
    W->>M: changed since the proposal: Discard the proposal
  else member has an unsaved draft
    W->>M: save or discard your changes first
  else
    W->>M: inline diff, Accept or Reject per change
    alt Commit all
      W->>S: PUT /v1/workspace/file?path=&base_sha256=proposal base
      S->>DB: under the workspace lock: base still current?
      alt base current
        S->>DB: new revision, origin server, audit workspace.file_saved
        S-->>W: 200 new entry, card shows Committed
      else file moved on
        S-->>W: 409 version_conflict, offer Reload
      end
    else Discard all
      W->>W: fileReviews.finish discarded, nothing sent
    end
  end
  Note over A,S: the sandbox pulls the new revision before its next run
```

What the agent learns: only the `awaiting_user` tool result. Commit or Discard sends nothing to the
running agent. After a commit, the sandbox's next pull brings the new revision. If the member still
has the file open when they send their next message, the run's context includes a fenced copy of it
(`run.start.viewing`, at most 32 KiB). After a reload the card reads
`GET /v1/threads/:id/file-edit-proposals` (owner only; others get 404), never the tool result the
sandbox relayed.

### 3d. The member edits and saves

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant E as FileEditor
  participant D as editDrafts
  participant S as Server
  participant DB as Postgres
  participant OS as Object storage
  participant A as sandbox-agent

  E->>S: GET /v1/workspace/file?path=
  S-->>E: bytes, base = their SHA-256
  M->>E: types in Raw mode, CodeMirror
  E->>D: set path: text, baseSha256, Unsaved changes
  M->>E: Save
  E->>S: PUT /v1/workspace/file?path=&base_sha256=base
  S->>S: internal path 404, read-only area 403, size 413
  S->>DB: pre-check base and reserve quota
  S->>OS: put blob by content hash, if new
  S->>DB: workspace lock, base check again, quotas, putServerFile
  alt base still current
    S-->>E: 200 entry, draft cleared, Saved
  else changed by the agent or another save
    S-->>E: 409 version_conflict, current version or null
    E->>M: nothing was saved: Compare, Keep mine, Take theirs (KOBE-491)
  end
  A->>S: next pull, before the next run or on the interval
  S-->>A: new revision, written to /workspace
  Note over A: an agent edit of the old revision is kept as name.conflict-time.ext
```

**Save As** (KOBE-615, spec FE15) sends the same `PUT` without `base_sha256`: the server creates
the file, or answers 409 when one is there; the editor then asks before replacing it and saves at
the version it reads from the folder's listing, so nothing is overwritten silently. The tab moves
to the copy.

The member's save is never lost. If the agent changed the same file meanwhile, the save gets a 409
and the member reloads. If the agent's change is pushed after the member saved, the sandbox keeps
the agent's version beside the file as a conflict copy (`services/sandbox-agent/src/workspace/sync.ts`).

### 3e. Edit as file from a text artifact

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant V as ArtifactTextView
  participant S as Server
  participant DB as Postgres
  participant OS as Object storage
  participant FT as File tab

  M->>V: Edit as file, on the shown version
  V->>S: POST /v1/artifacts/:id/versions/:n/edit-as-file
  S->>S: thread owner? shared reader 403, others 404
  S->>S: text kind? else 400 not_editable
  S->>S: path artifacts/slug.ext, a clash takes -2, -3 under the workspace lock
  S->>OS: store the version's stored bytes
  S->>DB: putServerFile, origin server, audit workspace.file_uploaded
  S-->>V: 201 file entry
  V->>FT: open the new path in its own editable tab
  Note over S: the artifact itself never changes
```

The browser sends no bytes: the server copies the version it stored. The copy goes through the
browser upload path, so the same size limit and quotas apply.

### 3f. Sharing with a project (Add to project)

A shared conversation gives readers the conversation only: they open files from their own
scratchspace, where the owner's files do not exist. To hand an artifact or a workspace file to other
people, its owner adds it to a project (KOBE-585). A project is mounted into a member's scratchspace
at `projects/<slug>/`, read-only, while the member has a conversation in it or a checkout (the
server-owned mount of `services/server/src/projects/mounts.ts`, at most 20 per member); the agent of
any member's run can read it there. The Files panel lists every project of the workspace under
Projects, apart from My files (section 3h). A member who wants to change a project's file checks the project out (section 3g).

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant W as Web (artifact header, file tab, file card)
  participant S as Server
  participant DB as Postgres
  participant OS as Object storage
  participant M as Members' workspaces

  O->>W: Add to project…: project, folder, name
  W->>S: POST /v1/projects/:id/files/import {source, folder, name}
  S->>S: project visible? else 404
  S->>S: artifact readable / own synced file? else 404
  S->>S: canAddToProject? else 403
  S->>OS: copy the stored bytes (artifact version, or the workspace store's copy)
  S->>DB: project_files row, quotas, audit project.file_added (ids + importedFrom)
  S->>M: reconcile the project's mounts for every member
  S-->>W: 201 project file (409 already_exists: Add as copy takes the first free -2, -3)
```

- **Who may add.** One function, `canAddToProject` in `packages/protocol/src/projects.ts`: team
  admins and the project's owners; a project member who is an editor (team role `contributor`, Chris
  2026-11-08) or owns the content (the thread's owner for an artifact; always the caller for a
  workspace file, since `/v1/workspace` is their own). The web shows the action to the
  conversation's owner only, on the artifact header, the file tab and the `open_file` card;
  readers never see it.
- **What is copied.** The bytes the server stored: the artifact version from the thread's object
  tree (a purged version is 404, one over the artifact cap 413), stored with the type its kind and
  language give; or the caller's own synced file through the workspace store (a missing saved copy
  is 503 `content_missing` and the sandbox resends it). The browser sends none, and nobody reads
  another member's workspace. An archived project is refused before anything is read.
- **Rules.** The upload's: `uploadProjectFile` (50 MiB and the site's file cap, 500 files per
  project, the team storage quota, `projectFileNameSchema`, archived projects 409). A file of the
  same name in the same folder answers 409 `already_exists`: project files are never replaced in
  place, so the dialog offers Add as copy: the first `name-2.ext`, `-3` … free in the project's
  file list, in one request (retried only if another add took that name meanwhile).
- **Record.** The file has `source: "upload"` (the `project_files_source` CHECK allows `upload`
  and `proposal`; `proposal` is a historical value since WS-7, nothing writes it; a later migration
  may add `import`); the audit row
  `project.file_added` carries `importedFrom` (the artifact id and version, or only the kind
  `workspace_file`), never a name, a path, a hash of one, or content. The project page cannot yet label the file
  "Imported from <conversation>": that needs a column (follow-up).

### 3g. Projects: checkout, edit, commit

Project files are versioned: every change is a commit, a full snapshot tree with a parent, an
author and a message (Workspaces spec CM1-CM10; `projects/commits.ts`, `routes/project-commits.ts`).
A project's mounted folder is read-only until the member **checks it out** (editors and owners;
readers cannot). A checkout makes `projects/<slug>/` writable for that member only (the sandbox
agent unlocks it to 0664/0775 and workspace sync may push into it; the server accepts a push into
`projects/<slug>/` only for the caller's own checkout), and records the commit it started from.

- **Check out to edit** on a project file's header (or the project's menu in Files): `POST
/v1/projects/:id/checkout`. The editor then saves like any workspace file; the bar shows the
  number of changes against the base.
- **Commit…** names the change (up to 500 characters): `POST /v1/projects/:id/commit`, a
  server-side diff of the checkout against its base under the project row lock. If the project
  moved on (`commit_conflict`) the member presses **Update**, which brings the head's changes into
  the checkout, and commits again. **Discard** ends the checkout and brings the head back.
- **The agent commits** with `commit_project` (listed only in runs whose project access is `write`,
  that is an editor's or owner's). It pushes the working copy, then the server commits on the
  member's behalf with `authorKind: agent`. Like any project write it needs a policy rule or a
  signed approval over (project id, base commit, message, hash of the sorted diff), and it is
  refused in auto and scheduled runs (D32). `propose_project_file` no longer exists.
- **History** on the project page lists the commits; a commit's diff and files can be opened and
  downloaded, and **Revert** adds a new commit equal to an earlier tree (history is never
  rewritten). Retention (all by default, or the last N commits or days per workspace, hard cap 1000;
  by time instead of the cap where changes save directly, `docs/specs/workspaces.md` GV3) prunes
  history, never the head, a checkout's base or anything under legal hold.
- **Audit:** `project.checked_out`, `project.checkout_discarded` (reason `discarded`,
  `member_removed`, `access_lost`), `project.committed`, `project.commit_reverted` and
  `project.history_pruned` (see `docs/audit-log.md`). A member demoted to reader, or removed, loses
  their checkout.

### 3h. Projects in conversations

Every member of a workspace reads every project (KOBE-587): there is no restricted project any
more. Explicit membership names only owners and editors; everyone else is a reader. Confidential
work belongs in its own workspace or in the member's My files. Existing restricted projects became
visible to the whole workspace when this shipped.

- **New conversation in a project.** A conversation not started yet shows **New conversation in
  &lt;Project&gt;** (KOBE-588). The project control beside it ("Project for this conversation", or
  "Add to a project" when none is chosen) switches the project or removes it; nothing is mounted
  until the first message is sent. New conversation clears the choice. "Open in a conversation"
  and "New conversation in this project" start a draft in that project.
- **The title.** A conversation in a project reads **&lt;Project&gt; / &lt;name&gt;** (KOBE-589), and
  so does the browser tab. The project part opens a menu: Open project, Move to project…, Move out
  of the project (the thread menu's move, offered from the title too).
- **Files lists every project** (KOBE-590). The conversation's project is active (a green dot
  labelled "Active in this conversation"); every other project is greyed ("Not in this
  conversation") but keeps its role chip and "editing" mark, and expands read-only from its head
  without being mounted. Dragging a file of an unmounted project onto the composer is refused until
  a conversation starts in it. "Manage projects →" opens the projects page.
- **Proposals commit** (KOBE-591, KOBE-592). In a conversation in a project, an editor's or owner's
  agent may call `propose_file_edit` for a file of that project (existing or new) as well as for
  files in My files. The card names the project and shows the diff against its head; **Accept**
  commits it (`POST /v1/projects/:id/commits/from-proposal`; message = the agent's summary, editable
  before Accept; author the member who accepted). If the file changed after the proposal the
  answer is `proposal_stale` and the agent must propose again. A reader's agent is refused
  (`read_only`). Other projects and thread uploads stay read-only.
- **Shared folders too** (KOBE-1213). The same works for a shared folder attached to the
  conversation, directly or through its project (`agentPlace`). Accept looks up the attachment, the
  right and the archived state again under the folder's lock; a detached folder answers
  `proposal_not_allowed` with the reason `detached`. An agent acting for the member can't accept
  (403 `member_session_required`). The review compares with the current file, never with an earlier
  proposal it builds on, and is refused in the card when that file isn't text or is another version.
- **Promote a folder** (KOBE-586). **Promote to project…** in a My files folder's ⋯ menu (team
  admins and contributors) moves the folder into a new project you own, as its first commit, and
  mounts it for you. A project made on the projects page is also mounted for its creator.

Browser spec: `e2e/browser/tests/projects-in-conversations.spec.ts`. Design:
`docs/specs/projects-in-conversations.md`.

### Where people and policy decide

- **Server decides every tool call.** Each Pi tool call, nested ones included, goes through
  kaiju-policy (`policy.check`). `require_approval` never reaches the sandbox: it waits with
  `policy.pending` while the member answers. Approvals are HMAC-signed over run, tool call and
  canonical input. Frames for bound tools (`file.edit_propose`, `file.open`) are accepted only for a
  call allowed with the same input hash, and only once.
- **Human in the loop for edits:** `propose_file_edit` writes nothing, and only the member's
  Commit writes. The agent's own `write` and `edit` prompt only as the mode, site setting and rules
  say.
- **Secrets never enter sandboxes.** The sandbox talks only to the server: the wire and sync HTTP.
  It holds no object-storage credentials.
- **The sandbox dials out only.** It accepts no inbound connections.
- **Owner-only writes.** Save, Commit, Edit as file and the proposals list all act on the caller's
  own workspace or thread. Shared readers can read the thread's events, including a proposal's
  content, which is also in the tool call's input. They get no Review, no Open again and no Edit
  as file.
- **RLS.** Every read and write runs in `withTeam()` (`withAppendTx` for event appends) against
  team tables with forced row-level security.

## 4. Collaborating on one file

### The loop

1. **The member opens the file.** When its tab is on screen, the composer shows a removable
   "Viewing <file>" chip (`apps/web/lib/chat/viewing.ts`). Removing the chip keeps it off for that
   file until another file is viewed.
2. **The member asks for a change.** The message carries `viewing: {path}`. The server reads that
   file from the **synced copy** when the message is sent, not from the browser
   (`services/server/src/workspace-files/viewing.ts`). It sends `run.start.viewing` with the path,
   SHA-256, size, up to 32 KiB of text and a `truncated` flag. The agent puts it in **that run's**
   system prompt only, fenced as untrusted data, and tells the model to use `propose_file_edit`
   rather than editing the file itself (`services/sandbox-agent/src/memory/viewing-context.ts:38`).
   A regenerate sends `viewing_from_entry`. The server then reuses the path that prompt's run
   viewed and reads its current content. Unsaved drafts are never part of this context: only
   saved content is.
3. **The agent proposes.** `propose_file_edit` sends the whole new content. The server fixes
   `base_sha256` to the synced copy's current version (3c).
4. **The member reviews.** A gold-glowing **Proposed edit** bubble names the proposal; the row
   under it steps through the changes ("Change N of M"), accepts or rejects the current one, and
   holds Commit all and Discard all (KOBE-615). In the inline diff, each change has Accept (a green
   check in a circle) and Reject (a red cross in a circle). The document
   stays editable, so the member can type further changes, and **Commit all** saves exactly what is
   shown, at the proposal's base version.
5. **The next round.** The member asks for the next change. Before the run starts, the sandbox
   pulls the committed revision into `/workspace` (`beforeRun`). The new message carries the
   committed text again as viewed-file context, so the next proposal's base is the commit.
6. **Direct writes.** If the agent uses `write` or `edit` instead (for example the file was not
   being viewed, or the model ignored the guidance), the change lands in `/workspace` at once. It
   reaches the server only on the next push: every `workspaceSync.pushIntervalSeconds` (chart
   default 60 s), about 2 s after the run ends, and before hibernation.

   **The open tab follows (KOBE-491, KOBE-496).** The tab compares the synced version with the
   one it shows. A clean tab of **this thread's own agent** reads the change in place ("Updated by
   the agent just now.", cursor and scroll kept). Any other change (see
   [Live changes to an open file](#live-changes-to-an-open-file)) shows a badge with Reload and
   replaces nothing. With unsaved edits nothing is replaced either: the banner offers **Compare**,
   **Keep mine** and **Take theirs**.

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant E as Browser editor
  participant S as Server
  participant A as Sandbox agent and Pi

  Note over S: synced copy of notes.md is v1
  M->>E: open notes.md
  E->>S: GET /v1/workspace/file
  S-->>E: v1 text, base = v1
  M->>E: ask: tighten the intro, chip Viewing notes.md
  E->>S: POST /v1/threads/:id/messages, viewing notes.md
  S->>S: read synced copy: v1, up to 32 KiB
  S->>A: run.start with viewing v1
  A->>A: beforeRun pull: /workspace already v1
  A->>S: policy.check propose_file_edit: allow
  A->>S: file.edit_propose, whole content P1
  S->>S: base_sha256 = current synced version v1
  S-->>A: awaiting_user, base v1
  S-->>E: SSE file.edit_proposed P1, base v1
  M->>E: Review: accept 2 changes, reject 1, type one more line
  M->>E: Commit all
  E->>S: PUT /v1/workspace/file?base_sha256=v1
  S->>S: under the workspace lock: current is v1, write v2, origin server
  S-->>E: 200 v2, card shows Committed
  Note over A: /workspace still holds v1 until the next pull
  M->>E: ask: add a summary section
  E->>S: POST messages, viewing notes.md
  S->>S: read synced copy: v2
  S->>A: run.start with viewing v2
  A->>S: beforeRun pull
  S-->>A: v2 written to /workspace
  A->>S: file.edit_propose P2
  S-->>E: SSE file.edit_proposed P2, base v2
  M->>E: Review, Commit all
  E->>S: PUT base_sha256=v2
  S-->>E: 200 v3
  Note over M,A: round 3: the agent writes directly
  M->>E: ask: fix the typo, chip removed
  E->>S: POST messages, no viewing
  S->>A: run.start, beforeRun pull v3
  A->>S: policy.check edit: allow
  A->>A: Pi edit: /workspace now v4, not yet on the server
  M->>E: types: a draft on base v3
  A->>S: about 2 s after the run ends: push, commit with base v3
  S->>S: v4, origin sandbox, NOTIFY ws hint on commit
  S-->>E: change stream: file.changed v4, actor agent
  E->>M: banner: the agent changed this file, nothing was replaced
  M->>E: Save with base v3
  E->>S: PUT base_sha256=v3
  S-->>E: 409 version_conflict, current v4
  E->>M: Compare, Keep mine (saves over v4), Take theirs
```

### Live changes to an open file

KOBE-496. Every viewer of a file is its owner: `/v1/workspace` serves only the caller's own (team,
user) workspace, and a shared thread's reader opens files from **their own** workspace, never the
owner's (`open-file-card.tsx`). So the cases are the same member in another browser tab or on
another device, their agent in another thread or a schedule (one sandbox per member), and project
files, which every project member has as a server-written, read-only copy
(`services/server/src/projects/mounts.ts`).

- **Signal.** Every manifest change commits through `saveState`
  (`services/server/src/workspace-sync/store.ts`). When the revision moved, it queues
  `pg_notify('kobe_run_events', 'ws:<user id>')` in the same transaction: delivered on commit,
  never for a rollback, ids only. The run event hub (`event-stream/hub.ts`) hears it on its one
  LISTEN connection per server process and wakes that user's change streams. No Redis; Postgres
  stays the record.
- **Stream.** `GET /v1/workspace/changes?team=&path=…` (contract `packages/protocol/src/workspace-changes.ts`),
  one per page for its open text tabs (at most 32 paths; a changed set re-opens it after 300 ms).
  On connect it sends `file.state` for each path; then, 250 ms after a hint, it reads the rows with
  a newer revision and sends `file.changed` with the SHA-256 (null when deleted), the revision, who
  (`agent` for a sandbox push, `user` for the member's own save, upload, move or Edit as file,
  `sync` for a project file, named after the member who added it) and when. Every read runs in
  `withTeam` with the session's own team and user (`workspace-files/changes.ts`), so nothing of
  another member or team can be read. The session and role are rechecked every 30 s, at once when
  the member is removed or deactivated (a `wsa:<user id>` hint), and after the listener
  reconnects. Change streams have their own cap (8 per user per replica), apart from run streams,
  and while the listener is down they re-read every 20 s, not every second.
- **Tab.** A clean tab reads in place only for this thread's own agent: a version this tab's own
  check found after that agent's live write or run end. A stream change by the agent that arrives
  while such a check runs waits for it; if the check ends without finding that version, it is
  offered. Anything else shows the
  badge at the top of the editor, in an always-mounted `role=status` region: "<who> changed this
  file <when>." with **Reload**,
  which reads the file into the same editor (cursor and scroll kept where the text did not change).
  Typing under the badge turns it into the banner. Read-only tabs (project files, uploads) get the
  badge with Reload only. A change found on window focus also gets the badge.
- **Catch-up.** After a dropped stream or sleep the browser reconnects, and the `file.state` of each
  path is compared with the version the tab shows (a deletion too, even once its tombstone is
  collected); a server-ended stream is re-opened after 5, 15, 30, then 60 s, unless the page's team
  is no longer the active one (another tab switched team), which stops it.
- **Limits.** At most 32 open files follow live changes; a tab past that says "Live updates are off
  for this tab" and is checked on window focus only. Actor names are shortened to 200 characters.
- **Not covered.** Notebooks keep their explicit reload. A project file cannot be replaced in place
  (a new upload of the same name is refused), so its change reaches members as a deletion (a clean
  tab closes) and a new file.

```mermaid
sequenceDiagram
  autonumber
  actor M as Member, tab A
  participant A as Tab A
  participant B as Tab B or the agent's push
  participant S as Server
  participant P as Postgres

  A->>S: GET /v1/workspace/changes?team=&path=notes.md
  S->>P: hub LISTEN kobe_run_events (once per process)
  S->>P: withTeam: rows of (team, user) at notes.md
  S-->>A: file.state notes.md v1, same as the tab: nothing to do
  B->>S: PUT /v1/workspace/file?base_sha256=v1 (or a sandbox commit)
  S->>P: workspace lock, write v2, saveState: pg_notify ws:user
  P-->>S: on commit: ws:user hint
  S->>P: after 250 ms, withTeam: rows with rev > v1's
  S-->>A: file.changed notes.md v2, actor user (or agent), at
  alt clean tab, not this thread's agent
    A->>M: badge: You changed this file in another tab or device just now. Reload
    M->>A: Reload
    A->>S: GET /v1/workspace/file: v2 in the same editor
  else clean tab, this thread's agent wrote it
    A->>S: GET /v1/workspace/file: v2, Updated by the agent just now.
  else unsaved edits
    A->>M: banner: Compare, Keep mine, Take theirs
  end
  Note over A,S: the stream drops: the browser reconnects, file.state is compared again
```

### Who sees what, when

| Change                 | The agent sees it                                                                                                                                            | The member sees it                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Member's unsaved edits | Never. Drafts stay in the browser session, and the viewed-file context reads the synced copy.                                                                | At once, in their own editor only. A full page reload loses them.                                                                                                                  |
| Member's saved edits   | In `/workspace` after the next pull: before every run, and on each sync interval. In the model's context when the next message is sent with the file viewed. | At once. The tab shows the saved text without reading it back.                                                                                                                     |
| Agent's direct writes  | At once, in `/workspace`.                                                                                                                                    | After the push (interval, about 2 s after the run ends, or before hibernation): an open tab hears it on the change stream. Calling `open_file` pushes the file first and opens it. |
| Agent's proposals      | As its own tool call. It never learns Accept, Reject, Commit or Discard; after a commit it sees the new content as a saved edit.                             | At once, from `file.edit_proposed` on the live stream. After a reload, from the owner-only proposals list for 7 days.                                                              |

### Conflict cases

- **The member has unsaved changes and the agent writes the same file.** The draft keeps its base
  version (`EditDraftStore`), and the tab does not change. When the member saves:
  - If the agent's write was already pushed, the tab's banner said so first, and the save gets 409
    `version_conflict`. The editor says nothing was saved and offers **Compare** (the inline diff,
    Accept or Reject per change), **Keep mine** (saves over exactly the version it named; a newer
    change is refused again) and **Take theirs** (asks before dropping the draft) (KOBE-491).
  - If the agent's write was not pushed yet, the save succeeds, because the server only knows the
    old base. On its next sync the sandbox finds the server's newer revision. It keeps the agent's
    version beside the file as `<name>.conflict-<time><ext>` and takes the member's version
    (`#resolveConflict` and `#pull` in `services/sandbox-agent/src/workspace/sync.ts`).

  **The agent and the member are told (KOBE-492).** The sandbox reports each conflict copy to the
  server, which records it (audit `workspace.sync_conflict`) and tells the agent: as a hidden
  notice in a run that is still going, otherwise in the thread's next run (newest 5). The notice
  names the paths only, never content.

- **The proposal's base is older than the member's save.** If that save was made in this tab, the
  tab's version no longer matches `base_sha256`. The review then shows only "changed since the
  agent proposed this edit … Discard the proposal". If the save was made elsewhere, for example in
  another browser tab, the stale tab still shows the diff. Commit all sends the old base, the
  server finds a newer version under the workspace lock, and the commit gets 409 with Reload. Either
  way nothing is overwritten, and the agent must propose again against the current file (FE10).
- **Two proposals for the same file.** The review store holds one review per file, so Review on the
  second card replaces the first review. If neither proposal was committed, both have the same
  base. Committing one changes the file's version, so the other then shows the stale notice and
  can only be discarded. Each card keeps its Review button until that proposal itself is committed.
- **The member saves while a run is writing.** The save checks only the server's synced copy.
  If the agent's write is not pushed yet, the member's save wins at the path, and the agent's
  version becomes a conflict copy on the next sync (the first case). The interval pull also runs
  during a run, so the file can change under the agent mid-run. If the agent's write was pushed
  first, the member gets 409.
- **A proposal built from unpushed direct writes.** The base is the synced copy, not the
  sandbox's disk. If the agent wrote the file directly and then proposed in the same run before a
  push, the diff also shows the agent's direct edits as proposed changes (this follows from
  `proposeFileEdit`, `services/server/src/sandbox-wire/file-edit-propose.ts:107`).

### Practical guidance

Moved to the member guide: [Editing files](guide/files/file-editor.md) (Good habits).

## 5. Limits and edge cases

| Limit                    | Value                                                                                       | Where                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Proposed content         | 512 KiB UTF-8, no NUL (`FILE_EDIT_CONTENT_MAX_BYTES`)                                       | `packages/protocol/src/file-editor.ts:31`                                             |
| Proposal event as JSON   | 1088 KiB (`FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES`); larger: `too_large`                         | `packages/protocol/src/file-editor.ts:38`                                             |
| Proposal wire frame      | 1 MiB (`file.edit_propose`); larger: refused in the sandbox                                 | `SANDBOX_FRAME_MAX_BYTES_BY_TYPE`, `packages/protocol/src/sandbox-wire/connection.ts` |
| Proposal summary         | 1–500 characters                                                                            | `FILE_EDIT_SUMMARY_MAX`                                                               |
| Tool path                | 1024 characters, no control characters, no `..`                                             | `FILE_EDIT_PATH_MAX`                                                                  |
| Proposals listed         | newest 200 per thread, within 16 MiB; older ones counted in `omitted`                       | `FILE_EDIT_PROPOSALS_MAX`, `FILE_EDIT_PROPOSALS_MAX_BYTES`                            |
| Proposals in flight      | 4 per sandbox connection; more: `storage_failed`; each counts against the run's byte budget | `services/server/src/sandbox-wire/file-edit-propose.ts`                               |
| Card diff                | 2,000 rows; past that unchanged runs fold, then the rest is one line                        | `DIFF_RENDER_MAX_ROWS`, `apps/web/lib/files/line-diff.ts`                             |
| Viewed-file context      | 32 KiB, then `truncated`                                                                    | `VIEWING_CONTENT_MAX_BYTES`                                                           |
| Editor text read         | 1 MB; a larger file opens read-only                                                         | `apps/web/lib/files/preview.ts:12`                                                    |
| Save and Edit as file    | lower of 100 MiB and the sync max file size; workspace and team quotas                      | `UPLOAD_DEFAULT_MAX_FILE_BYTES`, `services/server/src/routes/workspace-save.ts`       |
| In-flight agent requests | proposals 32 (4 per thread), opens 16 (4 per thread)                                        | `services/sandbox-agent/src/tools/file-edit-broker.ts`, `file-open-broker.ts`         |

- **Proposal retention.** Proposals are run events, and run events are compacted 7 days after a run
  ends (`services/server/src/retention/compaction.ts`). The card then says the proposal is no longer
  available. The tool call's input stays in the history.
- **Read-only paths.** `projects/` and `uploads/` are server-owned: Save gets 403 `read_only`, and a
  proposal gets `read_only`. The exception is a member's own drop directly in `uploads/`.
  `.kaiju/` is agent-internal: never synced and always `not_found`. The editor opens read-only
  files with a notice.
- **Proposals need a synced file.** The base is the server's synced copy. A file the agent has just
  written but not yet pushed gets `not_found`, and the agent must save it first.
  `propose_file_edit` pushes nothing; `open_file` pushes the one file before asking.
- **Stale proposals.** If the file changed since the proposal, the review offers only Discard, and
  a racing commit still gets a 409. The agent can propose again against the current content.
- **After a reload.** No tab opens by itself. `OpenFileCard` shows Open again, and `FileEditCard`
  reloads the proposal from the owner-only list. Unsaved drafts and reviews live in the chat
  session (`editor-state.ts`), not in the browser's storage or the server, so a full page reload
  loses them. A tab or thread switch keeps them, and the column warns before a draft is lost.
- **Run state.** A `file.open` or `file.edit_propose` after the run ended is refused `not_allowed`.
  Skill-eval sandboxes never open or propose edits to member files.
- **Shared threads.** Readers see both cards read-only. The proposals list returns 404 to anyone
  but the owner.
- **Files made by `bash`.** They sync like any other file, but no tool card names them, because a
  shell command has no file path argument the UI can show. Nothing on `main` records which tool
  wrote a file: a revision only records origin `sandbox` or `server`. KOBE-488 (in progress) adds
  badges for agent-written files.
- **Sync off.** Without object storage, the sandbox has no sync. `open_file` then opens whatever
  synced copy the server has, if any.
