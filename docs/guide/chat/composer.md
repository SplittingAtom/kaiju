---
title: Writing messages
summary: How to send messages, where the cursor starts, the suggestions in a new conversation, attach files, mention files, use slash commands, ask Kaiju to learn from the conversation, stop or steer a run, what the gold and red glow around the conversation (and the green and red glow on the collapsed conversation's strip) mean, what a failed or stopped run shows on its answer, and rate an answer.
section: Chat and threads
order: 1
audience: member
---

You talk to the agent through the message box at the bottom of the conversation, called the
composer. This page covers sending, attachments, mentions, slash commands, stopping and steering a
run, and what you can do with an answer once it arrives.

## Send a message

Type and press **Enter** to send; **Shift+Enter** adds a new line. While the agent is still
working, the **Send** button gives way to two buttons in the message box:

- **Queue** (or Enter) queues your message: it is sent when the current run ends.
- **Steer** (Ctrl+Shift+Enter, Cmd+Shift+Enter on a Mac) passes your message into the running
  agent at its next safe point, without waiting for the run to end.

Queued messages show as chips in the status panel, in the order they will be sent. Click a chip to
edit its text, its **×** (**Delete queued message** _N_) removes it, and its grip (**Move queued
message** _N_) reorders it by dragging or with the arrow keys, Home and End. **Pause the queue**
holds the queued messages after the current run; **Resume queue** sends them again. Stop also
pauses the queue ("Queue paused.").

**Stop** (Ctrl+. or Cmd+.), in the status panel above the message box, stops the run. The panel
is one line tall until queued messages need room below it, and shows what the run is doing: the agent's icon (hover over it or Tab to it for the agent's name),
the time since the run started and what the agent is doing now, such as "Thinking" or "Running
tool bash". The model is the one in **Model for this conversation** below the message box.

In an empty box, the Up arrow edits your last message. Ctrl+/ (Cmd+/) puts the cursor in the
message box from anywhere.

The cursor is already in the message box when the page opens, when you start a **New
conversation** and when you open a conversation from the **Threads** panel, so you can type
straight away. It stays where it is while a dialog or menu is open or when you are typing in
another field, and on a phone or tablet the keyboard doesn't open by itself when the page loads.

When the page loads on a conversation (a link or a reload), or you go from a new conversation to
another one by Back or Forward, a notification in the bell, a search result or the command
palette, the message box reads "Opening the conversation…" and is greyed out until that
conversation has loaded; on a slow connection that can take a few seconds. (Coming from another
conversation, that one stays on screen until the next has loaded.) Until then it takes nothing:
you can't type, pick a model or agent, or use the **+** menu, and no starter suggestions or
**Add to a project** are offered. A file or item dropped on the box, an item picked in an app in
the Workspace Rail, or a file you **Mention in message** from the Workspace Rail is refused with a note
asking you to try again once the conversation shows. Opening a conversation from the Threads
panel switches straight to it, without this step.

- If the conversation can't be loaded because of the connection, the box says so and offers
  **Try again**; it stays greyed out meanwhile.
- If loading takes more than about ten seconds, the box says it is still opening and offers
  **Reload**.
- **Start a new conversation** in the box, **New conversation** in the Workspace Rail or its shortcut
  stops waiting and gives you an empty new conversation, with the cursor in its message box.
- A conversation that doesn't exist or that you can't see shows a notice in the Workspace Rail, and
  the message box starts a new conversation.

## Suggestions in a new conversation

Under the message box of a new conversation you see the agent's own **Conversation starters**
(a starter sends its text at once), or a few general suggestions when the agent has none. When
your workspace has Smart Starters turned on, up to four more chips follow under **Suggested in
this workspace**: requests several members of the workspace made recently, reworded into a
general starter, and the projects, project files and connectors the workspace uses most. You only
see a project, file or connector you can open yourself. A Smart Starter chip puts its text in the
message box and moves the cursor there; nothing is sent until you press **Enter**. The
suggestions step aside as soon as the box holds text. Rewording the requests is a model call the
workspace pays for, not you or any admin: it shows on the Usage page as **Smart Starters
(Workspace)**. How they are made, what is sent to the model provider and how to keep your
conversations out: [Smart Starters](smart-starters.md).

When you add files, `@` files or tables from a connector's picker to a new conversation, these
chips give way to up to four under **Suggested for your attachments**, which suggest what to ask
about what you attached; remove the last attachment and the usual ones come back. See
[Suggestions for your attachments](smart-starters.md#suggestions-for-your-attachments).

## When the conversation waits for you

The edge of the conversation glows gold while the agent is stopped waiting for you: an approval
to decide ("Waiting for your approval", see [Approvals](../internet-and-approvals/approvals.md)),
a question of the agent's to answer ("Waiting for your answer", see
[Answering the agent's questions](answering-agent-questions.md)), an interrupted answer to **Retry from last entry** or **Continue without retry**
("Interrupted"), or a paused queue to resume
("Queue paused."). The glow stays until you respond. After a run fails, the edge glows red until
you send your next message or press **Retry** on the failed answer (see
[When a run fails or stops](#when-a-run-fails-or-stops)). The words always stay on screen
too; with reduced motion turned on in your system settings the glow doesn't pulse.

When you collapse the conversation to its strip on the right (Ctrl+Shift+. or Cmd+Shift+.), the
strip glows instead: steady green while the agent works, pulsing green while it waits for you, and
red that flashes briefly and then stays after a failure, each with its word on the strip. See
[Collapsing the columns](../getting-started/layout.md#collapsing-the-columns).

## The composer toolbar

- **+** opens **Attach files**, your **Connectors** for this conversation, **Memory** (**Learn
  from this chat**, see [Memory](../memory.md#learn-from-this-chat)) and **Skills**. Apps are not
  in it: an app card opens when the agent calls its tool, and picker apps run in their own
  sections of the Workspace Rail (**Mod+Shift+X**). See [Connectors and apps](../connectors-and-apps.md#apps-in-answers). A
  dot, spinner or number on **+** shows where Learn is for this conversation; the red dot appears
  only once the conversation uses more than 30% of its context window.
- **Shared folders** (the folders icon) chooses which shared folders the agent can read in this
  conversation; the number on it is how many are attached. See
  [Attach a shared folder](../files/workspaces-and-projects.md#attach-a-shared-folder).
- The agent picker chooses which agent answers. Once the conversation has started, the agent is
  fixed and the picker goes away; only **Dangerous**, **Suspended** or **Archived** shows below
  the message box when that applies. While the agent works, its icon leads the status line above
  the message box. See [Agents](../agents/agents.md#pick-an-agent-for-a-conversation).
- **Model for this conversation** and the thinking level. See [Models](../models.md).
- The project control ("Add to a project", or the project's name) on a conversation not started
  yet. See [Workspaces, My files and projects](../files/workspaces-and-projects.md).
- The mic (**Dictate**) turns speech into prompt text. See [Dictate a message](#dictate-a-message).

## Dictate a message

Press the mic (**Dictate**) beside the send button and speak; press it again (**Stop dictation**)
to stop. What you said is added to the end of what you had typed. Nothing is sent until you send
it, so you can correct the text first. Sending, steering or queueing the message also stops
dictation.

Who turns your speech into text depends on your Site's **Dictation** setting:

- **Browser** (the usual setting): your browser's own speech recognition, and the words appear
  as you speak. Kaiju never receives the audio, but your browser may send it to its vendor:
  Chrome and Edge do. Browsers without speech recognition show no mic.
- **Site model**: the composer records you and, when you stop, sends the recording to the
  transcription model your Site chose. While you record, the composer says **Recording… press the
  mic again to stop. The audio goes to the Site's model (**_model_**)**, then **Transcribing with
  the Site's model…** until the text appears. A recording is at most 2 minutes (recording stops
  by itself then) and 4 MiB. It goes through Kaiju's model gateway, like your conversations'
  model calls, and is charged to your model budget by the minute of audio (it shows as
  **Dictation** in usage). Kaiju stores neither the recording nor the text: they are not kept in
  any conversation, log or file until you send the message. If your budget is used up, the model
  does not answer or your browser cannot record audio, the composer says so; your browser's own
  speech recognition is not used instead.

## Attach files

Use **+** → **Attach files**, or drag files onto the composer. By default a file may be up to
100 MiB, a message up to 500 MiB and 100 files; your site can set lower limits. The agent finds
attached files under `uploads/` in your sandbox and can read them but not change them; ask it to
save a changed copy elsewhere.

## Mention a file

Type **@** and part of a file's name, then pick the file from the list (arrows, then Enter or Tab,
or a click; Escape closes the list and leaves what you typed). You can also drag a file from the
Workspace Rail onto the composer, or use **Mention in message** in a file's **⋯** menu. Each way
adds the same file chip above the message box and removes the `@…` you typed: the chip shows the
file's workspace path (hover for where the agent finds it) and **×** removes it. With the message
box empty, Backspace removes the last chip. A file is only mentioned once, a message can mention
at most 20 files, and folders can't be mentioned. When you send, the agent is told each
mentioned file's full path. Text you type or paste yourself, such as `@notes/todo.md`, stays
plain text.

When a file is open in the canvas, the composer shows a removable
"Viewing _file_" chip: the agent is told which file you are looking at and proposes changes to it
for you to review instead of writing it directly. See [Editing files](../files/file-editor.md).

## Slash commands

Type **/** at the start of the message box. A command that cannot run says why and is never sent
as a message.

| Command                                       | What it does                                       |
| --------------------------------------------- | -------------------------------------------------- |
| `/new`                                        | New conversation                                   |
| `/files`                                      | Open My Files in the Workspace Rail                |
| `/model <model>`, `/thinking <level>`         | Change the model or thinking level                 |
| `/compact`                                    | Compact this thread (summarise older turns)        |
| `/session`                                    | This conversation's details and usage              |
| `/export`                                     | Download this conversation as Markdown             |
| `/copy`                                       | Copy the branch on screen as Markdown              |
| `/regenerate`, `/regenerate-with <model>`     | Regenerate the last answer                         |
| `/fork`                                       | Fork to a new thread                               |
| `/rename`                                     | Rename the conversation                            |
| `/pin`, `/unpin`                              | Pin or unpin the thread in the Threads panel       |
| `/move <project>`, `/folder <folder>`         | Move to a project, save to a folder                |
| `/archive`, `/unarchive`, `/share <with>`     | Archive, unarchive or share the thread             |
| `/skill`, `/saveskill <skill>`                | Make a skill from this conversation, or save it    |
| `/agent`, `/agentfromthis`                    | Build an agent, or make one from this conversation |
| `/learn`, `/learn all`                        | Learn from this chat (new messages, or rescan)     |
| `/stop`                                       | Stop the run                                       |
| `/search`, `/shortcuts`                       | Open search or the keyboard shortcuts              |
| `/memory`, `/schedules`, `/agents`, `/skills` | Open My memory, My schedules, Agents or Skills     |

The agent's own software (Pi) has commands of its own; Kaiju never passes one to it. Some of its
words open the Kaiju command they match (`/name` renames, `/clone` forks, `/hotkeys` shows the keyboard shortcuts,
`/resume` opens the command palette); the others (such as `/settings`, `/tree`, `/login` or
`/reload`) show in the **/** menu as one unavailable row that says why Kaiju does not offer them.
Start a message with a space to send such a word as text.

### Connector prompts

Some connectors offer ready-made prompts. When a site admin approved one and your workspace admin
turned it on, it appears in the **/** menu after the commands above as `/<connector>-<prompt>`
(for example `/catalyst-summarize`), with its title and the connector's name. Picking it opens a
short form with the prompt's fields; required ones are marked **(required)**, and the connector
may suggest values as you type. **Insert into message** asks the connector for the prompt's text
and puts it in your message box. Nothing is sent: read the text, change it if you like, and send it
as your own message. The agent sees only that message, never the prompt itself.

Kaiju inserts text only. A prompt that includes a file, an embedded resource, an image or an
answer written as the assistant says so ("Kaiju inserts text prompts only.") and inserts nothing;
so does one longer than 64 KB. For a connector that needs your key or sign-in, connect your
account first in **Profile → My connectors**.

## Working with an answer

- **Copy** copies the answer's text. **Edit** changes one of your messages and runs it again;
  **Regenerate** and **Regenerate with…** (another model) ask again. Each of these starts a new
  version at that point; the arrows ("Previous version", "Next version") switch between them.
  See [Sharing, forks and the conversation tree](sharing-and-branches.md).
- **Show details** opens the steps behind an answer: reasoning and tool cards. Ctrl+Shift+D
  (Cmd+Shift+D) shows or hides all details.
- A tool card's header shows the tool, its input, its status and its time: while it runs, a
  counter in tenths of a second (once a second if your system asks for reduced motion), paused
  while the call waits for approval; when it is done, how long the tool ran, without the approval
  wait. A conversation you open again later times each card from the agent's own record, which
  includes any approval wait. Older conversations show their durations in tenths too.
- When an agent runs a script ([Codemode](../agents/agents.md#codemode)), the script's card lists the
  calls it made under it, each with its own card, input, status and any approval. With more than
  five calls, only those that asked, were refused or left something for you show; **Show all _N_
  calls** opens the rest. **Did not finish** marks a call the script ended without. A conversation
  you open again later keeps the calls, their inputs and how each ended, not what each one returned
  (that went to the script; its own output is on its card). People you share the conversation with
  see the same calls.
- When an agent reads a connector's resources (documents, schemas, files the connector publishes),
  the card says what it did instead of the tool's name: **Read** _name_ from _connector_,
  **Listed resources** of _connector_ or **Listed resource templates** of _connector_. Open the card to see the resource's URI, and its type, size
  and last change when a listing earlier in the conversation gave them, and what the model got:
  all of the text; for a long text, the start and the end (about 20 KB) with the full text saved
  in the sandbox; a file saved in the sandbox for other binary content (or, when the sandbox could not
  save it, "Not sent" with the reason); or the image, as a small
  picture. A listing's card shows how many it found. When the agent reads the same resource again
  and gets different content, the card says "Changed since an earlier read in this conversation".
  A read opens nothing else: connector pages are never shown as web pages.
- Answers that include an app show only the app; the rest is behind **Show response**. See
  [Connectors and apps](../connectors-and-apps.md).

## When a run fails or stops

How a run ended shows on the answer it left, under whatever it had written so far: text and tool
cards stay, and screen readers hear that answer as incomplete. When the run wrote nothing yet, an
empty answer under your message carries it.

- **The run failed** (the model gave an error or took too long, the sandbox could not start, the
  agent refused): a red box says what happened in a sentence or two, for example "The run failed:
  The model took too long to answer." **Retry** asks again as a new version of that answer; the
  failed version stays, and the arrows switch between them. When the workspace's storage was lost,
  the box also offers to rebuild it.
- **A budget stopped the run**: a yellow box, "The run stopped after its last step: …", with
  **Retry**. The status panel above the message box offers no **Continue** after a budget stop:
  when the conversation also waits on an interrupted run, the panel shows the budget notice
  (for example "Your monthly model budget is used up: …") where **Continue without retry** was, and keeps
  **Retry from last entry**.
- **You pressed Stop**: a quiet "Stopped." under the answer, without Retry. When you stopped the
  run before it wrote anything, a thin **Stopped** line sits under your message instead.

**Details** in the box shows the error code, the model and a **Reference** (the run's id): quote
them to an admin who looks into it. Kaiju never shows technical traces or the model provider's
raw answers there. Someone you shared the conversation with sees the same box, without Retry.

A lost connection to the live stream ("Reconnecting to the live stream…", "Live updates stopped")
and a Workspace budget that is nearly or fully used are about the whole conversation, not one
answer: they stay as boxes above the message box.

## Rate an answer

**Good answer** (thumbs up) and **Bad answer** (thumbs down) sit under each answer. The thumb you
clicked turns solid to show your rating; click it again to clear the rating (it goes back to an
outline). After a thumbs down, **What went wrong?** offers "Wrong or made up", "Didn't
follow instructions", "Unsafe", "Too slow" or "Other", with an optional comment. In your own
conversation you can also **Share as an eval case…**: the agent's owner gets a copy of that answer
to improve the agent, never your name. Your shared cases are listed in **Profile → My shared
cases**, where **Withdraw** deletes the copy.

## When the conversation gets long

The context gauge under the composer shows how much of the model's context window the thread
uses. Click it to see exactly what the model was sent last time, section by section (only you, the
owner, can see this): see [The Context panel](context-panel.md). When it fills up, Kaiju compacts older turns into a summary; you can also do
it yourself with **Compact now** or `/compact`.
