---
title: Skills
summary: What skills are, how to turn them on, how to build one with the agent in a conversation (the skill builder beside the chat, its diffs and Undo, held edits, trigger test and evals) or in the Workbench, and how to save, review and promote it, including the kaiju.skill.yaml file.
section: Agents and skills
order: 2
audience: member
---

A skill teaches an agent how to do one kind of task: a `SKILL.md` with instructions, plus any
scripts, references or assets it needs. The agent sees a short index of the skills it has and loads
one when the task calls for it; the answer then shows a "Used skill" line. Skills never grant
anything by themselves: tools, internet access and approvals work exactly as without them.

## Where skills come from

Open **Skills** in the top bar (`/me/skills`). It has four tabs:

- **Catalog**: the site's Skill Registry. Search, sort, and read each skill's details, evals and
  license. Team admins press **Install skill** (**Install in this team**) to add one to the team;
  a team setting can let contributors install too. The **From connector** filter shows the skills
  that connectors ship; they come with their connector and have no **Install** button, but
  admins can **Copy to Workbench** to make a detached draft of one (see
  [Skills from connectors](../connectors-and-apps.md#skills-from-connectors)).
- **Team**: the team's skills. A team admin sets each one's access: **Required (always loaded)**,
  **On by default (members may turn it off)**, **Available (members turn it on)** or **Hidden (only
  agents that name it)**, and whether it tracks the latest version.
- **Mine**: your personal skills.
- **Workbench**: your drafts, and drafts teammates shared with you.

In a conversation, **+** → **Skills** shows the skills available to you there. An agent can also
name the skills it loads (see [Agents](agents.md)).

Some skills come with a connector: a site admin approves the skills a connector ships, and they
are then added to every Workspace that has that connector on, **On by default**, and removed when
the connector is turned off there. They show as _Connector_ · _skill_ with a **From connector**
badge, always run the version the site admin approved last, and load only in runs where you can
use their connector (see [Skills from connectors](../connectors-and-apps.md#skills-from-connectors)).
You can turn one off for yourself like any other skill on by default.

Kaiju installs its own skills in every team, **On by default**. One of them, **kaiju-guide**, makes
the agent answer questions about Kaiju from this guide (read through the built-in Kaiju connector's
docs tools, with no internet access) and cite the pages it used. Ask "How do I…" in any
conversation.

## Build a skill in a conversation

The quickest way to a skill is to make it with the agent, in the conversation where you did the
work. **Make a skill from this** (the conversation's menu, or `/skill`) puts a request to the
agent's skill-creator in this conversation's message box: review it, add anything you want, and
send it. The interview runs right here, with the conversation so far as its source. As soon as the
agent knows the skill's name and description it starts your private draft, and the skill builder
opens by itself beside the conversation, so you can follow the draft, edit it, test it and run its
evals while you keep talking.

In a conversation you can only read (one shared with you), **Make a skill from this** opens a new
conversation with this one attached instead. If the agent built the skill as a folder under
`skills/<name>/` in My files, **Save skill to Workbench** (or `/saveskill <name>`) brings it into
the Workbench as a private draft.

### The skill builder beside the chat

The skill builder shows one draft in the canvas, next to the conversation. It opens:

- by itself, when the agent first starts a draft in your conversation (after **Make a skill
  from this** or `/skill`); your cursor stays in the message box. While you build an agent beside
  the chat, a skill the agent starts for it opens right next to the agent's tab; once you save a
  version, the agent can add the skill to the agent ([Agents](agents.md#the-agent-builder-beside-the-chat));
- from the **Skill draft saved** card under the agent's call: **Open beside chat**;
- from the Skills page: **Open beside chat** next to a draft on the **Workbench** tab, or **Edit
  beside chat** next to one of your skills, which makes a draft of its latest version first.

The builder belongs to the conversation it was opened in: it is one of that conversation's tabs
in the canvas (named after the draft, with a wand icon when the column is collapsed),
comes back when you return to it, and shows while that conversation is on screen (also when two
conversations share the screen). Escape inside one of its fields stays in the field. At the top
are the draft's name, **Open in Workbench** (the same draft on the full-width Workbench page) and
**Save version**, then where your edits stand (**All changes saved.**, or **Saved. The agent is
working on this draft…**), and five tabs:

- **Overview**: the skill's name and description (the description decides when the skill is
  used), the **Trigger test** (below), whether the draft is private or shared, its size, **Lint**
  and the scan. For your own draft: **Share with team builders** and **Delete draft**. **Edit
  SKILL.md** opens Files.
- **Files**: the file tree and the editors, as in the Workbench's Define tab. Edits save as you
  type. Select text in a file to **Ask Kaiju to change this** (below).
- **Test**: a test chat with only this draft loaded, as it is now. **Save as eval case** under an
  answer turns that exchange into an eval case (below).
- **Evals**: **Suggest trigger cases**, the estimate and **Run evals**, progress, scorecards and
  the eval history. **Compare with a no-skill baseline** (on unless you clear it) runs every case
  with and without the skill, which doubles the runs. If the draft changed since the estimate you
  saw, the eval does not start: the builder shows the new estimate and you click **Run evals**
  again. Under a scorecard with failed cases, **Improve from failures** asks the agent to fix them
  (below).
- **History**: every revision, newest first, with who made it (**You**, a co-editor, or **Kaiju
  (your agent)**), when and its one-line summary. **Show changes** shows what it changed as a
  red/green diff (removed lines struck through, added lines marked). **Undo last change** puts
  back the revision before the newest; **Restore** puts back any kept revision, after asking. Both
  add a new revision, so nothing is lost. Edits held for the agent's turn are listed under **Held
  until the agent's turn ends**.

Your rights are the Workbench's: you edit your own drafts and the drafts shared with you as a
contributor or team admin; **Save version** needs the right to save team or personal skills, and
a team version still waits for a team admin's review. Sharing and promoting saved versions stay
on the Skills page.

### The agent and you on one draft

A draft is one copy, whoever changes it: you in the builder or the Workbench, the agent with its
draft tools, a teammate you shared it with. Kaiju never makes a second draft for it.

- **The agent works on the draft itself**: it reads the draft and changes it file by file. If you
  changed the draft since it last read it, its change is not applied; it reads your version and
  applies its change again. At its next turn it is told which files you changed. If the agent
  instead saves a skill folder again from the same conversation, that updates the same draft too,
  also after you edited or shared it: files the agent did not change keep your edits, and where
  you both changed a file, your version stays.
- **You see each change at once**: when the agent changes the draft, the builder says so
  straight away (**Kaiju changed this draft at …:** and the change's summary; on a draft shared
  with you, a teammate's agent shows as **Kaiju (Ana's agent) changed this draft at …:**), with
  **Show changes** for the diff, **Undo** to put the draft back as it was before that change,
  **History** and **Dismiss**. Everything the agent changes in one turn is one revision. Undo
  only ever takes back the change it shows: if the draft changed again since (your edit, a
  teammate's), nothing is put back and the builder says so; look at History and try again.
  Restore does the same with the revision list you see. History keeps the last 100 revisions per
  draft.
- **While the agent works, your edits wait**: once the agent has changed the draft during its
  turn, the builder says **The agent is working on this draft**. Your edits are still saved, but
  they are held and apply on top of the agent's changes when its turn ends; History lists them
  meanwhile. Only the newest held edit of a file waits: if a later edit of the same file (yours or
  a co-editor's) replaces it, the builder tells you (**Your held edit of … replaced …**). Undo and
  Restore wait too (**Undo is available when the agent's turn ends.**), and so does Undo while
  your own edits are still saving. **Save skill to Workbench** of a whole folder is refused while
  the agent's turn lasts (it would replace what the agent changes in that turn): save again when
  the turn ends.
- **Live everywhere**: an open draft shows changes made elsewhere (the agent, another tab, a
  teammate co-editing a shared draft) without a reload, as long as you have no unsaved edits. If
  someone else changed the same file you are editing, your edit is not saved over their change:
  the builder says **Not saved: someone else changed this draft.**, so copy what you want to keep
  and reload.
- **Tests run at once, evals wait for you**: the agent can try the draft on a prompt (a test chat
  with only the draft loaded, like the Test tab), which runs without asking. It never starts an
  eval: it shows the eval's cost estimate in a card under its message, and the eval runs only when
  you click **Run** there (or **Run evals** in the builder's Evals). What runs is what you saw: if
  the draft changed since the estimate (say the agent added cases), Run is refused, the card shows
  the new estimate, and you click Run again.
- **Only your drafts**: the agent works only on drafts you may edit (your own, or one shared with
  you as a contributor or team admin), only in your own conversations, and never inside a test
  chat or an eval. Your team's tool rules apply to these tools like to any other.

### Trigger test, test cases and asking Kaiju

- **Trigger test** (Overview): checks which prompts the description would make the agent use the
  skill for. Type prompts in **Should trigger (one prompt per line)** and **Near misses (one prompt
  per line)** (prompts on a nearby topic that should not use the skill), up to 12 in all of at most
  500 characters each, or leave both empty and Kaiju writes four of each. The cost is shown before you start (for example
  **Less than $0.01 for 2 model calls on …, from your budget.**); **Run trigger test** runs it on
  the workspace's default model, from your own budget. The table lists each prompt with **Should
  trigger**, **Would trigger** and why; a prompt that should have triggered and did not is marked
  **Missed**, one that should not have and did **False trigger**. If the draft or your prompts
  changed since the estimate, or the workspace's default model did, nothing runs: the new estimate
  is shown and you click **Run trigger test** again. **Edit these prompts** copies them into the
  boxes; **Add as eval cases** adds them to `evals/cases.yaml` as trigger cases, so real eval runs check them too. The trigger test asks a
  model to judge the description; an eval runs the skill for real.
- **Save as eval case** (Test): under an answer of the test chat. A form opens above the chat with
  a **Case id**, the **Prompt**, **The skill should be used** (ticked when the answer used the
  draft) and **What a good answer does (judge rubric)**, started from the answer; edit them and
  click **Add to evals/cases.yaml**. Leave the rubric empty for no judge. An id the cases already
  use is refused at the field (**That id is already in evals/cases.yaml.**). It is saved like any
  edit: while the agent works, the builder says the case is saved and held until its turn ends.
- **Improve from failures** (Evals): under a scorecard with failed cases. It puts a request in the
  conversation's message box listing each failed case and why, naming the eval it comes from;
  check it and send it. If that eval ran on an earlier revision (or a saved version), the builder
  says so first: run the evals again to check the current draft, or improve from those results.
  The agent reads the draft and its cases and proposes edits, which arrive as a revision you can look at
  with **Show changes** and take back with **Undo**. It is asked not to change the cases to make
  them pass.
- **Ask Kaiju to change this** (Files): select text in a file's editor, click it, say **What should
  change?** and click **Put the request in the chat**. If the selected text changes before you send
  (your typing, the agent's edit), select it again. The request (the draft, the file, the text
  you selected and what to change) goes into the message box for you to check and send. The
  agent's change arrives as a revision with **Show changes** and **Undo**.

Requests from the builder are never sent by themselves: like an app's message, they wait in the
message box, marked as from the skill builder. They need the conversation's message box, so they
are not offered on the full-width Workbench page, and not in a conversation you can only read.

## Write a skill in the Workbench

The Workbench is the full-width page for the same drafts, for wide editing or when you start a
skill by hand rather than from a conversation. **Open in Workbench** in the builder (or on the
agent's cards) opens the draft there.

1. On the **Workbench** tab, **Drafts (N)** lists your drafts and those shared with you. The **+**
   beside the heading (**New draft**) opens a side panel from the right: give a **Skill name** and
   **Start from** **Blank** or a template (**Start a draft**), or **Upload a zip or SKILL.md**. You
   can also **Import a skill** from a Git repository or a zip URL (https). Over the chat, a draft's
   row has an **Open beside chat** icon.
2. The draft opens with three tabs:
   - **Define**: the file tree and the editor for `SKILL.md` and its files.
   - **Test**: a chat that runs with the draft loaded, to see it in use.
   - **Eval**: run the draft's eval cases and read the scorecard (pass rate with and without the
     skill, cost, duration).
3. **Save version** stores an immutable version, as a **Team skill** (contributors and team
   admins) or **My personal skill**, with a version number and a one-line **Changelog**.

**Share with team builders** lets contributors and team admins open your draft.

You can also run the evals of a saved version. Who may run them for a **team skill** version
depends on its review:

- **Approved**: any member of the team;
- **waiting for review** (or suspended by a rescan): the member who saved it, contributors and
  team admins;
- **Rejected**: nobody.

## kaiju.skill.yaml

`kaiju.skill.yaml` sits next to `SKILL.md` and describes the skill for the registry: its name and
version (which must match `SKILL.md` and the saved version), a summary of up to 280 characters,
up to ten topic tags, a license, the internet hosts and pip or npm packages it needs, and a
changelog. It is needed to promote a skill to the Site Registry, not to use one in your team.

Skills made under Kaiju's earlier name call this file `kobe.skill.yaml`, and its version range
`compatibility.kobe`. Both old names still work everywhere: uploads, imports, the Workbench,
exports and the Registry. New files Kaiju writes use the new names. A skill may have only one of
the two files: an upload or draft holding both `kaiju.skill.yaml` and `kobe.skill.yaml` is refused,
so keep one. If a manifest gives both `compatibility.kaiju` and `compatibility.kobe`, they must
be the same range.

You do not have to write it by hand. When a draft or version has none, **Create kaiju.skill.yaml**
asks a model your team enables (**Model for the manifest**) to fill in the summary, tags and
capabilities from your files, with the license you choose (Proprietary, Apache-2.0, MIT or
BSD-3-Clause). Review the file, then save a new version and run its evals before you promote it
(see [Promote to the Site](#promote-to-the-site)).
Listing hosts or packages in the file does not allow them; your team's internet settings still
decide.

## Why isn't my skill showing up?

Kaiju leaves a skill out of a run, without an error, when the version is not cleared for your team.
When an agent names a skill, connector or model that it cannot have, the reply carries a note
"Some of the agent's tools were left out of this run:" listing each item and why. Each item is
listed once per conversation: on the first reply that leaves it out, and again only if it is left
out for a different reason, or left out again after a reply that had it. Later replies that leave
out only items already listed show no note. A new conversation (also a fork or a copy) lists them
again once. Check these in order.

**1. It is waiting for review.** Kaiju scans every saved version and gives it a verdict:

- **Pass**: nothing the scanner flags;
- **Caution**: findings a reviewer must acknowledge before the team can use the version;
- **Block**: only a site admin can override it, with a reason.

Every new version of a **team skill** waits for a team admin's approval, whatever its verdict. Until
then runs keep using the newest approved version, or leave the skill out if none is approved yet.
A **personal skill** with a Pass verdict runs in every team without review. A Caution or Block
verdict, or a version not scanned yet, needs the approval of each team's admin. Kaiju adds the
version to that team's queue the first time one of your runs meets it.

When a version's scan can't finish (for example while the server is busy), Kaiju saves the version
as **not scanned yet**, never as Block, and scans it again in the background, usually within a
minute. Until a scan finishes, a team admin can reject the version but not approve it, and a
personal version needs each team's approval. You don't need to save it again.

Team admins approve or reject in the Team console under **Agents and skills → Skill review**. A
Caution version needs its findings acknowledged (**Approve anyway**). Versions never change once
saved, so each new version you save is reviewed again. Where the team turned on Kaiju's admin tools,
a team admin can also ask the agent to list the queue and approve, request changes on or reject a
version; the decision shows an **Admin change** card first (see
[Admin from a conversation](../admin/admin-from-a-conversation.md)). Site Skill reviewers can claim,
comment on and decide Site Registry reviews the same way.

**2. It was suspended or blocked.** A later rescan can turn an approved version into Block. Kaiju
then suspends it until a team admin decides again. When the scanner's rules change and the rescan
of a version keeps failing to finish, the version stays usable for a while (24 hours unless your
site changed it) and is then suspended too, with the same notice. It comes back by itself once a
rescan finishes without blocking it, or when a team admin approves it again. A site admin can also put a skill's exact
content on the site's **Skill blocklist**, and it then never loads anywhere.

**3. It is switched off.** On the **Mine** tab, **Skills in your runs in _workspace_** lists your
choices for this workspace. They apply from your next run:

- your personal skills are on by default, and you can turn one off;
- a team skill **On by default** can be turned off, and an **Available** one must be turned on;
- **Required** skills are always on, and **Hidden** skills load only for agents that name them;
- a team admin can **Disable personal skills in this team** (on the Skill review page). Your
  personal skills are then left out there, and you see a notice.

**4. Its connector is not usable here.** A skill that came with a connector loads only in a run
where you can use that connector: it is on in this Workspace, not turned off in the conversation
(**+** → **Connectors**), and you have the sign-in or key it needs (or the site or Workspace
provides one). Otherwise **+** → **Skills** shows it greyed with "needs the _Connector_ connector",
and an agent that names it reports it was left out because the connector is not connected.

**5. The agent does not use it.** An agent set to **Use only the listed skills** loads no others.
A published team agent keeps the skill versions it was published with: a newly approved version
reaches that agent only after it is published again.

## QuickSetup (Setup mode)

QuickSetup is a fast way for a Site admin to set up a new site's skills: copy, move and remove
skills between the Catalog, a Workspace and your own skills on one page. It is for Site admins
(Owner and Admin) only, and only while **Setup mode** is on. Turn it on in **Site console →
Settings → Setup mode**; it turns itself off after 7 days (**Restart the 7 days** there keeps it
on) and the Site console shows **Setup mode is on** until then. When it is on, **QuickSetup**
appears in the upper right of this page's header and opens `/me/skills/quick-setup`. If Setup mode
is off, the page says so and links to **Site console → Settings**.

The page has three columns: **Catalog**, **Team** and **Mine**. Pick any Workspace in the **Workspace**
list of the Team column (all of them are listed, and one you are not a member of is marked "(not a
member)"). Each skill is a tile with its name, version, scan result (**Scan: Pass**, **Scan:
Caution**, **Scan: Block** or "Not scanned yet") and, in Team, its access.

- **Drag** a tile to another column to **copy** it; **Alt-drag** to **move** it.
- Each tile's menu (the **Move to…** button) does the same from the keyboard: **Copy to Catalog**,
  **Move to Catalog** and so on, and **Remove from** its column. Staged changes are announced to
  screen readers.
- The **×** on a tile **removes** it from its column. In **Catalog** that deprecates the skill (no
  new installs; Workspaces that have it keep it). In **Team** it uninstalls a Catalog skill from
  the Workspace, or archives a Workspace skill.
- **Mine** keeps your skills: there is no **×** on a Mine tile, and moving a skill out of Mine
  copies it.

What each placement does:

| Placement              | Result                                                 |
| ---------------------- | ------------------------------------------------------ |
| Catalog → Team         | Installs the skill in the Workspace.                   |
| Mine or Catalog → Team | Adds it to the Workspace (a copy of a personal skill). |
| Team or Mine → Catalog | Publishes it to the Site Catalog.                      |
| Catalog or Team → Mine | Copies it into your own skills.                        |

Nothing happens until you **Save**. A change you stage shows as a tile marked **Pending**:

- A Team tile has an **Access** list: **Required (always loaded)**, **On by default (members may
  turn it off)** (the default), **Available (members turn it on)** or **Hidden (only agents that
  name it)**. It tracks the latest version.
- A skill placed in the Catalog without a `kaiju.skill.yaml` gets a generated one; its **Summary**,
  **Version**, **License** and **Changelog** are editable on the tile before you save.
- A **Caution** scan needs you to tick **I've read these findings** on the tile. A **Block** scan
  says it can't be placed: the scanner still gates everything, and Save only acts as the Workspace
  admin and as the Site Registry approval for you.
- A Catalog skill that is **Deprecated** is marked as such; installing one in a Workspace asks
  **Install a deprecated skill?** first: **Install anyway** stages the install, **Cancel** stages
  nothing.
- A skill still waiting for review shows **Waiting for review**, and a tile you
  staged for removal shows **Pending removal** with **Undo removal of** _skill_.
- Anything the server would refuse (for example the skill is already there) is shown on the tile.

**Save** opens a summary of every copy, move and remove with its scan result; **Apply changes**
applies them one at a time and shows each one's result (a failure leaves the others in place), then
the columns reload. A change that fails stays staged so you can fix it and Save again; only the ones that worked
leave the staging. A move whose copy worked but whose removal of the original failed is shown as
**Partly done**, and only the removal stays staged. **Discard** clears everything you staged.

A skill placed in the Catalog becomes a new catalog skill, published by you as a Site-published
version (like a Site console edit): it is live at once, with no Registry review, and the Catalog
must not have a skill of that name yet (publish newer versions of a catalog skill with **Promote to
Site**). A skill copied into a Workspace is approved there by your Save. Every applied change is
recorded in the audit log (`quick_setup.change`), in the Workspace it touched.

## Promote to the Site

**Promote to Site** on a saved team version shows what would leave the team and sends the request
to your team admins ("they confirm before it leaves the team"). After they confirm, it is submitted
to the Site Registry, where site admins review it. Once approved it appears in every team's
Catalog.

The Site's rules need a full eval scorecard (with and without the skill) of exactly the package
you promote. A full eval you ran on the draft counts when the saved version's package is identical
to the draft's (you saved it without changing anything after the eval): the promotion records which
eval run its scorecard came from. A draft eval of a different package does not count, and neither
does an eval run in another Workspace. When the panel says the version has no scorecard, or that
its scorecard is from another package, click **Run evals of this version**: it shows the estimate
("≈ $X, ≈ N min") first, runs the full evals after you click **Run**, shows their progress, and
checks the version again when they end. The same **Run evals of v...** button sits above **Evals by
version** on the skill's page in Workspace admin (**Skills**, then the skill), for its latest
version. A budget or the Workspace's eval limit that would refuse the run says so instead of
**Run**.

Once the promotion is approved, the skill's page in Workspace admin (**Skills**, then the skill)
offers **Replace the team copy with the Catalog version** to the workspace's admins, also once the
team skill is archived: Kaiju archives the team skill (if it isn't yet) and installs the Catalog
skill with the same access, tracking its latest version.
If the Catalog skill is tagged Default, it is then installed like in every other workspace.

## Archive or rename a team skill

Workspace admins archive, unarchive and rename a team skill under **Archive or rename** on its page
in Workspace admin (**Skills**, then the skill). Each change is recorded in the audit log
(`skill.team.archived`, `skill.team.unarchived`, `skill.team.renamed`, `skill.team.replaced`).

- **Archive** takes the skill out of use: members and agents can't add it, and runs that don't pin
  one of its versions stop loading it. The skills list marks it **Archived**, and **Unarchive**
  brings it back with the access it had (Available instead, if the workspace's On by default and
  Required skills reached their limit meanwhile).
- **Rename** changes the name members and agents use. Agents that named the old name no longer get
  this skill: they get nothing by that name, or the Catalog skill that takes the name (see below). The skill's own SKILL.md keeps its old `name:` until you
  save a new version with the new name: save it from a draft that uses the new name, or the save
  starts a new skill with the old one.
- Both free the old name. A Catalog skill with that name can then be installed, and a Default one
  is installed at once: agents that name the old name then get that Catalog skill. The
  confirmation says so before you archive or rename. While the workspace has a Catalog skill installed with a name, a team skill
  can't be unarchived or renamed to it: remove that Catalog skill from the workspace first.

When one of the workspace's own skills uses a Catalog skill's name, adding that Catalog skill to
the workspace is refused with "Archive or Rename it first".

## Delete and restore a team skill

Workspace admins delete a team skill they no longer want, from the trash icon on its row in
Workspace admin → **Skills**, or with **Delete skill** on its page. Delete is not Archive:
Archive keeps the skill, its name and the members' choices for an Unarchive, and agents that pin
one of its versions keep it; Delete retires it.

The confirmation names the skill, its saved versions, its access, how many members turned it on
or off, and the agents that use it (named in their current version or draft, or given it by its
access). **Delete skill** then:

- takes it out of every list and every run, agents that pinned one of its versions included;
- drops the members' choices for it and its access (Required, On by default);
- frees its name at once: a new skill may take it, and, if the skill was in use (not archived), a
  Default Catalog skill of that name is installed, as after Archive;
- keeps every saved version, for history and the audit log.

While a promotion of the skill to the Site Catalog is open (waiting for a Workspace admin, or in
the Site Registry's review), Delete is refused: wait for the decision, or withdraw it first.
Skill drafts made from the skill stay with the members who made them; saving one after the delete
starts a new skill.

**Recently deleted**, below the list, shows the skills deleted in the last 30 days. **Restore**
brings one back archived: open it and **Unarchive** it to use it again (its access comes back as
Available, and members turn it on again). Restore is unavailable, and the row says why, while
another skill has its name (a team skill or an installed Catalog skill): rename or remove that one
first. After 30 days a deleted skill is retired for good and leaves the list; its versions stay in
the history.

Both are recorded in the audit log (`skill.team.deleted`, `skill.team.restored`).

## Back up the workspace's skills to git

Workspace admins can keep a copy of the workspace's own skills in a git repository. In Workspace
admin → **Skills**, under **Back up to git**:

1. Choose a **Git connection**. It needs **Read and write** access; set one up under **Git** first
   ([Git organizations](../admin/git-organizations.md)).
2. Enter the **Repository** (its name in that organization) and the **Branch**, then **Start the
   backup**. The repository has to exist and has to be private (or internal, where the connection
   allows that). It can't belong to a project, and it can't be one that Kaiju gets skills from.

Every version a Workspace admin approved in **Skill review** becomes a commit under `skills/<name>/`
and a tag `<name>/v<version>`. New ones follow within about five minutes. Kaiju only adds commits
and never force-pushes. When a second skill gets the name of a renamed or deleted one, its tags end
in `-r2`. Archived skills are included; deleted ones are not pushed any more, and what is in the
repository stays. Members' personal skills are never included.

Everyone who can read the repository can read the skills, so look at who that is before you start.

If a push fails, the section says why, tries again by itself and offers **Retry now**. **Turn off the
backup** stops it, as does disconnecting the git connection or deleting the workspace. Site admins
don't see the repository or its skills through this. The audit log records the change and each push by
id only (`skill.backup.*`).

### Restore skills from the workspace's backup

While the backup is set up, **Restore from the backup** brings skills back, for example one you deleted:

1. Press **Show the skills in the backup**. The list is what the branch holds now: the newest version
   of each skill.
2. Tick up to 20 skills and press **Restore as drafts**.

Each one becomes your own private draft in the Workbench, checked like an upload. Nothing is published:
open the draft and save it as a version, which is scanned and reviewed as usual. A skill whose name the
workspace already uses can't be restored, so nothing is overwritten; rename or delete that one first. A
restored skill starts a new history, so give it a version number above the last one in the backup.

## Related

- [Agents](agents.md)
- [Internet access](../internet-and-approvals/internet-access.md)
