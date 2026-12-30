---
title: Answering the agent's questions
summary: When the agent asks you something with an answer card (choices, yes or no, a short text, Other), how to send or skip your answers, what each state of the card means, the time limit and Answer anyway, who can answer, runs nobody is watching, and what is recorded.
section: Chat and threads
order: 6
audience: member
---

Sometimes the agent cannot go on without a choice only you can make: which region, which tables,
whether to overwrite a file. Instead of writing the question in its answer and stopping, it can
ask you with an **answer card**: one to four questions, each with its own controls, on the tool
call's card in the conversation. The run waits for you, and the agent gets your answers back as
they are, so a question with several parts never comes back half answered.

## The answer card

The card says "_Agent_ asks you" (the conversation's agent) and how long it still waits ("waits
28 min"). Under an optional heading come the questions, each with its prompt in bold, sometimes a
one-line hint, and its controls:

- **One choice**: radio buttons, each option with its label and sometimes a description line.
- **Several choices**: checkboxes, sometimes with how many you may pick ("choose up to 2").
- **Yes or no**: two radio buttons (the agent may name them, for example **Overwrite** and
  **No**).
- **A short text**: a one-line box, or a box of three lines for a longer answer.
- **Other**: on a choice question, a last option **Other** with a text box. Picking **Other**
  turns the box on and puts the cursor in it; type your own answer there.

Each question says whether it is **(required)** or **(optional)**. The card only ever shows the
words the agent chose for you to read: never its internal names for the questions or options.

## Send or skip

- **Send answers** turns on once every required question has an answer. An optional question you
  leave empty is sent as "no answer". If an answer does not fit (more choices than allowed, an
  empty **Other** box), the question says why.
- **Skip** sends no answers: the agent decides itself and says what it assumed.
- **Type a message instead.** While the card waits, a message you send from the message box
  answers the questions in your own words, and the run goes on (it is not queued behind the
  run). The message box says so: "Enter answers the agent's question with your message".

Pressing Enter in a one-line box never sends the card; only **Send answers** does.

## What the card shows afterwards

The card keeps its result, also after you reload the page or open the conversation elsewhere:

- **You answered**, with each question and your answer.
- **You skipped these questions; the agent decided itself.**
- **No answer within _N_ minutes; the agent went on without it.**, with **Answer anyway** (see
  [Time limit](#time-limit)).
- **You answered after the time limit; your answers went to the agent as a message.**, with each
  question and your answer.
- **The run ended before you answered.** You pressed Stop, the run failed, or the sandbox was
  lost before you answered.
- **You replied in the conversation.** You typed a message instead of using the card.
- **Kaiju did not show these questions: _reason_.** Kaiju answered for you without showing the
  card, for example because nobody was there to answer (see below), because the agent asked too
  many questions in one run, or because a question looked like a request for a password, token or
  key. Never give those in a conversation: connectors sign in with **My connectors**.

If you answer in one browser tab, the card in your other tabs shows your answers too.

## Finding the card

When the card appears, a screen reader announces "The agent asked you _N_ questions" without
moving the cursor out of the message box, so your typing is never interrupted. The status panel
above the message box says **Waiting for your answer**; its **Show** button, or **Ctrl+Alt+A**
(**Cmd+Option+A** on a Mac) from the message box, takes you to the card's first control. The
conversation's edge glows gold while the card waits (see
[When the conversation waits for you](composer.md#when-the-conversation-waits-for-you)), the
conversation's dot in the **Threads** panel turns amber, and while the browser tab is in the
background its title starts with a mark. Kaiju sends no notification or email for a question.

## Time limit

A question waits 30 minutes by default; a Site admin can set it from 1 to 60 minutes
(**Agent question wait** in System settings, see
[System](../admin/site-admin.md#system)). While it waits, the agent's sandbox stays awake and the
time counts toward the run's time limits, as an approval does. When the time is up, the agent
goes on without your answer and the card says so; the screen reader tells you when 5 minutes and
1 minute are left.

### Answer anyway

A card that timed out keeps an **Answer anyway** button, so you never have to type your answers
again. It opens the questions once more, with whatever you had already picked before the time ran
out. Answer them and press **Send as a message** (**Cancel** closes the questions again): your
answers go to the agent as your next message in the conversation, in the same form the card
would have sent them, and the card then shows **You answered after the time limit** with each
answer. Your message itself shows as "Answers to the agent's questions, sent after the time
limit"; the card holds the answers. If the agent is still busy with the run, the message waits in
the queue like any other message.

The agent reads the message as your answer, but it has already gone on without it, so it may
need to redo part of its work. Answer anyway is not offered on a card whose run ended before you
answered, nor to people reading a shared conversation.

## Who answers

Only you, the person whose message started the run, can answer. Others who can read a shared
conversation (a project's members, your team) see the questions and "Waiting for _name_ to
answer", then the answers, but never the controls. A forked or copied conversation shows the card
as it was, never answerable.

## Runs nobody is watching

In scheduled runs, skill evals and agent test scenarios nobody can answer, so Kaiju declines the
questions at once and the agent decides itself; a scheduled run lists them with its skipped
actions. Runs in **Auto** approval mode do ask: you are usually watching them.

A workspace admin can stop agents from asking questions with a team deny rule for the `ask_user`
tool. Questions a connector asks during one of its tool calls are different: see
[When a connector asks you for input](../connectors-and-apps.md#when-a-connector-asks-you-for-input).

## What is recorded

Your answers are part of the conversation: the agent receives them, and the card shows them for
as long as the conversation is kept. The audit log records only that questions were answered,
skipped, timed out or declined, by whom and how many there were, never the questions or your
answers.

## Related

- [Writing messages](composer.md)
- [Approvals](../internet-and-approvals/approvals.md)
