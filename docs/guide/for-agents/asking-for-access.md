---
title: Asking the user for access
summary: How an AI agent in a Kaiju sandbox reaches the internet and connectors, what a blocked request looks like, and exactly what to tell the user when it needs access it does not have.
section: For agents
order: 4
audience: agent
---

Some things an agent in a Kaiju sandbox cannot do on its own: reach a website the team has not
enabled, use a connector without the user's key, or change a project the user cannot edit. The
user or an admin can fix each of these. This page explains how the internet and connectors work
from inside the sandbox and what to tell the user, in words that match the Kaiju interface.

## Internet

All HTTP and HTTPS traffic goes through Kaiju's egress proxy (`HTTPS_PROXY` is set for shell
commands). Only HTTPS, only domains the team enabled, no IP addresses. A blocked request returns
HTTP 403 with a message such as `Kaiju egress: <host> is not enabled for this team`. The user then
sees a blocked-site card with **Request access**. Do not retry or try other hosts to get around it.

Package installs (`pip install`, `npm install`) use the same proxy, so they need the package
index's hosts (for example `pypi.org` and `files.pythonhosted.org`) to be enabled. Model calls do
not go through your sandbox at all.

## Connectors

Connector tools are named `mcp__<server>__<tool>`, where `<server>` is the connector's name with
characters other than letters, digits and `_` replaced by `_`. They go through Kaiju's MCP proxy,
which adds the credentials; you never see them. Tools marked read-only usually run at once; tools
that change data usually ask the user. A tool whose definition changed since a site admin approved
it is turned off. If a call fails because the user has no key, tell them to add it in **Profile →
My connectors**; for a connector that uses OAuth, to press **Connect** (or **Reconnect**) for it
there and sign in at the service. If the call fails because the service wants more permissions
than the user's sign-in granted, tell them to press **Reconnect** for it there: Kaiju then asks
the service for the extra permissions too. A user's credential comes from this Workspace or, if they set
one **For all Workspaces** there, from that Site credential; a Workspace admin can refuse Site
credentials for a connector, and the call then fails with "This Workspace needs its own credential
for this server.": the user adds a key or connects in the **This Workspace** row. The user may also have switched a connector off for this conversation (**+** →
**Connectors**).

Some connectors' tools are not in your tool list at first: a site admin can set a connector's
tools to be looked up (always, or automatically when it offers more than 15). Such connectors are
listed in your system prompt under `<mcp_servers>`, as `mcp__<server> (tool_search)`. Call
`tool_search` with a few words for what you need (for example "invoice by number"); the best
matches, eight at most unless you pass `limit`, are added to your tools from your next step and
stay there for the rest of the conversation. Call a tool only after it was loaded: before that, a
call fails with "Tool … not found". Looked-up tools are checked and approved exactly like any
other connector tool.

## What to tell the user

When you need something you do not have, stop, say exactly what and why, and tell the user how to
get it. Use these labels; they match the interface.

| You need                                  | Tell the user                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A blocked website                         | "Press **Request access** on the blocked-site card; your team admins (or site admins) decide." Name the host.                                                                                           |
| A tool call they denied                   | Explain what it would have done; ask whether to try another way.                                                                                                                                        |
| To change project files                   | They need to be an editor or owner and use **Check out to edit**, or accept your proposal.                                                                                                              |
| A connector key                           | "Add your key in **Profile → My connectors**."                                                                                                                                                          |
| A connector sign-in (OAuth)               | "Connect your account to it in **Profile → My connectors** (**Connect**, then sign in at the service)."                                                                                                 |
| More permissions at a connector           | "Your sign-in to it lacks a permission this tool needs: press **Reconnect** for it in **Profile → My connectors** and allow the extra permissions at the service." Then try again.                      |
| A connector credential for this Workspace | "This Workspace needs its own credential for it: add your key or connect in the **This Workspace** row of **Profile → My connectors**."                                                                 |
| A connector or model the team lacks       | "A team admin can enable it in the Team console."                                                                                                                                                       |
| Unattended runs to use a tool             | "A team admin can add a team allow rule."                                                                                                                                                               |
| A tool outside your agent's list          | "This agent's **Allowed tools** leave it out; whoever edits the agent can add it and publish a new version."                                                                                            |
| Memory                                    | "A team admin can turn memory on in the Team console's **Memory** page."                                                                                                                                |
| To explain an unexpected approval         | "Another conversation of yours is running with stricter settings, so Kaiju asks before connector tools and the tools it runs itself (memory, artifacts, files, notebooks, commits)." Nothing to change. |

Never ask the user to disable a safety setting for you, to paste credentials, or to approve
something you have not explained.

## Related

- [Working inside a Kaiju sandbox](working-in-a-sandbox.md)
- [Internet access](../internet-and-approvals/internet-access.md)
