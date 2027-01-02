---
title: Glossary
summary: Short definitions of the words Kaiju uses, from agent and approval to workspace and scratchspace.
section: Reference
order: 3
audience: member
---

The words Kaiju uses, in alphabetical order, each with a link to the page that explains it.

## Terms

**Access mapping.** A site admin's rule that gives people with an identity provider's app role or
group a team role in one team. See [Single sign-on](admin/single-sign-on.md#access-mappings).

**Agent.** A configured assistant: system prompt, model, skills, connectors, tool rules and
approval mode. Personal, team or site-wide. See [Agents](agents/agents.md).

**App.** An interactive card a connector tool returns, shown in an answer, the canvas or
the Workspace Rail. See [Connectors and apps](connectors-and-apps.md).

**Agent question.** A question the agent asks you with an answer card (choices, yes or no, a
short text) while its run waits for your answer. See
[Answering the agent's questions](chat/answering-agent-questions.md).

**Approval.** Your yes or no before a tool call runs. A **remembered approval** lets the same tool
run without asking for a while. See [Approvals](internet-and-approvals/approvals.md).

**Approval mode.** How readily an agent asks: Ask on write, Ask for every tool, Auto, or (admins
only) Dangerous.

**Artifact.** Something the agent made for you to keep (a document, a chart, code), shown in a tab
of the canvas. **Edit as file** copies a text artifact into My files. HTML and SVG
artifacts run in a locked-down frame with no network access, shown only inside Kaiju; download one
to keep a copy.

**Branch.** One line of a conversation after an edit or regenerate. See
[Sharing, forks and the conversation tree](chat/sharing-and-branches.md).

**Canvas.** The centre column, between the Workspace Rail and the conversation, with tabs for
files, artifacts and apps. It shows when something is open in it.

**Attached folder.** A [shared folder](files/workspaces-and-projects.md#attach-a-shared-folder) the
agent can read in a conversation, because it is attached to that conversation or to its project. One
attached to new conversations is in every conversation started afterwards.

**Checkout.** Your writable copy of a project that reviews changes, from **Check out to edit** until
you commit or discard.

**Commit.** A saved version of the files of a project that reviews changes, with a message and an
author.

**Connector.** A link to another system through MCP that gives the agent tools. The built-in
**Kaiju** connector is Kaiju's own: the guide for every agent, and admin tools where admins turn
them on. See [Admin from a conversation](admin/admin-from-a-conversation.md).

**Contributor.** A team role between member and team admin: builds agents, publishes skills,
creates projects.

**Egress.** The agent's internet access, through Kaiju's egress proxy. The **egress ceiling** is the
site's list of allowed sites. See [Internet access](internet-and-approvals/internet-access.md).

**Fork.** A new thread copied from another up to a point.

**Git connection.** A Workspace's link to one organization on a git host, set up by a Workspace
admin with a GitHub App or an access token. The credential stays on the server. See
[Git organizations](admin/git-organizations.md).

**Identity provider.** Your organization's sign-in service (for example Microsoft Entra ID) that
Kaiju trusts for single sign-on.

**Kernel.** The live Python process in your sandbox that runs notebooks and `.py` files. See
[Notebooks and Python](files/notebooks.md).

**Linked sign-in.** An identity provider account joined to a Kaiju account, so either signs you
in. Linking needs your Kaiju password or passkey, or an administrator's **expected link**. See
[Signing in with your organization](getting-started/single-sign-on.md).

**Managed member.** A team membership an access mapping made; it shows "Managed by _provider_"
and changes only at the provider until a team admin uses **Take over**.

**Memory.** What the agent knows between conversations, on the **My memory** page: **Memories**
(short statements you keep, **Only in this workspace** or in **All my workspaces**) and **Notes** (files the
agent writes, yours and a project's). See [Memory](memory.md).

**Memory steward.** A grant on top of any role, not a role: a **workspace** memory steward
(given by a team admin on **Members and roles**) curates the workspace's shared memories with the
team admins; a **Site** memory steward (given by a site admin in **Site roles**) curates Site
memory and accepts or dismisses the proposals team admins send to the Site. Anyone can propose
something they said to the Site, but only a team admin's confirmation sends it there; workspace
stewards endorse. Only site admins set Policy. See
[Team admin overview](admin/team-admin.md#team).

**Model.** The AI model that writes the answers. See [Models and thinking levels](models.md).

**My files.** Your private files in the workspace, mounted at `/workspace` in your sandbox; the
concept is called your **scratchspace**.

**Project.** A shared, versioned set of files, instructions, memory and conversations, with owners,
editors and readers. See [Workspaces, My files and projects](files/workspaces-and-projects.md).

**Pending deletion.** A workspace whose deletion a site admin approved: read-only for 30 days, with
notices to every member, then deleted unless a site admin cancels. See
[Retention and deletion](reference/retention-and-deletion.md#when-a-workspace-is-deleted).

**New, Updated.** The marks on files that others added or changed since you last opened a shared folder.
Only you see yours. See [New and updated files](files/workspaces-and-projects.md#new-and-updated-files).

**Proposal.** A change the agent suggests to a file; nothing is written until you accept it. See
[Editing files](files/file-editor.md).

**Repo.** A project whose record is a repository in a git organization the Workspace is connected
to (GitHub, Gitea or Forgejo). It shows a git icon in the Workspace Rail. See
[Repos](files/workspaces-and-projects.md#repos) and
[Git organizations](admin/git-organizations.md).

**Review changes.** How a project saves files when editors check it out, change files on their own and
commit: the way of Repos and of projects made before **Save directly**. See
[Review changes](files/workspaces-and-projects.md#review-changes).

**Roster.** The list of agents a team or the whole site can run.

**Run.** One turn of the agent's work, from your message to the end of its answer.

**Sandbox.** The isolated, private machine where your agent works. One per person per workspace;
it sleeps when idle.

**Schedule.** A prompt sent to an agent at set times.

**Save directly.** How new projects and all shared folders save files: each save is at once a version
for everyone, without a checkout. See [Save directly](files/workspaces-and-projects.md#save-directly).

**SCIM.** The standard an identity provider uses to create, update and deactivate Kaiju accounts
on its own. A **SCIM token** (created in the Site console, shown once) lets one provider do this.

**Set by the Site.** The label on a Site memory (knowledge the Site gives every workspace's agents)
wherever you see one outside the site console. It never says which workspace the memory came
from. See [Memory](memory.md#site-memories-outside-the-site-console).

**Shared folder.** Files the whole workspace uses, versioned and saved at once, without
conversations or instructions of their own. Make one from a My files folder (**Share with
workspace…**), from a project's files (**Copy to a new shared folder…**) or empty. See
[Shared folders](files/workspaces-and-projects.md#shared-folders).

**Single sign-on (SSO).** Signing in to Kaiju with your organization's account instead of a Kaiju
password. See [Signing in with your organization](getting-started/single-sign-on.md).

**Site.** The whole Kaiju installation of your organization, run by site admins.

**Skill.** Packaged know-how an agent can load: `SKILL.md` plus files. See [Skills](agents/skills.md).

**Team.** The people of a workspace and their roles. Workspace and team are the same thing seen
from two sides.

**Workspace deletion approval.** The Site setting that decides who may delete a workspace: two
site admins (one asks, a second approves) or the Site owner only. See
[Deleting a workspace](admin/site-admin.md#deleting-a-workspace).

**Thinking level.** How much the model reasons before answering: off, low, medium or high.

**Thread.** A conversation, with all its branches.

**Version.** The files of a shared folder or a project as one save left them, listed in its **History**
with who saved it. Where changes are reviewed it is called a commit. A text file in My files has
[versions of its own](files/file-editor.md#history-compare-and-restore), which only you see.

**Workspace.** Where a team works: its people, conversations, projects, agents and settings. You
can belong to several and switch between them.

**Workspace Rail.** The left-hand column with the Workspace switcher and your role, New
conversation, the Threads panel and its sections: Projects, My Files, Memory and one per picker
app. See [The Workspace Rail](getting-started/layout.md#the-workspace-rail).

## For agents

An AI agent working inside Kaiju should read [Concepts for agents](for-agents/concepts.md), which
maps these words to tools and paths.
