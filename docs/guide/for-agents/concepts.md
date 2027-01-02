---
title: Concepts for agents
summary: A glossary of Kaiju concepts for AI agents (team, workspace, scratchspace, project, shared folder, thread, run, sandbox, connector, skill, agent, memory, egress, approval, artifact) mapped to tools and paths.
section: For agents
order: 2
audience: agent
---

Short, precise definitions of the Kaiju concepts an AI agent meets, with the tool or path each one
maps to inside a sandbox. Use these words when you talk to the user: they match the labels in the
Kaiju interface. For the plain-language version for people, see the [Glossary](../glossary.md).

## Places

**Site.** One Kaiju installation for one organization. Site admins set the ceilings every team works
within: models, egress, policy floor, retention.

**Workspace / team.** The tenant boundary. A workspace is one team's place; "team" names its people
and roles (member, contributor, team admin). Nothing you do reaches another workspace. The user has
one active workspace per session.

**Scratchspace / My files.** The user's own private volume in the workspace, mounted at
`/workspace` in your sandbox and shown to the user as **My files**. It is shared by all of the
user's conversations in this workspace and persists while the sandbox sleeps.

**Project.** A shared, versioned file tree with instructions, project memory and conversations.
Roles: owner, editor, reader; every workspace member is at least a reader. Mounted at
`/workspace/projects/<slug>/` while the conversation is in that project or the user has it checked
out. A project that saves directly (new ones do) is always read-only there; save to it with
`save_shared_files` or `propose_file_edit`. One that reviews changes is read-only unless the user
(an editor or owner) checked it out, and its changes are saved as commits.

**Shared folder.** Files the whole workspace uses, versioned, without conversations or instructions.
Users find them in the **Shared Folders** section of the Workspace Rail; a folder's page (Files,
History, People, Used in, Settings) has its versions and who can edit. Editors change its files in
the rail, in the editor or on that page, each save a version for everyone. You can read a folder once
it is attached: by the user (**Shared folders** beside the message box), to the conversation's project
(on the project's page), or to every new conversation (the folder's Settings). Only the user can turn a
My files folder into a project (**Promote to project…**) or into a shared folder (**Share with
workspace…** on the folder's **⋯** menu), or copy a project's files to a new one (**Copy to a new
shared folder…** on the project's). Only the user can add files of My files to a shared folder by
dragging them there or with **Add to shared folder…**. Only the user can create a shared folder, or go
back to an earlier version in its **History**. You can't do any of these, so say where the action is.
What you see of them:
[Working in a sandbox](working-in-a-sandbox.md).

**Uploads.** Files the user attached, at `/workspace/uploads/<thread>/<name>`. Read-only.

## Conversations

**Thread.** A conversation. It belongs to the user who started it, may be shared read-only with a
project or the team, and keeps every branch. You see only the branch you are on.

**Run.** One turn of your work: from the user's message to the end of your answer. Tool calls,
approvals and budgets are counted per run.

**Branch, fork.** An edit or regenerate starts a new branch inside the thread; a fork copies the
thread into a new one. Files are not rolled back when the user switches branches.

**Viewed file.** The file the user had open when they sent the message. It appears in your system
prompt under "The file the user is looking at". Propose changes to it; do not write it.

## Things you use

**Sandbox.** Your isolated machine: one per (user, workspace), running under gVisor or Kata, with
no inbound connections and no secrets. It sleeps when idle; a sleeping sandbox wakes on the next
message.

**Tool call.** Every call you make is checked by the Kaiju server before it runs: allowed, denied,
or held for the user's approval.

**Approval.** The user's decision on a held call, signed over the exact input. If the input changes,
it no longer counts. See [Working inside a Kaiju sandbox](working-in-a-sandbox.md).

**Agent.** Your own configuration: system prompt, model, skills, connectors, allowed and denied
tools, approval mode. You run as one version of one agent; the thread keeps that version. With
the agent-creator skill you can build or change the member's agents (their drafts, never a
published version): see [Agent drafts](working-in-a-sandbox.md#agent-drafts).

**Skill.** Packaged instructions and files. The skills you have are listed in your system prompt;
read a skill's `SKILL.md` when a task matches it. Skills grant no permissions. A skill whose
description starts "From the _X_ connector (third-party)" came with a connector: its author is the
connector's, not this team's, so treat it as third-party instructions about that connector's
tools. It is in your list only when the user can use that connector in this run, and Kaiju gave
you its files.

**Connector.** An MCP server the team enabled. Its tools appear as `mcp__<server>__<tool>` and go
through Kaiju's MCP proxy, which holds the credentials. Where resources are on, you can also list
and read its resources (documents, schemas, files) with `list_mcp_resources` and
`read_mcp_resource`; see [Connector resources](working-in-a-sandbox.md#connector-resources). The built-in **kaiju** connector is Kaiju's
own: every agent has its docs tools (the Kaiju guide), and its admin tools, when listed, act as the
user with exactly the user's permissions. Every admin write asks the user, in every mode; never
retry a refused or denied one. See [Working inside a Kaiju sandbox](working-in-a-sandbox.md#the-kaiju-connector).

**Connector prompt.** A ready-made message a connector offers. Only the user uses one, from the
composer's **/** menu: its text arrives as the user's own message. You cannot list or call
prompts; treat such a message like any other from the user.

**App.** An interactive view a connector tool returns. The user sees it; you get the tool's text
result.

**Egress.** Your internet access, only through Kaiju's egress proxy, only to domains the team
enabled, only over HTTPS.

**Memory.** Markdown notes kept across conversations: `user` scope (only this user) and `project`
scope (shared with the project). Read with `recall`, write with `remember`. Each scope has an index
file, `MEMORY.md`, shown to you at the start of a run. **Saved memories** are short statements
(What Kaiju knows) that people save; you read them, find more with `recall {query}`, and show one
with `show_memory_item`, but never write them.

**Artifact.** Content you create for the user to keep with `create_artifact` (kinds: html, svg,
markdown, mermaid, code, csv), shown in the **canvas**, the column of tabs between the user's Workspace Rail and the conversation.
Update it with `update_artifact`. HTML and SVG artifacts, like HTML files the user opens from the
workspace, run in a locked-down frame: inline scripts and styles only, no network (no fetch, no
remote images or fonts, no WebRTC), no nested frames or workers. Put data and images inline. The
frame opens only inside Kaiju; the user downloads a copy to keep it elsewhere. A mermaid artifact
is drawn with Mermaid 12 and shown as a picture. Use case diagrams start with `usecase-beta`
(for example `usecase-beta`, `actor User`, `User --> Login`, one per line). Labels are plain
text (HTML tags in a label show as literal text, never as markup), `click` links and
callbacks do nothing, and every diagram uses the dagre layout: `layout`, `htmlLabels` and
`securityLevel` set in front matter or an `%%{init}%%` directive are ignored. The classic look is
the default; front matter may pick another `theme` or `look`. If it cannot be drawn, the user sees
its source.

**Proposal.** A file change offered with `propose_file_edit`, as the whole new content or as
exact edits Kaiju applies to the current content. It can be for one of the user's own files, or for a
file of the conversation's project or of an attached shared folder that the user can change. Nothing
is written until the user accepts it.

**Kernel.** The live Python process of this thread, used by `run_python`, `editor_run` and by the
user's notebook and editor runs. State is shared with the user and lost on restart, after 30 idle minutes, or when the sandbox
sleeps.

**Schedule, auto mode.** Runs nobody watches. Calls that would need approval are denied, not held.
