---
title: Connectors and apps
summary: How MCP connectors give the agent tools, how to connect your own account (OAuth) or add your own key for a connector (once for all your Workspaces or for one Workspace), turn connectors on or off per conversation, let the agent read a connector's resources, and use app cards in answers.
section: Connectors and apps
order: 1
audience: member
---

Connectors link Kaiju to other systems (a ticket tracker, a data platform, an internal API) through
the Model Context Protocol (MCP). Each connector gives the agent a set of tools. Some connectors
also bring apps: small interactive views that appear in the conversation. This page explains how to
use both.

## Where connectors come from

A site admin registers a connector in the **Connector registry**. Team admins then enable it for
the team in the team console's **Connectors** page and choose which of its tools the team may use:
**Read-only tools**, **All tools** or **Chosen tools**. You see the connectors your team enables.
That page lists each connector's tools under **Read only** and **Write**; a tool that opens an app
card is marked **MCP-UI**.

The agent never holds the connector's credentials. Its calls go through Kaiju's MCP proxy, which
adds the credential on the way out, checks the call against your team's rules and records it.

## The built-in Kaiju connector

Every site has one connector it did not have to register: **Kaiju**, Kaiju's own. It needs no key
and no internet access, and it cannot be turned off for a conversation. Its docs tools let any
agent read this guide, so you can ask "How do I…" anywhere. Where a site admin and your team admin
turned them on, its admin tools let the agent read or change Kaiju settings as you, within your own
permissions, and every change asks you first with an **Admin change** card. In the composer,
**+** → **Connectors** lists it first, with "Docs always on" and which admin tools you have. In
the agent creator you can name **kaiju** among an agent's connectors to give it the admin tools.
See [Admin from a conversation](admin/admin-from-a-conversation.md).

## Connect your account or add your own key

Some connectors act as you, with your own account. Open **Profile → My connectors**
(`/me/connectors`). **Connectors (N)** lists every connector your workspace enabled that needs
something from you, even one that has no tools yet, with the state of your credential in two
columns, **For all Workspaces** and **This Workspace**: **Key set**, **Signed in**, **Sign-in
needed** (a sign-in that expired) or **Not set**. Under **This Workspace** a short line says when
your credential for all Workspaces is what runs here use. A connector whose key your organization
provides says **Provided by your organization** (or **Not set by your organization yet**) instead.

Press a connector's name to open its key and sign-in forms in a side panel from the right. The
panel says what each change did; **Escape** or **Close** closes it and puts you back on the name.

### For all Workspaces or for this Workspace

In its panel, each connector that needs your own key or sign-in has two parts:

- **For all Workspaces**: your Site credential. Set it once and it is used in every Workspace
  that enables the connector, unless that Workspace has its own credential for you.
- **This Workspace**: a credential for the Workspace you are in only.

A line in the **This Workspace** row says which one your runs here use:

- "Using your Site credential." You have no credential for this Workspace, so your Site
  credential is used.
- "Your Workspace credential is used here (it overrides your Site credential)." A Workspace
  credential always wins in its Workspace.
- "This Workspace needs its own credential." A Workspace admin turned off **Members may use their
  Site credential** for this connector, so your Site credential is not used here: add a key or
  connect in the **This Workspace** row.

**Use this for all Workspaces** appears next to a credential you already have in this Workspace
while you have no Site credential. For an API key it copies the key to Site level (Kaiju encrypts
it again; nothing is copied without you pressing it), then asks **Remove the copy in this
Workspace?** Choose **Remove copy** to use your Site credential here too, or **Keep it**: the
Workspace copy then goes on being used here. For an OAuth sign-in it first asks **Move your
sign-in to all Workspaces?**: choose **Move it** and the sign-in is used in all your Workspaces and
removed from this one ("Moved to all Workspaces."). If the service then asks you to sign in again,
do it once.

Only you can see or use your Site credentials: not other members, not Workspace admins, not site
admins. Setting, replacing and removing one is recorded in the site's audit log
(`mcp.site_credential.added`, `mcp.site_credential.replaced`, `mcp.site_credential.removed`),
never with the key; each use is recorded in the using Workspace's **Audit** with which credential
it used. A connector whose key your organization provides has no **For all Workspaces** part.

### Connectors that use OAuth

A connector that uses OAuth asks you to sign in at the service with your own account; there is no
key to copy.

- **For all Workspaces** shows **Not signed in**, **Signed in** (with when you first signed in) or
  **Sign-in expired, sign in again**. Press **Sign in** (or **Sign in again**); **Remove** deletes
  that sign-in for every Workspace that used it. If the service ends it for good, every Workspace
  shows the connector as not connected and you sign in once again.
- **This Workspace** shows **Not connected**, **Connected** (with when you first connected) or
  **Sign-in expired, reconnect**, with **Connect**, **Reconnect** and **Disconnect**.

Both sign in the same way:

1. Press **Sign in** or **Connect**. Kaiju sends you to the service's own sign-in page.
2. Sign in there and allow access.
3. The service sends you back to **My connectors**, which says "Connected your account to
   _connector_." If it did not work, it says why ("The sign-in was cancelled or refused at the
   service.", "Could not reach the connector's authorization server. Try again later.", ...).
   Press the button again to try again. If you switched workspace in another tab meanwhile, or took
   longer than 10 minutes, it says so; if you were signed out, you land on the sign-in page.

**Reconnect** signs in again (for example with another account). **Disconnect** deletes your
sign-in for that connector in this workspace (audited as `mcp.grant.removed`); your runs here can't
use the connector until you connect again, unless your sign-in for all Workspaces applies. Disconnecting does not sign you out at the service itself:
to revoke Kaiju's access there too, use the service's own account settings.

Kaiju keeps the sign-in on the server, encrypted, and uses it only for your runs: the browser and
your agent never see it. It renews the sign-in by itself when it runs out, and also when the
connector's server turns it down before then (the call is then tried once more), so the card
stays **Connected** (or **Signed in**) while Kaiju can renew it. **Sign-in expired, reconnect** appears only for a
sign-in Kaiju cannot renew (the service gave no renewal token and the sign-in ran out); press
**Reconnect**. If the service ends a sign-in for good, Kaiju deletes it and the card shows **Not
connected** again. Starting a connection is limited to 30 tries in 10
minutes per person ("Too many connection attempts. Try again in a few minutes.").

#### When a tool needs more permissions

A service may refuse a tool call because your sign-in did not grant a permission that tool needs
(for example, you allowed reading but the tool writes). The agent then tells you to reconnect, and
the connector's row shows **More permissions needed** and its card says "A tool needed permissions this sign-in does not
have. Sign in again to grant them." Press **Reconnect** (or **Sign in again**): Kaiju asks the
service for the permissions you already granted plus the ones the tool needed, so you keep what
you had. Allow them at the service, then ask the agent to try again. The note goes away once you
have signed in again.

#### When the service moves its sign-in

Each sign-in belongs to the sign-in server (the authorization server) that issued it. If a
connector's service moves to another sign-in server, Kaiju does not send your old sign-in there:
the next time it would renew it, Kaiju deletes it (audited as `mcp.grant.refresh_failed` or
`mcp.site_credential.removed`, reason `issuer_changed`) and the card shows **Not connected**.
Connect again; your earlier permissions are not carried over to the new server.

### Connectors that need an API key

- **For all Workspaces** shows **No key set**; paste your key in **API key for all Workspaces**
  and press **Set key**. **Replace key** and **Remove key** in that row change or delete it for
  every Workspace that uses it.
- **This Workspace** shows **No key added**; press **Add key**, paste your **API key** and save.
  **Replace key** and **Remove key** change or delete it in this Workspace only.
- Kaiju stores each key encrypted, uses it only for your runs and never shows it again (only its
  last characters, "Key ending …").
- "Provided by your organization: you need no key of your own." means a site-wide key is used.

Until a key applies, your runs cannot use that connector. An app that is missing only your key
shows **Add your key**, linking to this page.

### Who keeps your sign-ins and keys

Your Workspace keys (and sign-ins for connectors that use OAuth) belong to one workspace. When
you are removed from a workspace, your account is deactivated, or your identity provider removes
your access, Kaiju deletes them for that workspace (each deletion is in the workspace's **Audit**
as `mcp.grant.removed`). If you are added back, add your keys and sign in again.

Your Site credentials stay when you leave or are removed from a Workspace: they simply stop
applying there. Kaiju deletes them when your account is deactivated or deleted, or when you remove
them. The same happens
when a site admin changes a connector's server address or how it signs in (for Site credentials
too): add your key or sign in again. A sign-in you finish after the connector's address changed is refused (**Connect**
again).

## Git organizations

The same page lists the git organizations your workspace is connected to (**Git organizations**):
the host (GitHub, GitHub Enterprise Server, Gitea or Forgejo), the organization, the access level
(**Read**, **Read and write**, or **Not in use**) and whether the connection works. Workspace admins
set them up; there is nothing for you to do and no credential to add, and the credential never
enters your sandbox. With **Read** your sandbox can fetch (clone and pull) there; with **Read and
write** it can also push, if your role is Contributor or above (and, for a Repo, you are an editor
or owner of its project).

Agents also get **git host tools** for these organizations from Kaiju's built-in **git** connector
(listed under **+** → **Connectors**, always on, apart from the Kaiju connector), run by Kaiju's
server: reading
repositories, branches, files, pull requests and issues (at **Read**), and creating branches,
repositories, pull requests, issues and comments (at **Read and write**, with the same role rules as
pushing). Reading a Repo follows its project's read rule (today every member may read every project). Creating a repository, opening a pull request, commenting and creating an issue ask you
first; see [Git changes](internet-and-approvals/approvals.md#git-changes). The full list is in
[Working with git repositories](for-agents/working-with-git.md). See also
[Git organizations](admin/git-organizations.md).

## Turn connectors on or off for a conversation

In the composer, **+** → **Connectors** lists your connectors in this workspace. Each working one
has a checkbox for this conversation only (on by default). In a conversation not started yet, the
choice applies once you send the first message. A connector that is not working shows a red cross
and the reason, with a link to fix it where there is one: "Connect your account to this server."
and "Your sign-in to this server expired. Connect again." link to **My connectors**, and so does
"This Workspace needs its own credential for this server." (the Workspace does not accept your
Site credential for it). A connector
that has no tools your workspace may use yet is not listed there at all (there is nothing to turn
on); connect it from **My connectors** in the meantime.

When an agent names a connector you cannot use in the conversation (not on in this Workspace, or
not connected yet), its reply says so in a note, "Some of the agent's tools were left out of this
run:", with the reason. The note lists each connector once per conversation, not on every reply;
it lists it again only when the reason changes or after a reply that could use it (see
[Why isn't my skill showing up?](agents/skills.md#why-isnt-my-skill-showing-up)).

## Connector tool calls and approvals

Connector tools are marked by the system that provides them as reading or changing data. By
default Kaiju asks you before a connector tool that changes something runs; read-only tools run
without asking. Your team's rules can ask more often, and a tool whose definition changed since a
site admin approved it is turned off until it is approved again. See
[Approvals](internet-and-approvals/approvals.md).

### Progress and Stop

While a connector tool runs, its card shows the progress the connector's server reports, if it
reports any: its own message and, when it says how much there is to do, a bar such as "3 of 10".
The card shows the newest report a few times a second at most. Servers that report nothing show
only the running timer.

**Stop** also stops a connector tool call that is still running: Kaiju tells the connector's
server to cancel it, so a long search or export does not keep running there after the
conversation stopped. The same happens when a call takes longer than Kaiju waits for it. Whether
the service undoes work it already did is up to the service: a tool that changes data may have
made part of its change before it was cancelled.

### When a connector asks you for input

Some connectors ask you something in the middle of a tool call: to confirm an action, to fill in
a few details, or to finish a step on a page of their own (signing a form, paying, choosing an
account). Kaiju shows the question on the tool call's card in the conversation, like an approval,
and the run waits for your answer. The agent never sees the question or your answer: only the
tool's final result.
(Questions the agent itself asks you are a different card: see
[Answering the agent's questions](chat/answering-agent-questions.md).)

- **A form.** The card shows the connector's name, its message as the connector wrote it, and the
  fields it asks for (required ones are marked). A single choice with up to five options shows
  radio buttons (an optional one also has **No answer**); a longer list is a dropdown. **Accept** sends your answers, **Decline** says no,
  and **Cancel** dismisses the question; the connector decides what to do with a decline or
  cancel, usually ending the call. A question with no fields is a plain confirmation.
- **A page to open.** The card shows the page's full domain and **Open in a new tab**. Kaiju never
  opens the page for you and never sends it anything of your Kaiju sign-in. Finish there, then
  choose **I finished** on the card (or **Decline** or **Cancel**). Kaiju offers only https pages on
  the connector's own domain, or on sites a site admin allowed for that connector; it declines any
  other page itself.
- **Passwords and keys are never asked for in a form.** A form with a field that looks like a
  password, token, API key or other secret is declined by Kaiju without showing it, and the card
  says so: a connector should use its own sign-in (**My connectors**) or ask on a page of its own.
- **Time limit.** A question waits 10 minutes by default (a site admin can set 1 to 30 minutes in
  System settings), or less when the tool call itself has less time left. When nobody answers in
  time, Kaiju declines it and the card says "no answer within the time limit". Stopping the run
  cancels a waiting question. If the connection that was holding the tool call is lost, Kaiju
  cancels the question within a minute and the card says it was cancelled.
- **Runs nobody is watching.** In scheduled runs, runs in **Auto** approval mode and skill evals,
  Kaiju answers for you: it declines, except that a plain confirmation (no fields) is accepted when
  one of your remembered approvals or a team allow rule already allowed that tool. Either way you
  get a notification naming the connector, the tool and the answer, and a declined question is
  listed with the scheduled run's skipped actions.
- **Only you answer.** Only the person whose run it is can answer; others who can see a shared
  conversation see the card without its buttons.
- **What is recorded.** The audit log records that a question was answered, how (accepted,
  declined, cancelled) and by whom or which rule, never the question's text or your answers. Kaiju
  keeps your answers only until it has passed them to the connector.

A site admin can stop a connector from asking members anything (**Let this connector ask members
for input**, on by default). Kaiju supports this for connector servers that speak the 2026-07-28
version of MCP; older servers cannot ask.

### Long-running tasks

Some connectors answer a tool call that takes a long time (a build, a large export, a report)
with a **task** instead of waiting: the work goes on at the service, and the conversation does
not have to stay open for it. When that happens:

- The agent ends its turn, and the tool card says the call is running as a long task, with the
  status line the connector gives (for example "Building 2 of 3").
- Kaiju checks on the task in the background, as often as the connector asks within Kaiju's
  limits (every 2 to 60 seconds). Nothing in your sandbox keeps running meanwhile, and you can
  close the conversation or send other messages.
- When the task finishes, Kaiju posts its result into the conversation, shown as **Connector task
  finished**, and the agent continues from it in a new turn. That turn counts towards your budget
  like any other.
- If the task fails, or is not finished within the time the connector keeps it (at most 24
  hours), the card says so, nothing is posted, and the agent does not continue. Kaiju also sends
  you a notification in the bell, "<Connector> task failed: <short reason>" or "<Connector> task
  expired", once per task, with **Open conversation** to jump to the thread. It names no result
  content.
- **Stop task** on the card, **Stop** while the agent is still in that turn, or deleting the
  conversation asks the connector to cancel the task. As with Stop above, the service may already
  have done part of the work.

A task that is waiting for input the connector asked for shows as waiting for input; Kaiju
cannot answer a background task's requests yet (it answers them while a call is still running;
see [When a connector asks you for input](#when-a-connector-asks-you-for-input)). Only connectors that speak MCP's 2026-07-28 version with its
Tasks extension start tasks; other connectors' long calls run as before, up to Kaiju's time limit.

## Skills from connectors

Some connectors also ship skills: instructions their authors wrote so the agent uses the
connector's tools well (for example "how to build a report with our API"). A site admin reviews
each one before anybody gets it: Kaiju fetches its files once, checks them against what the
connector listed, scans them like any skill and keeps its own copy. Approved skills appear in the
Skill Catalog as skills from their connector, named _connector_-_skill_ (shown as _Connector_ ·
_skill_), with a description that starts "From the _Connector_ connector (third-party)". They are
instructions only: a connector skill grants no permissions, and its tool calls are decided like
any other. When the connector changes a skill, the approved version keeps working until a site
admin approves the change.

Approved skills come with their connector: every Workspace that has the connector on gets them,
**On by default**, and a Workspace that turns the connector on later gets them at once (a new
Workspace too). Turning the connector off in a Workspace, or a site admin removing the connector,
removes them; removing the connector also archives its skills in the Catalog. A skill the
connector stops listing leaves every Workspace and comes back if the connector lists it again.
Nobody installs a connector skill by hand, and a Workspace admin can only turn one off for their
Workspace (see [Team admin](admin/team-admin.md#skills-from-connectors)). When turning a connector
on, the Workspace's connector page says how many skills it also adds.

A connector skill loads only in runs where you can use its connector: it is on in the Workspace,
you have not turned it off in the conversation, and you have the sign-in or key it needs (or the
site or Workspace provides one). Otherwise **+** → **Skills** shows the skill greyed with "needs
the _Connector_ connector". An answer that used one says so: **Used skill: _Connector_ · _skill_**.

**In the Catalog.** A connector skill shows a **From connector** _name_ badge. The Catalog's
**From connector** filter narrows the list to the skills of one connector. A connector skill has
no **Install** button: it belongs to its connector and comes with it. Its page shows the
connector, the skill's address on the connector (its upstream) and its versions. Site admins also
see how many Workspaces turned it off, with their names (see
[Site admin](admin/site-admin.md#models-and-connectors)).

**Copy to Workbench.** Workspace admins and Site admins see **Copy to Workbench** on a connector
skill's page. It makes a private draft from the version a site admin approved, under the skill's
own name, to edit and save as a Workspace or personal skill of your own. The draft remembers where
it came from (the connector, the skill and the approved version) and never updates from the
connector: later changes by the connector, and a site admin's later approvals, do not reach it.
Kaiju records each copy in the audit log.

**Scanner updates.** When Kaiju's skill scanner learns new rules it scans approved connector
skills again, like the other Catalog skills. A version that now fails the scan is suspended: runs
leave it out until a site admin decides again.

## Connector resources

Many connectors also publish resources: documents, schemas, table descriptions, datasets and files,
each at its own address (a URI, such as `db://tables/orders`). Where resources are on, the agent
can list a connector's resources and read the ones it needs as material for its answer, the same
way it calls a read-only tool.

- **Who turns them on.** A site admin lets agents read a connector's resources with **Let agents
  read its resources** (off by default) and approves its resource templates, the address patterns
  that tell an agent which addresses exist (see
  [Site admin](admin/site-admin.md#models-and-connectors)). Every Workspace that enabled the
  connector then gets them, unless a Workspace admin turns **Agents may read its resources** off
  there (see [Team admin](admin/team-admin.md)). The connector's tool exposure does not matter:
  reads only look, they never change anything.
- **Your access, nothing more.** Each listing and read goes through Kaiju's MCP proxy with your own
  sign-in or key for the connector (or the one your organization provides), so the agent sees only
  what that sign-in or key may see in the service; the connector's server decides. Kaiju checks every
  listing and read like a tool call: they run without asking unless your team has a rule that
  asks. Turn the connector off for a conversation (**+** → **Connectors**) and its resources are
  off there too.
- **Which addresses.** The agent may read any address the connector's server offers, except
  `ui://` ones: those are the templates of the connector's apps, which Kaiju only shows as app
  cards (below). Kaiju also refuses empty or malformed addresses and addresses longer than 2 KB,
  and it never opens an address itself: it is only ever sent to that connector's own server.
- **How much the agent gets.** One read passes on at most 4 MiB, unless a site admin set another
  limit (from 1 MiB up to the site's ceiling, 16 MiB unless your operator changed it). A larger
  resource gives the agent an error instead of its content: "This resource is larger than Kaiju
  passes on". Of a long text (over about 20 KB) the model sees the start and the end, with the
  middle cut, and the full text is saved in the sandbox, where the agent can open it. An image
  reaches the model as an image when the conversation's model accepts images (a site admin sets
  this per model); for a text-only model the image is saved as a file in the sandbox instead, and
  the model is told where. Other binary content (a spreadsheet, an archive) is saved as a
  file in the sandbox that the agent can work on or copy into **My files**.
- **Always fresh, never kept.** Kaiju caches nothing: each read asks the connector's server again
  and gets what it has now. Kaiju keeps no copy of a resource beyond what the agent got in the
  conversation, which follows the conversation's retention and deletion; the audit log records
  only a hash of each address, never the address or the content.
- **No live updates.** Kaiju does not subscribe to changes: when a resource changes, nothing tells
  the agent, which sees the change only when it reads the resource again.
- **Listings across connectors are capped.** When the agent lists the resources of every
  connector at once, it gets at most 1000 entries per connector, with a note naming each connector
  that has more; it can then page through that one connector on its own.

In the conversation, each read or listing is a tool card that says what the agent did: **Read**
_name_ from _connector_, **Listed resources** of _connector_ or **Listed resource templates** of
_connector_; see
[Writing messages](chat/composer.md#working-with-an-answer).

## Connector prompts

A connector can also offer prompts: ready-made messages with a few fields to fill in. Kaiju
offers one only after a site admin approved it and your workspace admin turned it on; you then
find it in the composer's **/** menu as `/<connector>-<prompt>`. Kaiju fetches its text with your
own credential and puts it in your message box for you to read and send yourself; see
[Writing messages](chat/composer.md#connector-prompts). When the server changes a prompt, it stops
being offered until a site admin approves it again. Agents never call prompts.

## Apps in answers

Some connector tools return an app: an interactive card (a table explorer, a picker, a chart)
rendered right in the answer. Apps run in a locked-down frame and can only talk to Kaiju, which
checks every call they make like any other tool call.

- **Show response.** When an answer includes an app, Kaiju shows only the app card. Everything else
  in that answer (the text, reasoning steps, other tool cards, the "Used skill" line) is behind a
  collapsed **Show response** toggle under the card; open it to read it in its original order.
  Approval cards, problems and blocked-site cards are never hidden. **Copy** still copies the
  answer's text.
- **Apps open when the agent calls their tool.** There is no menu to open an app card yourself:
  ask the agent for what you need (for example "open the lakehouse explorer") and it calls the
  tool that opens the app. Picker apps are the exception: each has its own section in the
  Workspace Rail.
  Older conversations may still show cards that say "You opened _app_ from _connector_".
- **Where it opens.** A site admin decides whether an app opens in the conversation, in the
  canvas or in the Workspace Rail as a picker. Each picker app gets its own section there, between
  **My Files** and **Agent Notes**, in the order the admin placed them, with its connector's icon (or a generic app
  icon): open the section (or use **Mod+Shift+X**,
  **Browse apps** or **Open** _app_ in the command palette) and the app loads; close it and the
  app unloads. Its header has **Reload** and, once the app has opened, **Open full**, which opens
  it in the canvas. A picker in the Workspace Rail fills in your message draft but never sends it
  for you. See [The Workspace Rail](getting-started/layout.md#sections).
- **Apps in the side column.** **Expand** on an app card moves the app into the canvas.
  While it is open there, its tool call in the conversation is a single line, with a small
  open-in-side icon at its end (screen readers hear "open in the side column"). Click the line to
  bring the app's tab to the front, showing the column if you hid it. The small arrow at the
  line's start (**Details**) shows the tool call's input and output under it. Close the tab and the app
  is back in the conversation, with **Expand** again. An app a site admin placed in the artifact
  column opens there by itself, and its tool call is the same single line.
- **Links from an app.** When you click a link in an app (an application in a picker, say), Kaiju
  opens it in a new tab. Links to sites a site admin allowed for that connector open at once; for
  any other site Kaiju asks first: "This app wants to open _host_. Open?". Choose **Open** to go
  there or **Cancel** to stay; the app is told you cancelled. **Open** becomes clickable half a
  second after the question appears, so a click meant for the app cannot open the link. An app can open a link only right
  after you click or press a key in it, and one link per click.
- **What an app may do.** An app may read through its connector's read-only tools. It may call a
  tool that changes something (a **Stop** button, say) only when a team admin allowed that app to
  call that tool on the team console's **Connectors** page; otherwise Kaiju refuses with "Your
  team admin has not allowed this app to call that tool. Ask them to allow it under Team console →
  Connectors." and nothing changes. Your team's and the site's deny and ask rules still apply: an
  app cannot ask you for an approval, so a tool that needs one is refused in the app. A good app
  asks you to confirm a destructive action in the app itself first.
- **Size.** In the conversation an app card starts 360 px tall and grows with its content up to
  720 px. In the canvas an app always fills the column's height and scrolls inside
  itself, following the column when you resize it.

Building an app for Kaiju? Templates may be up to 3 MiB; see
[Building MCP Apps for Kaiju](building-mcp-apps.md).

## Related

- [Building MCP Apps for Kaiju](building-mcp-apps.md)
- [Approvals](internet-and-approvals/approvals.md)
- [Team admin overview](admin/team-admin.md)
