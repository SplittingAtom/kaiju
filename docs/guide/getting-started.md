---
title: Getting started
summary: How to sign in to Kaiju, pick a workspace and have your first conversation with an agent.
section: Getting started
order: 1
audience: member
---

Kaiju is your organization's own place to work with AI agents. Each conversation runs an agent in a
private, isolated sandbox that can read and write your files, run code, use the tools your team
connects, and ask you before it does anything that needs your say-so. This page gets you from the
sign-in screen to your first answer.

## Sign in

Open your organization's Kaiju address. The sign-in page is one panel in your site's colours and
logo, titled **Sign in to Kaiju** (your site may show its own name instead of Kaiju). From the top:

- your **Email** and **Password**, then **Sign in**, and the **Forgot your password?** link;
- below an **or** line, the other ways to sign in, when your site offers them:
  - **Sign in with _your organization_** (for example "Sign in with Contoso"), one button per
    organization account your site accepts: you sign in on your organization's page and come back
    signed in. See [Signing in with your organization](getting-started/single-sign-on.md), also
    for linking it to an account you already have;
  - **Sign in with a passkey**, if you have saved one (shown when your browser supports passkeys).

If your account has two-factor sign-in turned on, the panel then asks for your **Authenticator
code** (six digits) and **Verify**. Forgot your password? **Forgot your password?** opens **Reset your password**: enter your
**Email** and press **Send reset link**. If the address has an account, a link is on its way (it
works for 30 minutes); it opens **Choose a new password** (**New password**, **Confirm password**,
**Change password**) and then **Password changed** signs you out everywhere so you sign in again with the new
password. A link missing its code shows **Link not valid** with a link to request a new one. Messages about a failed sign-in show at the top of the panel.

There is no open sign-up. You join through an invitation, or through your organization's sign-in
when your organization has given you access to Kaiju. With an invitation: the link in the invitation email opens
**Join Kaiju**, where you enter your **Name**, a **Password** (at least 12 characters) and
**Confirm password**, then press **Create account**; you can add a passkey after signing in. When
your site requires single sign-on, the page offers your organization's sign-in instead. If the page says
**Invitation not valid**, ask whoever invited you to send a new one.

## Pick your workspace

A **workspace** is where a team works: its people, conversations, projects, agents and settings.
Most people belong to one. If you belong to several, the **Workspace** switcher at the top of the
Workspace Rail shows the current one, with an icon for your role (hover it to read "Member", for
example); open it and pick another from
**Your workspaces**. Only one workspace is active at a time, and everything you see (threads,
files, agents, memory) belongs to it. If Kaiju says "You are not in any team yet", ask an admin to
add you. See [Workspaces, My files and projects](files/workspaces-and-projects.md).

If a workspace shows the banner "This workspace will be deleted on _date_", a site admin has
scheduled it for deletion: it is read-only until then, and **Export my data** in the banner
downloads your own conversations. See
[When a workspace is deleted](reference/retention-and-deletion.md#when-a-workspace-is-deleted).

## Have your first conversation

1. Press **New conversation** at the top of the Workspace Rail (or Ctrl+Shift+O, Cmd+Shift+O on a Mac).
2. Type what you want in the message box at the bottom and press **Enter**. Shift+Enter adds a new
   line. Under the box you may see suggestions to start from: the agent's own starters and, when
   your workspace has them on, [Smart Starters](chat/smart-starters.md).
3. The agent answers as it works. Tool calls (reading a file, running a command, calling a
   connector) appear as cards in the answer; open one to see what it did. A running card counts
   its time in tenths of a second; the count pauses while the call waits for your approval, and a
   finished card shows how long the tool itself ran (4.8 s, 1 min 12.3 s).
4. If the agent needs your permission, an approval card ("Approval needed to run …") appears
   with **Allow** and **Deny**. See [Approvals](internet-and-approvals/approvals.md).
   If it needs a choice only you can make, it asks with an answer card: see
   [Answering the agent's questions](chat/answering-agent-questions.md).
5. Press **Stop** (Ctrl+. or Cmd+.) to stop a run at any time.

The first message of the day can take a little longer: Kaiju wakes your sandbox, which sleeps when
you are away. Your files are kept while it sleeps.

## Good first things to try

- Attach a spreadsheet with **+** → **Attach files** and ask for a summary and a chart.
- Ask the agent to write a short note to a file in **My files**, then open it from the Workspace Rail.
- Pick another model or thinking level in the composer's toolbar. See [Models](models.md).
- Press Ctrl+K (Cmd+K) to search actions, threads, files and notes.

After an update, a **What's new** dialog may greet you with what changed since you last
looked; **Got it** closes it. See [What's new](whats-new.md#the-whats-new-dialog).

## Where to go next

- [The Kaiju screen](getting-started/layout.md): the Workspace Rail, the conversation and the canvas.
- [Writing messages](chat/composer.md): slash commands, attachments and mentions.
- [The Threads panel](chat/threads-panel.md): finding, filing and exporting conversations.
- [Answering the agent's questions](chat/answering-agent-questions.md): the answer card.
- [Glossary](glossary.md): the words Kaiju uses.
- [What's new](whats-new.md): what changed in the latest release (also **Profile** → **What's new**).
