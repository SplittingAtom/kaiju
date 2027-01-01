---
title: Site admin overview
summary: What site admins do and where each setting lives in the Site console (the home page's Needs your attention cards, active sessions per workspace with CPU, memory and node usage, the health and usage tiles with the system health summary, people, grants such as Site memory steward, teams, models and their token prices, connectors, egress ceiling, policy floor, Site memory and Policy with import and export, the Site proposals queue and the Workbench preview, appearance, legal holds including the Site-wide hold on Site memory, audit, break-glass for teams and for one person's portable memories, backups, and where Prometheus monitoring is set up).
section: Site admin
order: 1
audience: admin
---

Site admins run one Kaiju site for the whole organization: they invite people, create teams, connect
model providers and connectors, set the limits every team works within, and look after branding,
audit and backups. This page is a map of the **Site console** (`/admin/site`), opened from **Site
console** in the top bar.

## Needs your attention

The Site console's home page opens with **Needs your attention**: one card per queue waiting for
you, with the count, how long the oldest item has waited ("oldest 3 d ago") and a **Review** link
(or **Open**, for things to look at rather than decide) to the page that handles it. When nothing
waits it says **All clear**. The counts refresh every minute and when you come back to the tab;
the section links stay below. A card that says **Couldn't load this count** will try again at the
next refresh; the other cards are not affected.

| Card                                         | Opens                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------- |
| **Skill Registry submissions to review**     | Skill review (submitted and in review)                                    |
| **Skills from topic repos to approve**       | Skills Repos (new skills and updates from topic tags' repositories)       |
| **Site memory proposals**                    | Memory, **Proposals** tab                                                 |
| **Internet access requests**                 | Egress (requests outside the ceiling or to internal hosts)                |
| **Break-glass requests**                     | Break-glass (waiting for a second admin)                                  |
| **Portable memory break-glass requests**     | Portable memory access                                                    |
| **Legal holds to approve**                   | Legal hold (new holds and releases waiting for approval)                  |
| **Agents proposed for the roster**           | Agents, **Site** tab                                                      |
| **MCP App templates to approve**             | Connectors (templates changed upstream)                                   |
| **Connector skills to review**               | Connectors (new skills a connector ships, and changes of approved ones)   |
| **Connector prompts to review**              | Connectors (new prompts a connector offers, and changes of approved ones) |
| **Connector resource templates to review**   | Connectors (new resource templates, and changes of approved ones)         |
| **Connectors failing their check**           | Connectors (the last periodic check failed)                               |
| **Site budget past the warning**             | Usage and spend (past 80 % this month or day)                             |
| **Team namespaces that failed to reconcile** | No link: the server log names them; the age is when failures began        |
| **System health problems**                   | System health (the checks now at Problem; the age is the oldest)          |

Workspace deletion requests have no card here: every site admin gets an email for each one, and
you handle them in **Teams** (**Show** › **Deletion requested or pending**, then **Deletion** in
the workspace's row). See [Deleting a workspace](#deleting-a-workspace).

Site admins see every card. **System health problems** never sends email: the card and the
page are the only notice. A **Skill reviewer** sees only the Skill Registry card and a **Site
memory steward** only the Site memory proposals card; other users don't see the area. Each card
counts only what you can decide: your own break-glass and legal hold requests, your own Registry
submissions and Site proposals you made or confirmed are left out (they wait for another admin),
unless you are the only site admin and may approve them yourself.

## Site roles

There are three site roles: **Owner**, **Admin** and **User**. Owners and Admins are site admins and
can use every Site console page. Only the Owner grants or removes Admin and transfers ownership.
Site admins cannot read a team's conversations or files; when they must, they use break-glass
access, which is time-boxed, read-only, audited and shown to the team. Nobody but their owner can
read a person's portable preferences either; reading them needs its own break-glass grant on the
**Portable memory access** page (see below).

## Active sessions

The Site console's home page lists every workspace with its awake sandboxes, its active runs
(queued, running or waiting for approval) and the CPU and memory its sandboxes use against the
workspace quota; each name links to the workspace on the **Teams** page. Below it, a node summary
shows each cluster node's CPU and memory in use against what it can allocate. Only site admins see
it; it refreshes every 20 seconds while the page is open and pauses in a background tab. A
workspace's own list of sessions (who, which agent) is on its Team console home, for its team
admins. No conversation titles are shown anywhere.

The numbers come from the cluster's metrics API (metrics-server, included with k3s). When it is
missing or cannot be read, the page says **CPU and memory not available** with the reason, and the
counts still show. It is a deployment matter: the install guide's "Session metrics" section has
the check and the chart value (`sandbox.sessionMetrics.enabled`).

## Health and usage

Below the active sessions, the Site console's home page shows **Health and usage**: the same
tiles as a Team console home (conversations and runs, failed runs, tokens and spend against the
Site's monthly limit, approvals asked and answered, model provider errors), summed over every
workspace for the last 24 hours and the last 7 days. Two more tiles:

- **Top Workspaces (7 days)**: the five workspaces that spent most, and the five with the highest
  share of failed runs (only workspaces with at least five runs). Each name links to the workspace
  on the **Teams** page.
- **System health**: an overall status and one line per check, each **OK**, **Warning**,
  **Problem**, **Unknown** or **Not configured** with what was found:

  | Check                    | OK                                  | Warning                                              | Problem                                                                                                                                     |
  | ------------------------ | ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
  | **Nodes**                | Every node ready                    | A node under memory or process pressure, or cordoned | A node not ready, or low on disk (disk pressure)                                                                                            |
  | **Kaiju services**       | Every Kaiju service at its replicas | A service below its desired replicas                 | A service with no replica running                                                                                                           |
  | **Postgres**             | Reachable                           | Slow to answer (over a second)                       | Not reachable                                                                                                                               |
  | **Workspace namespaces** | No reconcile failure reported       | The last reconcile failed and none has run since     | A workspace namespace failed to reconcile                                                                                                   |
  | **Model providers**      | Answering                           | 10% or more of the last hour's calls failed          | Half the calls failed, or the model gateway cannot apply provider settings (Warning when it has not applied the latest ones for 10 minutes) |

  **Unknown** means Kaiju cannot see that part of the install (for example no Kubernetes access,
  or a chart from before this release). **Not configured** means the check is for a feature this
  install has not set up (for example no Prometheus URL, no mail server, no object storage, an
  external Postgres, or the Longhorn check turned off); the line says what is missing. The overall
  status is the worst line, leaving Not configured lines out, so an install without optional
  features can still be OK; Unknown ranks below Warning. The tile's **Details** link
  opens the [System health](system-health.md) page, with every check, its thresholds and what to do.

The tiles with a number lead with the same trends as on a Team console home (see
[Trends](team-admin.md#trends)): the total over 7 or 30 days, summed over every workspace, its
change against the period before, and a sparkline of the days. The **7d | 30d** switch above the
tiles is remembered for you and shared with the Team console homes.

Tool-call failures, median answer times and the most used skills are per workspace only (they
are on each Team console home). The tiles are for site admins (the System health tile for the
Owner and Admins who manage site settings), refresh every minute while the page is open, and a
tile that could not be loaded says so while the others show.

## Lists, panels and row actions

Pages that hold a list (invitations, teams, Admins, grants, custom domains, blocked hashes, topic
tags and more) show the list first. Its heading gives the number of items, for example
**Custom domains (3)**, and the **+** beside it opens the form for a new item in a panel that
slides in from the right (the button's tooltip names it, for example **Add a domain**). An empty
list says so and has the same button, with its label, under the message. The list stays visible
while the panel is open; **Escape** or **Close** closes it, and focus goes back to the button that
opened it. If you typed something you haven't saved, Kaiju asks **Discard your changes?** first
(**Keep editing** or **Discard and close**). Saving closes the panel and the page says what
changed; an error shows inside the panel, with what you typed kept.

Each row's actions are icons: hover or tab to one to see its name, which includes the item (for
example **Remove Ada**). Red icons remove, revoke or delete something and still ask before they
do. Where an item has more to show than its row, its name is a link that opens its details in the
panel, with an **Edit** (or **Rename**) button; the row's pencil icon goes straight to editing.

## People

- **Users**: everyone with a Kaiju account: site role, two-factor status, deactivate and reactivate.
  Deactivating keeps the person's memories that follow them across workspaces, so reactivating
  restores them unchanged. It deletes their connector keys in every workspace and their own
  credentials for all Workspaces (`mcp.site_credential.removed`): after reactivation they enter
  them again. On a deactivated account, **Purge memories** deletes those memories for
  good once you type the person's email address to confirm (refused while a legal hold covers the
  person or a Site-wide hold is in force; memories a run in a held workspace used stay; a very
  large purge reports how many are left: choose it again to continue). Every purge is in the
  site audit log (`retention.site_memory_purged`), also one that found nothing. Their own memories in each workspace go 30 days after deactivation,
  as when they leave a workspace. See [Memory](../memory.md#how-long-memories-are-kept).
  With single sign-on on, **Single sign-on** on a row shows the person's linked organization
  sign-ins (**Unlink**) and **Expect SSO link**: their next sign-in from the chosen provider links
  automatically when its verified address matches theirs and lies in one of the provider's
  verified domains (once, within 14 days). The Owner and Admins link only by signing in themselves.
  Sign-in protection notices at the top of **Users**: an account that had 10 failed password or
  authenticator-code attempts in 15 minutes (from any address, counted together) gets one attempt
  a minute until the 15 minutes are over, and shows **Sign-in slowed**. Kaiju never locks an
  account; passkeys and single sign-on still work. A password reset, or signing in with the
  password (and code) or through single sign-on, clears it; a passkey sign-in does not, since
  anyone holding a session could add a passkey. Each time an account starts being slowed down the audit log records
  `auth.sign_in.throttled` (once per 15 minutes, not per attempt; no email is sent). Addresses
  with no account are slowed down the same way, so the answer never tells whether an account
  exists. A second notice appears when, in the last day, sign-in or SCIM requests arrived without
  a client address Kaiju can trust: per-address limits are then shared by everyone. Fix the trusted
  proxies (`auth.trustedProxies` in the Helm values, `KAIJU_TRUSTED_PROXIES`) so they name the
  proxies in front of Kaiju; the server also warns in its log.
- **Single sign-on** and **SSO access mappings**: let people sign in with Microsoft Entra ID or
  another OpenID Connect provider, decide which app roles or groups give which team role,
  create SCIM tokens so the provider provisions and deactivates accounts, and **Require single
  sign-on** (password and passkey sign-in off). See
  [Single sign-on](single-sign-on.md).
- **Invitations**: **Open invitations** lists who was invited, by whom, when and until when.
  **Invite someone** (the **+**) asks for an **Email address**, then **Send invitation**. Each row
  has **Resend the invitation to** _email_ and **Revoke the invitation to** _email_ (asks first).
- **Site roles**: **Owner and Admins** lists who is Owner and who are Admins. The Owner adds an
  Admin with **Grant Admin** (the **+**: choose a **User**, then **Make Admin**) and removes one
  with the red **Revoke Admin from** _name_ icon; **Transfer ownership** stays at the bottom of
  the page. Two grants sit beside the roles, each a list of its own with a **+** (**Give Skill
  reviewer**, **Give Site memory steward**) and a red **Take** icon per person; Site admins give
  and take them (audited as `identity.site_grant.granted` and `.revoked`):
  - **Skill reviewers** review Skill Registry submissions.
  - **Site memory stewards** curate Site memory: they add, edit, archive and pin the facts and
    conventions every workspace sees, and accept or dismiss the proposals team admins send to
    the Site. They can't make an item Policy, change Policy or change memory switches, and the
    grant gives no other Site right (only the Site console's **Memory** page). Site admins can already do all of this, so only users are
    offered. **Take Site memory steward** ends it after a confirmation; what they saved stays.

## Teams and agents

- **Teams**: **Create a team** (the **+**) asks for the **Name**, the **Slug** (suggested from the
  name, fixed once created) and the **First team admin**. Each row has **Rename** (pencil icon),
  **Manage members** (people icon) and, for those the approval rule allows, the red **Delete
  workspace** icon (see [Deleting a workspace](#deleting-a-workspace) below). A team's name, or
  **Manage members**, opens its details in the side panel: slug, state, created, **Rename**, and
  its **Members** list: name, email, team role, how they joined (invitation, site admin, or
  "Managed by _provider_" for single sign-on) and whether the account is active. From there you
  can:
  - **Add existing users** (the **+** beside **Members**) without an invitation: search by name or email, tick one or several,
    choose a team role (Member, Contributor or Team admin) and **Add**. They are in the team at
    once and are told in Kaiju (and by email); a pending invitation of theirs to the team is
    withdrawn. Deactivated users and accounts whose email address isn't verified (for example a
    single sign-on account whose provider didn't vouch for the address) can't be added: invite
    those people instead.
  - Change a member's role in the **Team role** column (**Change the role of** _name_), or
    **Remove** a member (red icon), with the same rules and effects as the Team
    console: a team always keeps one active team admin; a removed member's schedules there pause,
    their sandbox is cleaned up and their shared threads go private.
  - **Take over** (icon) a membership the identity provider manages: it can't be changed or removed
    until you do, and the identity provider stops managing it from then on.

  You can't add yourself or change your own membership here: site admins reach team content only
  through break-glass. Site roles never change here. Every change is in the team's own audit log
  under your name, marked as made by a site admin, and the team's admins are told in Kaiju (and by
  email) each time.

- **Gallery agents**: the site's agents as tiles on the Agents page's Site tab, each with its runs,
  tokens, Workspaces and schedules across all Workspaces over the last 30 days: edit, set memory,
  compare with the repository, reset, evaluate, export, approve proposals, and **Adopt into the site** to
  turn a member's assigned agent into a site-owned gallery agent (see
  [Agents](../agents/agents.md#adopt-an-agent-into-a-roster)).
- **Agent safety check** (in **Settings**): **Minimum Orbit score to publish a widened agent**, 0
  to 100, default 80. An agent version that gets more tools, connectors, a looser approval mode or
  more memory than the version it replaces, or that reaches a team or the whole site, must score
  at least this in a fresh Orbit run, and so must the agent's shared cases; each change of the
  setting is recorded (`site.settings.updated`). Below it, Publish is refused with the failing
  cases. As a Site admin you also get **Publish anyway…** in **Publish…**: it publishes that one
  version with a reason (recorded as `agent.orbit.overridden`).
  On an install with no Orbit evaluator (the eval image is not configured), such a version is
  refused with "This site has no Orbit evaluator" and a Site admin may publish it anyway with a
  reason; text-only changes to a personal agent still publish as Not evaluated. A Workspace's own
  **Agent evaluation** applies on top. See
  [The Orbit safety check](../agents/agents.md#the-orbit-safety-check).
- **Agent builder**: there is no switch of its own. Members build agents with Kaiju under the
  usual rules for who may create and edit agents; the built-in **agent-creator** skill can be
  turned off like any skill, and every draft change, confirmed widening, publish and override is
  in the audit log (`agent.draft.*`, `agent.published`, `agent.orbit.overridden`).
- **Skills Repos**: where updates of Kaiju's own skills come from, and the git repositories of
  topic tags ([Topic tags from a git repository](#topic-tags-from-a-git-repository)). See
  [Updates of Kaiju's own skills](#updates-of-kaijus-own-skills).
- **Skill Registry**, **Skill reviews** and **Skill tags**: the registry's rules and judge, the
  review queue for submitted skills, and topic tags and site default skills. In **Skill tags**,
  **Add a topic tag** (the **+** by **Topic tags**) takes the **New topic tag**; each tag has
  **Rename** (pencil icon, then **Save name**) and **Retire** or **Restore**.

### The Skill Registry and its reviews

The Registry is not ready until you **Create the Registry team** on the **Skill Registry** page:
a team Kaiju makes for it (never an existing one), where reviewers' **Re-run evals** run under its
budget, policy and egress. You become its team admin and every Skill reviewer joins it. Kaiju also
enables two models there: the **Site judge**, and the **Default model** you type in the create
form, which becomes the team's default (left empty, the Site judge is the default). When you
change the Site judge later, Kaiju enables the new one in the Registry team too; it never turns a
model off there (its own Models page, in its team admin, does).

Re-runs run as a member of the Registry team, so another reviewer needs the **Skill reviewer**
grant (**Site roles**, under **Skill reviewers**), which adds them; a Site admin needs it too.

On a review, **Re-run evals** is off with the reason beside it when you can't start one: you are
not a member of the Registry team (Site admins get a link to **Skill reviewers**), the Registry
team has neither the suite's own model nor a default model enabled, the suite has judged cases
and the Site judge is not enabled there, there is no Registry team yet, or it is your own
submission. When the
server refuses **Claim**, **Acknowledge**, **Re-run evals** or a decision, the reason shows next
to that button and takes focus.

### Updates of Kaiju's own skills

Kaiju's own skills are site defaults. New versions come with a Kaiju upgrade and, in between, from a
git repository: the **Site Skills Repo**. **Skills Repos** shows it. It is
`https://github.com/SplittingAtom/KaijuSiteSkills.git` unless you change it.

Kaiju looks for new versions once a day, and when you press **Check now**. Looking changes nothing:
a skill is updated only when you press **Update**. Nothing about your site is sent to the
repository's host.

The first time, Kaiju may not be allowed to reach the host. The page then offers **Allow** _host_
**and check**, which adds the host to the **Egress ceiling**. Workspace admins can then enable that
host for their agents too.

The list shows each skill with its version **Here** and **In the repository**, what changed, and its
state:

| State                            | What it means                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Update available**             | The repository has a higher version. **Compare** shows the changed files, **Update** brings it in.                                                 |
| **New**                          | The site doesn't have the skill. **View files** shows it, **Add** brings it in as a site default.                                                  |
| **Up to date**                   | Nothing to do.                                                                                                                                     |
| **Edited here, newer available** | A Site admin edited the skill, so it stays as edited. Its page in **Skill tags** has **Compare** and **Reset to Kaiju**.                           |
| **Needs a newer Kaiju**          | The new version uses something your Kaiju doesn't have yet. Your version stays until you upgrade Kaiju.                                            |
| **Name taken**                   | Your catalog already has a skill with that name. It stays as it is, and nothing is taken from the repository.                                      |
| **Can't be used**                | The package breaks a rule, the scanner blocks it, or its files changed under the same version number. The repository has to be fixed; yours stays. |
| **Older than yours**             | The site has a higher version. Kaiju never moves a skill back.                                                                                     |
| **No longer in the repo**        | Your version keeps working. Retire it if you don't need it.                                                                                        |

**Update all** brings in everything marked **Update available** or **New**. Kaiju publishes exactly
the files the page showed: if the repository changed in between, it says so and you look again.
Workspaces that use the site default then get the new version, except where they opted out or
blocked the skill. A new major version (2.0.0 after 1.4.0) reaches no workspace until you press
**Move Default to major 2** in **Skill tags**.

Under **Settings** you can point the site at your own copy (an https address, a **Branch** and the
**Folder** that holds the skills), or clear **Look for skill updates in this repository** to turn it
off. A private repository needs a **Token** that may read it. The token is stored encrypted, never
shown again, and removed when you change the address. Skills are instructions and scripts that
agents follow, so use only a repository whose writers you trust.

### Topic tags from a git repository

A topic tag can get its skills from a git repository. The repository alone then decides which skills
have the tag: nobody can add or remove it by hand. Tags without a repository work as before. A tag's
repository has one direction; for the other one, see
[Back up a topic tag's skills](#back-up-a-topic-tags-skills).

1. In **Skills Repos**, press **Add a repository**, choose the **Topic tag**, leave **Direction** on
   **Get skills from the repo** and enter the address, **Branch** and **Folder**. A private repository needs a **Token** that may read it.
2. Kaiju reads the repository. The tag doesn't change yet: the page lists the skills that keep the tag
   and the skills that lose it because the repository doesn't have them.
3. Press **Let the repository decide…** and confirm. Skills that lose the tag stay in the catalog and
   keep working. If the repository or the tag changed since you looked, Kaiju asks you to look again.

A skill counts as being in the repository when it has the same name there. Kaiju's own skills and
skills from a connector are never taken over by a topic tag's repository.

When the catalog already has a skill with that name and it doesn't have the tag, the repository's one
is marked **Name taken**: the catalog's skill stays as it is and does not get the tag. To give one skill
several tags on the same site, add the other tags by hand in **Skill tags**. That works for every tag
that doesn't get its skills from a repository.

Every new skill and every update waits for your approval, and the console's home page says so under
**Needs your attention**. In **Skills Repos**, press **Review** beside the skill to see its files, what
changed since the catalog's version, the commit it is from and what the scanner flagged. Then:

- **Approve** publishes exactly those files in the catalog, with the tag. No workspace gets a new skill
  until it installs it. Workspaces that have the skill get an update by the update choice of their
  install: tracked installs take it, pinned ones stay.
- **Reject** leaves the catalog as it is. That version is not offered again; a later version is. You
  can still approve it from the list.

If the repository changed since you looked, Kaiju refuses and asks you to look again. A skill the
scanner blocks can't be approved.

Kaiju looks at the repository once a day, and when you press **Check now**. A skill that came from it
and is gone loses the tag and shows **No longer in the repo**, here and in **Skill tags**. It keeps
working wherever it is installed, and gets the tag back if it returns to the repository. A check that
can't read the repository changes nothing.

Under **Settings**, another address, branch or folder has to be confirmed again; until then the tag
is set by hand. **Remove** takes the repository off the tag: the skills keep the tag, and you set it by
hand again. Remove the repository before you retire the tag.

### Back up a topic tag's skills

The other direction: you set the tag by hand, and Kaiju pushes the skills that have it to a
repository. Use it to keep a set of skills in git, or to share it with another Kaiju.

1. In **Skills Repos**, press **Add a repository**, choose the **Topic tag**, and under **Direction**
   choose **Back up to the repo**.
2. Enter the address, **Branch** and a **Token** that may write to the repository, and press **Add and
   back up**. Use a repository for this only, best a new and empty one.

Only approved skills of the catalog are pushed. A skill you give the tag goes in with its current
version, and from then on each new version follows within a few minutes. Each version becomes a commit
under `skills/<name>/` and a tag `<name>/v<version>`.

When a skill loses the tag, or all its versions are withdrawn, Kaiju removes it from the repository in a
new commit. History is never rewritten, so older commits and tags still hold it. When only the newest
version is withdrawn, the version before it comes back.

If anyone can read the repository, Kaiju pushes nothing until you press **Back up to this public
repository**: the tag's skills become public, and git history can't take it back.

A push that fails is tried again by itself. The page shows why, and **Back up now** tries at once. Each
push and removal is in the audit log (`skill.repo.pushed`, `skill.repo.push_removed`).

Another Kaiju can use the repository as a source: there, add it to a topic tag with **Get skills from
the repo** and the **Folder** `skills`. It gets each skill's newest version.

To change the direction, open **Settings**:

- **Get skills from the repo**: Kaiju reads the repository and lists the skills that would lose the
  tag. Until you confirm, the tag is set by hand, and nothing is pushed any more.
- **Back up to the repo**: you set the tag by hand from then on, and the skills that came from the
  repository become ordinary catalog skills. Updates waiting for your approval go.

### Back up the catalog to git

Kaiju can copy every published version of the catalog's skills to a git repository, as a backup and a
public or internal record. In **Skill Registry**, under **Back up to git**:

1. Tick **Back up the Catalog to git** and enter the **Repository address** and **Backup branch**. Use a
   repository for this only. A repository in **Skills Repos** can't also be the backup.
2. Enter a **Token** that may write to it, then **Save backup**. The token is stored encrypted, never
   shown again, and removed when you change the address. If whoever installed Kaiju already set a token
   in the Helm values, it is used until you enter one here.
3. If the page says the host is not in the Site egress ceiling, press **Allow**.

If anyone can read the repository, Kaiju pushes nothing until you press **Back up to this public
repository**: every published skill becomes public, and git history can't take it back.

Each version becomes a commit under `skills/<name>/` and a tag `<name>/v<version>`. Kaiju only adds
commits: it never rewrites history and never force-pushes. New
versions are pushed after they are published. A push that fails is tried again by itself, and the page
shows the reason with **Retry now**. Withdrawn and revoked versions are not pushed.

#### Restore skills from the backup

To get skills back, on this Site or on a new one:

1. Under **Back up to git**, set the repository address, branch and token. The backup doesn't have to
   be on: on a new Site, restore first and turn it on afterwards.
2. Under **Restore from the backup**, press **Show the skills in the backup**. The list is what the
   branch holds now: the newest version of each skill.
3. Tick up to 20 skills and press **Restore as drafts**.

Each one becomes your own private draft in the workspace you are in, checked like an upload. Nothing is
published or installed: save the draft, and promote it to the catalog as usual. A skill whose name the
catalog or the workspace already uses can't be restored, so nothing is overwritten. An older version is
under its tag `<name>/v<version>` in the repository; download it there and upload it. Each restore is
in the audit log (`registry.mirror.restored`).

### Deleting a workspace

Deleting a workspace takes two steps and 30 days. The Site setting
**Workspace deletion approval** (**Settings**, changed by the Site owner only; other site admins
see it read-only) decides who may do it: **Two site admins** (the default: one asks, a second
approves; on a site with a single admin, that admin approves their own request and the approval is
flagged as a self-approval in the audit log), or **Site owner only**. A deletion already requested
keeps the rule it began under. Under both rules any site admin can cancel, alone, during the 30
days.

In **Teams**, the **State** column shows where each workspace stands: **Active**, **Deletion
requested**, **Pending deletion until** _date_, **Deleting** (with the current step) or
**Deleted**. **Show** filters the list: **Current** (every workspace not yet deleted, the default),
**Deletion requested or pending**, and **Deleted**, where deleted workspaces are listed (they offer
nothing to change; their audit log and records are kept).

1. **Delete workspace** (the red icon in the workspace's row, shown only to the people the rule allows) opens
   a dialog that shows, before anything is written:
   - what would be deleted: members (and how many are in no other workspace), conversations (Trash
     included), projects, files in storage and their size, agents, skills, schedules and enabled
     connectors;
   - anything that blocks the deletion, with a link to where it is resolved: a requested or active
     legal hold (on the workspace, one of its members, or Site-wide), the Registry team, or the
     site's last workspace;
   - what is kept: the audit log, legal-hold and break-glass records, Site memory proposals, catalog
     skills promoted from the workspace, and a record of the deleted workspace with its totals;
   - what Kaiju can't delete: backups and versioned copies in the storage bucket until they age
     out, audit events already forwarded, anything at connector or git hosts. For a full copy
     before approving, run `kaiju backup` (see **Backup and restore**);
   - the people left with no workspace, by name: their accounts stay active;
   - the 30 days and the date the workspace would be deleted.

   Give a **Reason** (10 to 2000 characters, kept in the audit log) and type the workspace's slug,
   then **Ask to delete**. Nothing changes yet; every site admin and the workspace's admins get an
   email with the reason.

2. **Deletion** (the shield icon in the row, once a deletion is requested) opens the deletion's panel: who asked, when and why, and the actions you
   may take. **Approve deletion…** (for someone the rule allows; not the person who asked while
   another site admin could approve) shows the same summary again, recomputed, and asks for the
   slug once more. **Deny** clears someone else's request; **Withdraw request** clears your own.
3. After the approval the workspace is read-only for 30 days: runs stop, schedules pause (shown as
   "Paused: workspace scheduled for deletion"), sandboxes are put to sleep (their files stay),
   the spare sandbox kept ready for new members is removed,
   open invitations are revoked, waiting approvals and internet access requests close, and its
   models are switched off. Members see a banner with the date and can still read everything and
   download their own data with **Export my data**; the workspace's admins see the banner in the
   Team console too, with nothing to change. Every member gets a notice in Kaiju and by email at
   the approval, 7 days before and 1 day before; the admins get the approval email.
4. **Cancel deletion…** in the panel (any site admin, with a reason emailed to the admins): the
   workspace is active again at once, its paused schedules resume and its models come back;
   sandboxes start on next use. Revoked invitations stay revoked. Every member gets a notice in
   Kaiju, once: "_Your name_ (site admin) cancelled the deletion of this workspace; it is active
   again." Members who are not admins also get an email titled "The deletion of the _workspace_
   workspace was cancelled; it is active again (_site name_)", without your reason; site admins
   and the workspace's admins get the cancel email with the reason instead. Withdrawing or denying
   a request that was never approved tells members nothing: they never heard of it.

- A legal hold placed during the 30 days keeps the workspace pending and read-only. Once the hold
  is released, the panel asks someone the approval rule allows to **Confirm deletion** again before
  it can go ahead; the 30 days do not restart.
- **After the 30 days** the deletion runs by itself, in small batches (a large workspace can take
  a while): memberships go first, so nobody can open the workspace any more, then files,
  conversations, projects, memories, agents and skills, schedules and notifications, Scratchspace
  records, usage and budgets, and settings. Then the workspace's stored files go from the site's
  object storage: everything under its own folders (`teams/<workspace id>/`,
  `skills/teams/<workspace id>/` and its skill drafts' test bundles under
  `skills/drafts/<workspace id>/`, inside the site's key prefix), in batches of 100; nothing else
  in the bucket is touched, so a bucket shared with other workspaces or other software is safe.
  A file that a site-wide record still points at (a personal or catalog skill version), and an
  odd key such as a folder marker made in a storage console, is left and reported. The audit log,
  legal-hold and break-glass records are kept. The deletion panel shows the current step; the
  deletion's `GET` shows the full progress: the step, rows deleted per step, files deleted and
  left (`objects`, with a few of the left files' keys), and why it stopped. It does not start while a legal hold covers the
  workspace, or while a released hold
  still waits for the renewed confirmation.
- A legal hold placed while it runs **stops it** between two batches; what is left is kept. Once
  the hold is released, **Confirm deletion** again in the panel and it goes on. A hold that is only
  requested stops it too, and a denied or withdrawn request also needs that confirmation. Site
  admins get an email when a deletion stops. A step that keeps failing is
  retried with growing pauses (1 minute up to 1 hour); after 10 failures in a row the deletion
  stops and shows the last error. An error Kaiju did not expect shows its kind and code, for
  example `unexpected error (Error: network, ECONNREFUSED)` or
  `unexpected error (KubeApiError: kubernetes, HTTP 409)`, never its message (which can name
  internal hosts); the server log has the whole error. Fix the cause, then **Confirm deletion** again to go on.
- While the site's operators pause deletions (`KAIJU_RETENTION_PAUSED`, for example after
  restoring a backup), nothing is deleted and no deletion starts.
- On versioned storage the deleted files become old versions, which the bucket's lifecycle rule
  erases (Kaiju recommends 30 days).
- The workspace's Kubernetes namespace goes after its rows and stored files, and with it every
  sandbox and Scratchspace volume (a workspace nobody used has none). If the cluster has not
  finished removing it after 30 minutes, Site admins get one email and the deletion's `GET` shows
  what is left (`progress.kubernetes`); the deletion waits and goes on by itself once your cluster
  operator has fixed it (the install guide's "A namespace stays Terminating").
- Then the site-wide records that name the workspace are settled: its Site memory proposals
  still waiting (for the workspace or the Site, or sent back for changes) are withdrawn, while
  decided ones (approved, merged, rejected, expired) are kept; its team skills' Registry
  submissions still waiting for review are withdrawn (the review history says why), while skills
  already in the catalog stay there, and reviewers see where they came from as "deleted
  workspace <name>"; open break-glass requests and grants on it end (the requester is told);
  single sign-on access mappings to it are removed; and nobody's session points at it any more.
- Last, Kaiju checks that nothing is left: no row in any workspace table, no file in its folders
  other than the ones reported as left on purpose, no namespace and no models gateway entry. If
  something is found, the deletion stays in Deleting, its `GET` names what was found
  (`progress.verification.failedCheck`, for example `table:threads`, `objects`, `namespace` or
  `gateway`, and the last error), and the step that owns it runs again; after three such checks
  in a row it stops going back and, if the problem stays, halts after 10 failures like any step.
- When the check is clean the workspace is **Deleted**. What stays is a record: its id, name,
  creation date, who requested and approved the deletion, when it was deleted, and totals
  (`GET` shows them under `tombstone`): counts of members, conversations, projects, files,
  agents, skills, schedules and connectors when the deletion began, rows deleted per step, files
  deleted and left, bytes in storage, spend and tokens by month, and the first and last activity.
  Its settings are cleared. Its slug is released (the record's slug becomes
  `deleted-<20 characters of its id>`), so a new workspace can use the old one; slugs starting
  with `deleted-` are kept for these records. A deleted workspace stays in the list of teams
  with the state `deleted`, under its old name, and can no longer be renamed, changed or opened
  with break-glass. The audit log keeps every one of its events, readable in the Site log.
- Nothing offers to deactivate anyone, in the dialog or anywhere else: accounts stay active, also
  for people for whom this was their only workspace. Deactivate them in **Users** afterwards if you
  need to.
- The same steps are in the API: `/v1/site/teams/{teamId}/deletion` (`GET` for the summary and
  your allowed actions, `POST` to request) and its `/approve`, `/deny`, `/withdraw`, `/cancel` and
  `/confirm` (see the API reference). The rule is `workspaceDeletionRule` in
  `/v1/site/settings`.

Your site's operators can also follow a deletion from the command line with
`kaiju workspace deletion-status` (state, step, counts, why it stopped and the last error) and
resume a stopped one with `kaiju workspace deletion-resume`, which is the same confirmation as
yours: it acts as the Site admin whose session it uses, follows the approval rule and is in the
audit log under that person's name. The command line can't request, approve, deny, withdraw or
cancel a deletion; those stay here. Their metrics show how many workspaces are in each deletion state and
whether one stopped (see the install guide's "Workspace deletion").

## Models and connectors

- **Models and providers**: the model catalog with aliases and the provider keys, on two tabs
  under the **Model gateway** status: **Models** (selected when the page opens) and **Providers**
  (its address ends in `?tab=providers`, so a link or a reload opens it). Teams choose from the
  catalog. Each tab is a list with its count in the heading (**Models (3)**, **Providers (2)**):
  the **+** beside the heading (**Add a model**, **Add a provider**) opens the form in a panel at
  the side, with the list still in view; **Add to catalog** or **Add provider** saves and closes
  it, and an error shows in the panel. Select a model's alias or a provider's name for its details
  in the same panel, with **Edit**; each row's icons (with a tooltip naming the row) are **Edit**,
  **Logo** and **Remove** (which asks first). With no provider yet, the **Models** tab says
  **Add a provider first.** and **Go to Providers** switches tabs. The **Logo** column shows the logo each provider and model has in the model picker
  and where it comes from: **Automatic** (a bundled icon Kaiju matched: for a model by its model
  id's family, such as `claude-…`, `gpt-…`, `gemini-…`, `qwen…`, `llama…`, `kimi…` or `glm-…`;
  for a provider by its kind, or for an OpenAI-compatible endpoint by its id, name or address,
  such as Ollama on port 11434), **From the provider** (a model with no family match shows its
  provider's logo), **Chosen**, **Uploaded** or **Default** (a plain box). Press the **Logo** icon
  in a row to change it: pick another **Bundled icon** and **Use this icon**, **Upload a logo** (PNG
  or SVG, at most 256 KiB and 512 × 512 pixels; an SVG with scripts, event handlers or external
  references is refused with the reason, as for the site logo), or **Reset to automatic**. Each
  change applies at once, shows in every member's model picker, and is recorded in the audit log
  (`models.logo.changed`). Removing a provider or model removes its logo. The bundled icons come
  from the LobeHub icon set (MIT); the logos are trademarks of their owners, shown only to
  identify each provider or model.
- **Model prices.** Prices turn token counts into dollars for **Usage and spend** and dollar
  budgets. In a catalog model's editor (**Edit**, or when you add one), **Prices** takes
  **Input**, **Output**, **Cache read** and **Cache write** in US dollars per million tokens:
  input and output together or neither; empty cache prices use the input price. **Charge more
  for long prompts** adds one long-prompt tier: from **Above (prompt tokens)** (input plus cached
  tokens of one call, for example 200,000) every token of that call is charged at the **Long
  input**, **Long output** and long cache prices (empty long cache prices are the normal cache
  price raised in the same proportion as the input price). The catalog's **Prices per million tokens**
  column shows them; a model without input and output prices shows **Unpriced**: its calls cost
  $0 (tokens are still counted) and dollar budgets don't cap it, so the **Model prices** section
  lists the unpriced models and the budget pages warn about them. Kaiju suggests the prices
  [models.dev](https://models.dev) publishes for the provider and model id (MIT-licensed data):
  on a new model they fill the empty price fields (and empty limits), on an edit **Use suggested
  prices** fills them; nothing changes until you save, and a local model gets no suggestion.
  Suggestions come from the list bundled with each Kaiju release; **Refresh prices** in **Model
  prices** fetches the current list through the egress proxy, and is offered only once
  `models.dev` is in the Site egress ceiling. A price change applies from the moment it is saved:
  calls already recorded keep the price they were charged, and each call records the price it
  used. Changes are in the audit log (`models.catalog.changed` with `pricesChanged`;
  `models.prices.refreshed` for a refresh).
- **Model settings.** A catalog model's editor also sets **Shown as (optional)** (the name
  members see), **Accepts images (vision).** (image attachments, and images an agent reads from a
  connector resource or opens with its tools, reach the model only when it is on; for a model
  without it, a resource image is saved as a file in the sandbox and the agent gets its path.
  When this release first runs, Kaiju turns it on once for the catalog's models that the model
  gateway reports as taking images, recorded in the audit log as the system's change; untick any
  you do not want, and it is never turned on again for you), **Reasons before answering (a thinking model).**, and the **Output limit (tokens,
  optional)** and **Context window (tokens, optional)**. For a thinking model, **Thinking** sets
  **How the gateway sets it** (the mechanism the provider documents for the model, never guessed
  from its name), **The model can turn thinking off**, **Allow thinking**, the **Default level**
  and the **Highest level people may pick**: the gateway writes the run's level into every call,
  so neither the sandbox nor the agent can raise it, and team admins can only lower the maximum.
  A provider's **Edit** form can **Remove the stored key** (where a key is optional) and, for a
  provider at an address you enter, **Allow private network addresses**.
- **Dictation** (on the **Models** tab): where the composer's mic turns speech into text, for
  every member. **Composer dictation** is **Browser (default)**: each member's browser
  recognizes the speech itself (Chrome and Edge send the audio to their vendor; Kaiju never gets
  it). **Site model** sends each recording through Kaiju's model gateway to the **Transcription
  model** you choose instead, so the audio stays with a provider your Site picked; **Save
  dictation** applies it. Only a catalog model **Used for** **Dictation (transcription)** can be
  chosen: add one with **Add a model** (for example OpenAI's `whisper-1` or
  `gpt-4o-mini-transcribe`, or a Whisper server behind an OpenAI-compatible provider that offers
  `/v1/audio/transcriptions`) and give it a **Price per minute of audio (USD)**. Such a model shows
  a **Dictation** badge, is in no Workspace's model list and cannot be enabled there or used by
  agents; what it is used for cannot change once added. Each recording (at most 2 minutes and
  4 MiB, 20 a minute per member) is charged to the dictating member's model budget by the minute
  (the duration the provider reports, else the recording's length), with any token prices the
  model also has, and shows as **Dictation** in **Usage and spend**; a member whose budget is used
  up is told so. Kaiju stores neither the audio nor the text. Changes are in the audit log
  (`site.settings.updated` with `dictation_provider` or `dictation_model_alias`). See
  [Dictate a message](../chat/composer.md#dictate-a-message).
- **Gateway prompt caching** (Anthropic providers only, off by default). Anthropic charges less
  for the part of a prompt it has cached, but only when the call marks where that part ends.
  Agents mark their own prompts already, so most of an agent's input is read from the cache. With
  **Gateway prompt caching** on (the provider's **Edit** form; its details show **On** or
  **Off**), the model gateway marks the start of the prompt for a call that marks nothing itself,
  such as a conversation title or follow-up suggestions; calls that carry their own marks are
  sent unchanged. A mark costs a little extra the first time (a cache write) and saves on every
  repeat within a few minutes, and a prompt shorter than Anthropic's minimum is not cached at all,
  so it pays off only for calls that repeat a long prompt. **Usage and spend** counts the cached
  tokens under **Cached input**. Changes are in the audit log
  (`models.provider.changed` with `cacheMarks`).
- **Connector registry**: register MCP servers teams may enable, their credentials (a site key or
  each member's own key or sign-in, which members can set once for all their Workspaces in
  **Profile → My connectors**, unless a Workspace admin turns that off for the connector), pinned tools, and where their apps open (in the conversation, the
  canvas or the Workspace Rail). The list (**Registered connectors (4)**) shows each connector's
  **Name**, **Tools** (how many, with a note when Kaiju could not check it for changes),
  **Active** (a switch: off disables it for every team, on enables it again) and **Last updated**.
  The **+** beside the heading (**Register a connector**) opens the form in a panel at the side
  (**Name**, **Server URL**, **Icon URL (optional)**, **Authentication**, and **Whose key** for an
  API key); **Register connector** saves it. The **Icon URL** (https) is also the icon of the
  connector's apps in members' Workspace Rail: Kaiju's server fetches it (public addresses only,
  at most 64 KiB, kept for an hour) and checks it like a logo upload (PNG, JPEG, WebP, ICO, or an
  SVG drawn in the theme colour; an SVG with scripts, links or other refused content is not
  used), so members' browsers never load it from the other site. Without a usable icon the apps
  show a generic app icon. Each row's icons, with a tooltip naming the
  connector, are **Review tools** (only when tools or app templates await approval, with a dot
  and how many in its name) or **Apps** (approved app templates), **Site key** (for a connector
  with a site-wide key, with a dot when it is not set or must be re-entered after the server URL
  changed), **Connect your account** (an OAuth connector with no tools yet, with a dot),
  **Edit**, **Re-probe** (active connectors) and **Remove** (which asks first). Select a
  connector's name to open its details in the side panel, with **Edit** to switch to its form:
  server
  URL, authentication and whose key it uses (never the key itself), status and when Kaiju last
  checked it for changes, its **Protocol** (the MCP version its server was last seen speaking,
  such as "MCP 2026-07-28" or "MCP 2025-11-25 (2025 era)"; "Not recorded yet" until its next
  check), which teams enabled it and with what exposure, its app templates
  (`ui://`) with their approval and where each opens, its **App links**, its **Prompts** (below),
  and every tool under **Read only** or
  **Write** with its description, risk hints (destructive, idempotent, open world), inputs, the
  arguments it also sends as HTTP headers (**Sent as HTTP headers**, below), whether it is pinned
  or awaiting approval, and an **MCP-UI** badge when it opens an app. Tools Kaiju left out are
  listed under **Tools left out of** _connector_, each with the reason. From 12 tools
  on, a **Filter tools** field narrows the list by name or description ("12 of 140 tools") and
  each column scrolls on its own. The details are read-only, apart from **Edit** and **Your
  account** for an OAuth connector (below); **Review tools**, **Re-probe**, **Active** and
  **Site key** stay in the row. Escape or **Close** returns to the list. Kaiju speaks both MCP
  protocol eras with a connector's server: the 2026-07-28 revision, which it tries first, and the
  2025 revisions (2025-11-25, 2025-06-18, 2025-03-26), which it falls back to when the server
  shows no sign of the newer one. A server that only answers "unauthorized" is not taken for
  either until Kaiju can sign in with a key or account. Kaiju records the protocol a server speaks
  when it pins the connector and at every check, and starts each call (an agent's or an app's)
  from it, which saves a round trip. When a server has moved to another protocol, the call works
  it out again and still runs, and Kaiju re-checks that connector within a few minutes. A change
  of protocol on its own never disables tools or needs your approval: it is only recorded in the
  **Audit** (`mcp.connector.protocol_changed`, with the old and new version). Tools that changed
  at the same time are held for **Review tools** as usual. Tools that need a member's input during
  a call or run as background tasks are not supported yet: such calls fail with a message saying
  so. The names `kaiju` and `kaiju-git` (and
  their earlier names `kobe` and `kobe-git`, with `-builtin` versions of all four) belong to
  Kaiju's built-in connectors and cannot be used for a registered connector. The upgrade to these
  names renamed a registered connector that already had one to `<name>-registered`, with its
  rules and settings, and recorded that in the audit log.
- **Tools awaiting approval.** Kaiju pins each tool as you approved it and checks the server
  for changes periodically (and on **Re-probe**). A tool counts as changed when its description,
  input schema, risk hints (the MCP annotations `readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint` and the annotation title), app template, visibility or the
  arguments it sends as HTTP headers changed. A changed tool is disabled for every team until you approve it again in **Review**,
  which shows the **Approved** definition next to **Now** and says what changed, such as
  "Changed: risk hints" when the server only flipped a hint (for example claims a tool is
  read-only now). **View diff** on a changed tool opens a side panel with the
  whole definition (description, risk hints, who it is visible to, headers, app template and input
  schema) as one red and green diff, removed lines marked `-` and added lines `+`; a schema whose
  keys only moved shows no change. **Approve** in the panel approves that tool like the card does,
  and closing it returns you to **View diff**. New tools have no diff, as there is nothing to compare. Until you approve, Kaiju keeps using the approved hints, never the new ones:
  for the **Read-only tools** exposure, which tools an app may call without a grant, and app
  write grants. Tools pinned before risk hints were part of the pin are not flagged by the
  upgrade: the next check re-pins each one whose hints still match silently, and flags only
  those whose hints changed.
- **Arguments sent as HTTP headers.** An MCP server on the 2026-07-28 protocol can ask, in a
  tool's input schema (`x-mcp-header`), for some arguments to be sent again as HTTP headers named
  `Mcp-Param-<Name>`, so gateways in front of it can route on them without reading the request.
  The tool's details show them as **Sent as HTTP headers**, for example
  `region → Mcp-Param-Region`, and **Review** shows them under **Sent as headers**. A tool that
  starts sending arguments as headers counts as changed ("Changed: input schema and arguments sent
  as headers"), so it is disabled until you approve it: the argument's value leaves Kaiju in a
  header, where proxies and server logs may record it, so approve it only when that is fine for
  that argument. Kaiju sends exactly the values of the call that was checked and approved, encodes
  any value that is not plain text, and sends the headers only to servers that speak the
  2026-07-28 protocol. A call whose header values are too long (over 8 KiB together) is refused.
  Kaiju leaves a tool out of the connector, and lists it under **Tools left out of** _connector_
  with the reason, when its header declarations are invalid: a name that is not a valid header
  name, a name Kaiju reserves (such as `Authorization`, `Cookie`, `Host` or `Mcp-Session-Id`), the
  same name twice, an argument that is not a string, integer or boolean, a declaration where MCP
  does not allow one, or more than 16 of them. Such a tool is never offered to agents or apps; when
  the server fixes it, the next check offers it for approval as a new tool. The pin's audit entry
  names the tools left out (`mcp.connector.pinned`, `excluded`).
- **Skills from connectors.** A connector's server may ship skills (instructions for using its
  tools well) through MCP's skills extension, on the 2026-07-28 protocol. Kaiju lists them at each
  check and on **Re-probe**, but nobody gets one until you approve it. The connector's details
  show **Skills** (how many, and how many wait for review) and a **Skills of** _connector_ list
  with each skill's state: **Waiting for review**, **Approved v1.0.0**, **Approved v1.0.0, a newer
  version waits for review**, **Declined** (with the reason: generated content can't be pinned,
  more than 512 files, larger than 16 MiB, `SKILL.md` larger than 1 MiB, or malformed),
  **Rejected** or **Gone**. The row's **Review tools** icon counts waiting skills too ("1 skill
  awaiting approval"), and **Review** lists them under **Skills**, shown as _connector_ · _skill_.
  **Open review** fetches the skill's files once, through Kaiju's MCP proxy with the connector's
  own credential (the site key, or a Site admin's own key or sign-in; never a member's), checks
  each file's size and SHA-256 and that `SKILL.md` says what the listing said, keeps a copy and
  scans it like any skill. Opening it again uses that copy; listing, checking and approving never
  fetch, and runs use Kaiju's copy. The review shows the name it gets in Kaiju
  (`<connector>-<skill>`, for example `hubspot-crm-report`), its frontmatter (fields such as
  `allowed-tools` are marked "ignored in Kaiju": a skill never grants permissions), the scan
  verdict and each finding, and every file with its size and SHA-256. **Show** shows a text file as
  plain text; for a changed skill each file is marked **New**, **Changed**, **Unchanged** or
  **Removed**, and **Show changes** compares it line by line with the approved version.
  **Approve** follows the scan: **Pass** approves; **Caution** needs you to tick **I reviewed this
  finding** for each finding; **Block** needs your reason for overriding it (recorded with the
  version); **Not scanned yet** needs **Scan again** first. Skills on the Site's skill blocklist
  never pass. Approving puts the skill in the Skill Catalog as a skill from the connector (version
  1.0.0, or the skill's own `metadata.version`; each later approval is the next version), with the
  connector named in its description so agents know it is third-party. It cannot be edited in the
  Catalog, given the Default tag or installed by hand: it follows its connector. **Reject** keeps
  that exact version out for good; if the server changes the skill later, the change waits for
  review again. When an approved skill changes on the server, its approved version keeps serving
  until you approve the change, and rejecting the change keeps it. If the skill changed again
  since you opened the review, **Approve** and **Reject** say so: reload and look again. Reviews,
  approvals and rejections are in the **Audit** (`mcp.connector.skill_fetched`,
  `mcp.connector.skill_approved`, `mcp.connector.skill_rejected`).
- **Workspaces that turned a connector skill off.** On a connector skill's page in the Skill
  Catalog, Site admins see **Turned off in _N_ Workspaces**; open it for the names of those
  Workspaces (a Workspace admin turns a skill off with **Turn off in this Workspace**, see
  [Team admin](team-admin.md#skills-from-connectors)). With none, the page says "No Workspace
  turned this skill off." Kaiju keeps only each Workspace's name here, never the reason its admin
  gave or who turned it off, and updates it when a Workspace turns the skill off or on again and
  each time the connector's skills are synced; a Workspace being deleted leaves the list. Workspace
  admins and members never see other Workspaces' names.
- **App write grants.** Team admins may let one app call one Write tool (see
  [Team admin](team-admin.md)). Approving a changed tool whose input schema or annotations
  changed, or a changed app template, removes those grants in every team, so the review says
  "_N_ app write grants will be removed" first and the confirmation says how many were removed.
  A description-only change keeps them.
- **App links.** Under a connector's app templates (in **Review**), **App links** lists the sites
  its apps may open in a new tab straight away, after a member's click in the app: one origin per
  line, `https://host`, `https://*.host` (any subdomain, not the domain itself) or either with a
  `:port`, no path, at most 32. For example `https://*.app.example.com`. Any other https link an
  app asks to open shows the member "This app wants to open _host_. Open?" first; other schemes
  never open. Each open is recorded (`mcp.app_link_opened`, host only), and each change of the
  list (`mcp.connector.link_origins_set`). The same origins may also be offered when the
  connector asks a member to open a page during a tool call (below).
- **Asking members for input.** **Let this connector ask members for input** (on by default) lets
  the connector's server ask the member a question during a tool call: a confirmation, a short
  form or a page to open, shown on the call's card (see
  [When a connector asks you for input](../connectors-and-apps.md#when-a-connector-asks-you-for-input)).
  Off, Kaiju does not offer the server that feature, so its tools must work without asking. The
  pages it may ask members to open are https pages on the connector's own domain and the
  **App links** origins above; Kaiju declines any other page, and any form asking for a password,
  token or key. Each change of the switch is recorded (`mcp.connector.elicitation_set`), and each
  answered question (`mcp.elicitation.answered`: how and by whom, never the question or answer).
- **How the agent sees its tools.** A connector's tools reach the agent in one of two ways.
  **Direct**: the agent sees every tool, with its full description and fields, on every model
  call. **Deferred**: the agent sees only the connector's name and a `tool_search` tool, looks up
  the tools it needs, and those then stay available for the rest of that conversation. Deferred
  keeps every model call much smaller for a connector with many tools (a 30-tool connector was
  about 70% of a call's size), at the cost of one look-up step; a weak model may look up the
  wrong tool. **Automatic** (the default) is deferred when a conversation is offered more than
  15 of the connector's tools (after the Workspace's exposure and the agent's tool list),
  otherwise direct; the hint under the choice says which it is with all pinned tools. An agent
  whose tool list leaves out `tool_search` always gets its connectors direct. The choice is in
  **Review**, applies from each conversation's next message, and is recorded
  (`mcp.connector.tool_exposure_set`). It changes only what the agent sees: every call, looked up
  or not, is still checked by policy and asks for approval as before.
- **Prompts.** **Prompts of** _connector_ in a connector's details lists the prompts its server
  offers (MCP prompts), each with its title, description and fields. Kaiju checks them with the
  tools and pins each prompt's definition. A new prompt shows **Awaiting review**; a prompt you
  approved that the server then changed shows **Changed, awaiting review** with the new
  definition, and is offered nowhere until you approve it again. **View diff** on a changed
  prompt opens a side panel with its whole definition (title, description and each field) as one
  red and green diff against the one you approved, removed lines marked `-` and added lines `+`,
  with **Approve** and **Reject** in the panel; closing it returns you to **View diff**. New
  prompts have no diff, as there is nothing to compare. **Approve** lets workspace
  admins offer it to their members as a `/` command; **Reject** keeps it offered nowhere (a later
  change proposes it again). A prompt the server no longer lists is removed. Members see a
  prompt's text in their message box before they send it, and agents never call prompts. Prompts
  waiting for review (new or changed) count on the home page's **Connector prompts to review**
  card, which opens Connectors; review them in the connector's details. Reviews
  are audited (`mcp.connector.prompt_reviewed`), as are the first listing, changes and checks that
  could not run (`mcp.connector.prompts_pinned`, `mcp.connector.prompts_drift`,
  `mcp.connector.prompts_skipped`); no prompt text is recorded.
- **Resources.** Many MCP servers publish resources: documents, schemas, table descriptions and
  files, each with an address (a URI). **Resources of** _connector_ in a connector's details shows
  what the last check saw (**Offers resources (37 listed, 2 templates)**, **No resources**, or
  **Not checked yet**) and the switch **Let agents read its resources**, off by default. On,
  agents in every Workspace that enabled the connector can list and read its resources, unless a
  Workspace admin turns them off there; turning it on or off is audited
  (`mcp.connector.resources_set`). Reads are read-only, use the member's own access to the
  connector (or the organization's key), and need no approval unless a Workspace rule asks for
  one. Kaiju keeps no copy of what an agent reads, and the audit log records only a hash of each
  address, never the address or the content (`mcp.resource_read`, `mcp.resource_list`).
  Listed resources are data, often different for each member, so they are counted, not
  approved. **Resource templates** (patterns such as `db://tables/{table}` that tell an agent
  which addresses exist) are pinned like tools and listed under **Resource templates** in the
  row's **Review**: a new one shows **New, awaiting review** and agents cannot list it until you
  **Approve** it; one you approved that the server then changed shows **Changed, awaiting
  review** and is held until you approve it again. **View diff** on a changed template opens a
  side panel with its definition (address pattern, name, title, type and description) as a red
  and green diff against the one you approved, with **Approve** and **Turn off** in the panel.
  **Turn off** keeps a template from agents even if its server lists it again. Templates waiting
  for review count in the row's **Review** dot and on the home page's **Connector resource
  templates to review** card. Reviews are audited (`mcp.connector.resource_template_reviewed`),
  as are the first listing, changes and checks that could not run
  (`mcp.connector.resource_templates_pinned`, `mcp.connector.resource_templates_drift`,
  `mcp.connector.resource_templates_skipped`). The largest read is a setting (below).
- **Adding a connector that uses OAuth.** Kaiju lists an OAuth server's tools with a site admin's
  own connected account, so until someone connects, a new one shows 0 tools and a **Connect your
  account** icon with a dot ("no tools yet") in its row. The server is reached through Kaiju's connector policy like any other.
  1. Register it with **Authentication** set to **OAuth**.
  2. Have a team enable it (Team console → **Connectors**). Kaiju keeps your sign-in in your
     active workspace, so that workspace must be one that enabled it; otherwise **Your account**
     says so and **Connect your account** is off.
  3. Press the **Connect your account** icon in the row (or open its details), sign in at the service, and
     you come back to the registry with the connector's details open and "Connected your account
     to _connector_.".
  4. Press **Re-probe** under **Your account**: Kaiju lists the server's tools with your sign-in and
     pins them ("Pinned 120 tools.").
     Members then connect their own accounts at **Profile → My connectors**. A team admin who picks
     **Chosen tools** for a long list can filter it and use **Choose all shown** and **Clear all
     shown**.
- **How Kaiju signs in to an OAuth server.** Kaiju follows the MCP authorization rules of
  2026-07-28: it finds the sign-in server from the connector's own server (asking it the modern
  way first and the older way if it does not answer that), then identifies itself with its Client
  ID Metadata Document (served at `/v1/oauth/client-metadata.json` on Kaiju's own address; it holds
  only Kaiju's name, address and sign-in return address) when the server supports that and Kaiju is
  served over https; otherwise it registers itself with the server (Dynamic Client Registration, as
  a web application). Nothing to configure. A sign-in asks for the permissions the server names,
  and a reconnect after a tool was refused for a missing permission adds that permission to the
  ones already granted. Sign-ins are bound to the sign-in server that issued them: when a
  connector's server names a different one, members' sign-ins for it are deleted at their next
  renewal (`issuer_changed`) instead of being sent there, and members connect again.
- **How Kaiju checks a connector's tools.** Pinning, **Re-probe** and the periodic check for
  changed tools ask the server for its tool list with a credential when the server wants one:
  the site-wide key if the connector has one, else your own key (when you pin or re-probe) or the
  key of the site admin who last pinned or approved its tools (the periodic check); never a
  member's. A connector that uses **OAuth** is checked the same way with a site admin's own
  connected account: before you can pin one whose server asks for sign-in, connect your own
  account for it (**Connect your account** in its details, or **Profile → My connectors**, in a
  workspace that enabled it), then **Re-probe** (the pin otherwise fails with "connect your own
  account first"). Kaiju uses
  that sign-in only to list the server's tools and app templates, never to run a tool or in a
  sandbox, and renews it when it runs out. The **Audit** shows which was used
  (`mcp.connector.probe_credential`: `site_key`, `admin_key`, `admin_oauth` or `none`).
- **Changing a connector's server URL or authentication** (none, API key, OAuth) deletes every
  member's stored key or sign-in for it, in every team (audited as `mcp.grant.removed`), and every
  member's credential for it for all Workspaces (`mcp.site_credential.removed`, reason
  `connector_changed`; it stops working at once), and the OAuth client Kaiju registered with its
  server; switching back does not bring them back. Members add their key or sign in again.
- **Members' credentials for all Workspaces.** For a connector where each member uses their own key
  or sign-in, a member can set it once in **Profile → My connectors** (**For all Workspaces**). It
  is used in every Workspace that enables the connector, unless the member has a credential for
  that Workspace (which wins) or a Workspace admin turned off **Members may use their Site
  credential** for it. Nobody else can read or use it, site admins included; the site audit log
  records when a member sets, replaces or removes one (`mcp.site_credential.added`, `.replaced`,
  `.removed`, never the key), and each Workspace's audit log records each use with the credential
  it used (`member`, `member_site` or `site`). A connector whose key the site provides never uses
  members' credentials.

## Safety

- **Egress ceiling**: the domains any team may enable, with presets; site-scope access requests;
  marking a domain internal (same cluster). **Add a domain** (the **+** by **Custom domains**)
  takes the **Domain** and an optional **Note**; the red **Delete** _domain_ icon removes it from
  every team that enabled it, after asking. See [Internet access](../internet-and-approvals/internet-access.md).
- **Policy floor**: site-wide deny and ask rules every team inherits; **Approval defaults** (**Ask
  before shell and file writes inside the sandbox**, for the ask-on-write mode: deny and ask rules
  and the ask-all mode apply either way); and **Remember limits**. **Agent and kernel variables** sets the default for whether an agent that
  reads the Variables tab of an open Python file sees the values of strings, bytes and containers
  (off by default: it gets names, types and sizes, and only the values of numbers, booleans and
  None). A team can choose otherwise. See
  [The agent and the file you have open](../files/notebooks.md#the-agent-and-the-file-you-have-open).
- **Skill blocklist**: skill content that never loads anywhere on the site. **Block a hash** (the
  **+** by **Blocked skill hashes**) takes the **Bundle hash (SHA-256)** and a **Reason**; the red
  **Remove** icon lifts a block, after asking.

## Governance

- **Audit log**: the site-wide, append-only audit log. A workspace's events show here without
  anything that points into its conversations (thread, message, run, learning pass, candidate,
  tool call or approval ids, thread folder names, skill draft names, a team skill's old and new names when it is renamed, the reason recorded for a
  connector tool call, and the "via agent" line); the workspace's own
  audit log (Team console › **Audit view**) keeps them. The same holds for the export and for
  audit forwarding. A short note above the events says so. Events recorded before the rename to
  Kaiju keep the tool and setting names of that time (`mcp__kobe__docs_index`, `kobe_mcp_mode`);
  the log shows today's name next to each. Search, time presets, Follow, export of the filtered
  view and event links are in [Reading the audit log](audit-log.md).
- **Usage and spend**: spend by team, user, agent and model, and the site budget every team's
  spend counts against; **Site budget limits** also sets **Requests per minute per user** (1 to
  10,000; **Save site budget**), the ceiling for each Workspace's own rate. Smart Starters refreshes, paid by each workspace rather than a member,
  appear as one **Smart Starters (Workspace)** line under users (summed over the workspaces; the
  per-team rows show each workspace's share).
- **Retention maximum**: the longest retention any team may choose. What else Kaiju deletes on its
  own is in [Retention and deletion](../reference/retention-and-deletion.md).
- **Legal hold**: suspend purges for a team or user, or hold the Site's own memory with a
  **Site-wide hold** (each needs two people). The page lists **Holds and requests** with their
  number; **Request a hold** (the + beside the heading, or the button on an empty list) opens the
  request form (team, scope, reason; **Request hold**) in a panel on the right. Each row's
  decisions are icons named after the hold, for example **Place the hold on Finance (Whole
  team)**, **Deny the hold on …**, **Withdraw the hold request on …**, **Approve the release of
  the hold on …**, **Deny the release of the hold on …** and **Withdraw the release request on
  …**; each asks you to confirm. **Ask to release the hold on …** opens the panel for the reason
  (**Ask to release**). Below, **Site-wide holds** works the same way with **Request a Site-wide
  hold**. See [Memory](../memory.md#legal-hold-on-site-memory). A hold that covers a workspace being deleted
  (on it, on one of its members, or Site-wide; requested or in force) keeps what is left of it:
  the deletion waits, or stops between two batches, until the hold is released and the deletion
  confirmed again (see [Deleting a workspace](#deleting-a-workspace)).
- **Break-glass**: request and approve time-boxed, read-only, audited access to one team. The
  page lists **Requests and grants** with their number; **Request access** (the + beside the
  heading, or the button on an empty list) opens the request form in a panel on the right: the
  team, the scope (**Whole team**, **One user's threads** or **One thread**), the duration, the
  reason and **Legal hold**. Each row's actions are icons named after the request: **Read**
  _team_ (yours, while active), **Approve**, **Deny**, **Withdraw** (your own request still
  waiting) or **Revoke** (an active grant), e.g. "Deny Ivy's access to Finance"; each asks you to
  confirm. While reading, **Open thread** _title_ opens one thread in scope.
- **Memory**: the Site's memories and Policy, for Site admins and Site memory stewards. The
  **Memories** tab lists them with filters (kind, status, tag, and Policy only or not Policy),
  with the count in the heading (**Site memories (12)**); its **+** (**Add to Site memories**)
  opens the add form in a panel on the right, and each memory's icons (**Edit**, which opens it in
  that panel, **Pin**, **Archive**, **Restore**) change it through the save checks, with **Undo**.
  Only Site admins see the **Policy** icon on a memory (make it Policy, or ordinary again) and
  change a Policy item; stewards read Policy. Policy is given to every agent in every workspace
  in every run, so it is small: the **Policy budget** meters show items of 25 and text of 2,048
  bytes and warn from 80%. **Quality** shows the Site proposal queue's health (waiting now,
  oldest, median time to a decision over 30 days), each Site memory's runs across all workspaces
  with thumbs-down runs and the **Check this** and **Not used lately** flags (filterable), and
  Learn's numbers per workspace and in total, numbers only (see
  [Memory quality](../memory.md#memory-quality)); nothing is archived by them. **Import and export** works as on a workspace's Memory page
  ([Workspace memories](team-admin.md#workspace-memories)): Markdown bullets, CSV or a Kaiju
  export, at most 200 rows, a preview that checks every row with no model, then the new rows
  only; a Policy row imports only for Site admins and only while Policy has room. Exports are
  audited. Your own workspace's memory switches don't limit what you curate here (they decide
  what reaches that workspace's runs). The **Proposals** tab is the queue of workspace proposals
  a Team admin confirmed for the Site, with counts per state, filters by state and workspace, and
  **Show more** past the first 100:
  open one to see its statement, kind, justification, source workspace, proposer, date,
  endorsement and round, and what the checks find against Site memories and Policy (each with a
  word diff), then **Approve**, **Merge into existing…** (with **Search Site memories** to find
  any Site memory to merge into), **Reject…** (reason required) or
  **Request changes…** (see [Decide on Site proposals](../memory.md#decide-on-site-proposals-site-admins-and-site-memory-stewards)).
  The **Workbench** tab previews which shared memories and notes an agent would get for a prompt,
  and why each memory is or isn't picked, as in My memory (see
  [Why did the agent get (or not get) this memory?](../memory.md#why-did-the-agent-get-or-not-get-this-memory)).
  Its **Workspace** picker lists only the workspaces you are a member of, plus **Site layers
  only**: Site Policy and Site memories, what every workspace gets from the Site. **Site layers
  only** uses keyword search alone, because meaning search needs a workspace to pay for it. Agents,
  projects and **Whose view** › **A member** are offered for your active workspace only; for
  another workspace the preview shows all members' view without an agent or project. Personal
  memories and notes are only counted, never shown, as in the Team console. A workspace that is
  scheduled for deletion or being deleted is not previewed: the Workbench says so instead.
  **Change** on a row
  edits a Site memory in place and runs the preview again (only Site admins change Policy). Each
  preview counts against your limit of 20 a minute; a preview records nothing and changes nothing.
  The memory switches stay under **Settings**.
- **Portable memory access**: break-glass for one person's portable preferences, which follow
  them into every workspace and so are outside any team's break-glass. A site admin picks the
  person, gives a reason and a window (up to 24 hours, 1 hour by default); a second site admin
  approves (on a site whose only other admin is that person, the requester approves alone and the
  grant is flagged). As on **Break-glass**, the page lists **Requests and grants** first;
  **Request access** opens the form in a panel, and each row's icons read "Read Bob's portable
  memories", "Approve", "Deny", "Withdraw" or "Revoke" with the requester and the person in
  their names. The person can never approve, deny or end a request about themselves. While
  the grant is active only the requester can open the person's portable memories, read-only.
  The person (not for a **legal hold**) and the site admins are emailed when it is approved and
  when it ends. Every page opened is recorded in the
  site audit log and in the audit view of each of those workspaces
  (`governance.site_break_glass.read`). A person's memories inside one workspace, and the
  workspace's own memories, still need that workspace's break-glass.

## System

- **System health**: the whole site's health on one page: an overall status, the Compute,
  Storage, Database, Services and Security cards, every check with its threshold in force, the
  last 24 hours and what to do, and **Refresh**. Owner and Admins only; see
  [System health](system-health.md).
- **Appearance**: the site name (also used in email subjects and text), logo, dark logo, favicon
  and style preset. See
  [Appearance](../appearance.md).
- **Settings**: site-wide settings such as **Workspace deletion approval** (who may delete a
  workspace, Site owner only to change; see [Deleting a workspace](#deleting-a-workspace)),
  **Allow Smart Starters** (whether workspace admins may turn on suggestion chips in new
  conversations; allowed by default, each workspace's own switch is off until its admin turns it
  on; when not allowed no workspace shows or refreshes them; see
  [Smart Starters](../chat/smart-starters.md#who-turns-them-on)),
  **Allow suggestions for attachments** (whether workspaces may suggest starters for the files
  and tables a member attaches to a new conversation, written from a small sample by the
  workspace's default model and charged to the member; allowed by default, each workspace's own
  switch is on by default; independent of Smart Starters; see
  [Suggestions for your attachments](../chat/smart-starters.md#suggestions-for-your-attachments)),
  **Agent safety check** (the minimum Orbit score to publish a widened agent; see
  [Teams and agents](#teams-and-agents)),
  **Setup mode** (a switch that lets Site admins use **QuickSetup** on the Skills page to copy,
  move and remove skills between the Catalog, a Workspace and their own skills; off by default,
  it turns itself off after 7 days, **Restart the 7 days** keeps it on, and while it is on the
  Site console shows a "Setup mode is on" banner with when it ends; every change is audited; see
  [QuickSetup (Setup mode)](../agents/skills.md#quicksetup-setup-mode)),
  **File version history** (how long the versions of members' files are kept: **Versions kept per
  file**, 1 to 1000, default 50, and **Days every version is kept**, 1 to 3650, default 30;
  whichever keeps more wins, the nightly retention pass deletes the rest, and a legal hold keeps
  all of a member's versions; see
  [History, Compare and Restore](../files/file-editor.md#history-compare-and-restore)),
  required two-factor authentication (local accounts
  enrol an authenticator app; a single sign-on sign-in counts only when the identity provider
  proved multi-factor authentication, for Microsoft Entra through a Conditional Access
  authentication context, and is refused otherwise; see
  [Single sign-on](single-sign-on.md#multi-factor-authentication)), and the site's
  memory switches and settings: **Allow memory on this site** (the master switch: off means no notes, no
  memories and no Site Policy anywhere; it is the only switch that stops Policy), project notes (**Allow project notes on this site**), memories (**Allow memories on this site**), **Portable preferences**, **Learn from this chat**
  and **Members may propose to the Site**, each also needing the workspace's own switch;
  **Nudge to learn** (site only: the composer's **+** dot pulses once after about 10 new messages
  or a correction, never starting learning itself; see
  [Memory](../memory.md#learn-from-this-chat)); the
  **Learning model (model alias)** (used by workspaces without their own, where enabled; learning never falls back
  to another model or the conversation's model), **Where memories for each message go** (memory
  placement: with each message, kept, by default; with the newest message only; a held set in the
  system prompt plus changes, re-picked every 20 messages by default (**Re-pick the held set every
  (messages, 2 to 200)**); or in the system prompt;
  see [Memory placement](../memory.md#memory-placement)), the context budget (4 to 16 KiB), scope limits (by default 300 memories per person in each workspace, 50 portable preferences per person, 1,000 per workspace and 1,000 on the Site; saving stops at the limit and nothing is ever removed to make room, and curators are told when a workspace or the Site reaches 80%), versions kept per memory (default 50; older versions are pruned on edit, except versions a run used and while a legal hold applies: a Site-wide hold for Site memories),
  the stale threshold, **Not used after** (days without a run receiving a memory before the
  Quality tab flags it, default 90), the retention window and the **Rate limits** (**Learning passes per person per hour** and
  **Memory saves per person per minute**). Turning a switch off deletes
  nothing. See [Memory](../memory.md#switches-that-control-memory). The **Embedding model (gateway model)**
  (search by meaning) sends every run message (up to 4,000 characters) and every saved memory to
  its provider, and **Build vectors** sends the memories of every workspace, every member's portable
  memories and the Site's (saving a new model starts it too, whether or not you have an active
  workspace), charged to you in your active workspace or, with none, to each workspace for its own
  memories: choose a provider your
  organization may send that to (the in-cluster model keeps it in your cluster). See
  [Search by meaning](../memory.md#search-by-meaning). The **Kaiju connector** setting is **Off**, **Docs only** (the
  default) or **Docs and admin tools**; see below. It does not affect agents' git host tools,
  which follow **Git connections**. **Kaiju admin limits (per person)** set how many admin reads (**Admin reads per person per
  minute**, default 60) and admin changes (**Admin writes per person per hour**, default 30) one
  person's agents may make,
  1 to 10,000 each; they apply to the next call, and every change is audited. **Git
  connections**: whether Workspaces may connect git organizations (on by default; off stops every
  connection without deleting it) and the **Allowed git hosts** (empty allows any host); see
  [Git organizations](git-organizations.md#site-admins-allow-git-connections-and-limit-hosts). **Connector input requests: wait for an answer (minutes)**: how long a
  question a connector asks a member during a tool call waits before Kaiju declines it, 1 to 30,
  default 10; a tool call's own shorter time limit wins (see
  [When a connector asks you for input](../connectors-and-apps.md#when-a-connector-asks-you-for-input)).
  **Agent question wait (minutes)** (**Save question wait**): how long an agent's questions (its
  answer card) wait for the member before the agent goes on without the answer, 1 to 60, default 30. Questions already waiting keep their time; after a timeout the member can still
  **Answer anyway**, as a message (see
  [Answering the agent's questions](../chat/answering-agent-questions.md#time-limit)).
  **Largest resource read (MiB)**: the most one read of a connector resource passes on to an
  agent, 4 MiB by default; you can raise or lower it from 1 MiB to your Site's ceiling, which
  the hint shows (16 MiB unless your operator changed it). A larger resource gives the agent an
  error instead of its content. Every change is audited (`site.settings.updated`).
  **Audit log privacy**: **Keep IP addresses and user agents for (hours)**, 1 to 8760, default 12
  (**Save retention**): after that the client IP address and user agent are erased from audit
  events; the events stay and the audit chain still verifies, and data under a legal hold is kept
  until the hold is released.
- **Isolation**: whether agents can run. Kaiju refuses to run agents unless the cluster offers a
  gVisor or Kata sandbox runtime; this page shows the check and how to fix it.
- **Backup and restore**: how to back up and restore the site, and the last restore.
- **Audit forwarding**: whether audit events reach your security monitoring system (SIEM).
  Workspace events are forwarded with the same Site-safe details as the Audit log; site events
  as recorded.
- **Observability**: where Kaiju sends its traces; see [Observability](#observability).
- **Monitoring**: Kaiju's operational metrics (runs, approvals, models and tokens, sandboxes,
  background jobs) for Prometheus are set up at installation, not in the console; see
  [Monitoring with Prometheus](metrics.md).

### Observability

**System → Observability** sets tracing: Kaiju's server, scheduler (schedule runs), MCP proxy,
egress proxy (through the server) and model gateway send OpenTelemetry spans (ids, names, durations, status codes and sizes; message text
only with **Capture content**) to one OTLP/HTTP collector such as Langfuse, Tempo or Phoenix.
Site Owners and Admins only.

- **Export traces** turns tracing on or off. Off stops every service exporting within a minute.
- **Endpoint** is the collector's base URL (`/v1/traces` is added). It must be one your
  installer allowed: the page lists the **Allowed collectors**, and a save to anything else is
  refused with a message saying so. Before the first save the page shows what the installer set.
- **Auth headers** are entered as `name=value`, one per line (for Langfuse,
  `Authorization=Basic` and the base64 of `public-key:secret-key`). They are stored encrypted and
  never shown again: the page lists their names. Leave the field empty to keep them; tick
  **Remove the auth headers** to delete them. A new endpoint drops the old headers.
- **Capture content** adds prompts, tool input and output and query strings to spans (each cut
  to 4096 characters). Anyone who can read the collector can read them.
- **Test connection** sends one test span to the endpoint in the form and says whether the
  collector took it, or what went wrong (credentials refused, an error status, DNS, connection
  refused, TLS, timeout, an address that is not allowed). It never shows the headers.

**Save tracing** applies the change everywhere within a minute, with no restart, and records it in
the audit log (`site.tracing.updated`, never a header value). When the installer keeps tracing in
the Helm values, the page says **Set by Helm** and is read-only; **Test connection** still works.
Details for operators are in `docs/tracing.md` ("Site console").

### Ingress rate limit

The Site console's overview page shows an information notice when nothing limits how many requests
one address may send through Kaiju's ingress. Kaiju still limits sign-in, uploads and other costly
requests itself; the notice is not an error and nothing stops working.

- **No rate limit at the ingress**: Kaiju's Helm chart manages the ingress and its optional rate
  limit is off (the default).
- **Ingress rate limit unknown**: the ingress is not managed by the chart (your organization runs
  its own), so Kaiju can't tell.

Either way it is a deployment setting, not a Site console one: ask whoever installed Kaiju. They can
turn on the chart's limit (`ingress.rateLimit.enabled`), or, when a load balancer, firewall or
their own ingress already limits requests per address, declare it with
`ingress.rateLimit.external: true`; the notice then goes away. The install guide's section "Rate
limit at the ingress" has the details.

## From a conversation

The built-in **Kaiju** connector gives every agent the guide's docs tools. Its admin tools are off
until you choose **Docs and admin tools** under **Settings → Kaiju connector**; each team admin then
chooses a level for their team (**Docs only**, **Read** or **Read and write**). In a team at Read
and write, a site admin can ask the agent to deactivate or reactivate a user, create a team, add
people to a team, change their team role or remove them, invite someone, update the model catalog, change a connector's status, edit the egress ceiling,
decide access requests, manage the skill blocklist and site grants (Skill reviewer, Site memory steward), change branding or
the site budget, and read usage and the audit log. Each change shows an **Admin change** card
("Whole site") first and is audited "via agent". Site roles, ownership, break-glass, legal hold,
retention, deletions, connector registration, provider keys and the site settings themselves stay
in the console. See [Admin from a conversation](admin-from-a-conversation.md).
