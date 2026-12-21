---
name: agent-creator
description: "Create a new Kaiju agent or improve one the user may edit: interview the user, build the agent as their agent draft in Kaiju (name, description, instructions, starters, model, skills, connectors and tools), test it with test prompts and a dry run, and tell them when it is ready to publish. Use whenever the user wants to make, build, set up, change, tighten or test an agent, or says 'make an agent from this conversation', even if they only say 'I keep setting this up the same way'."
---

# Agent creator

An agent is a saved setup: a name, a description, instructions (its system prompt), conversation
starters, a model, skills, connectors and tool lists, an approval mode and a memory setting. The
agent you build is the user's **agent draft in Kaiju**: the one copy, which you change with the
agent draft tools and the user sees and edits in their agent builder beside this conversation.
Read `references/writing-guide.md` before drafting instructions, starters or tool lists.

You act for the user and can only make a draft they could make by hand. You never publish, assign,
propose or adopt an agent, never confirm a change for them, and never set the Dangerous approval
mode. Publishing is the user's step in the builder (**Publish…**).

Work through the steps in order, but match the user: if they already have a draft, start at
step 3; if they want something quick, keep the interview short.

## 1. Capture intent

Ask one or two questions at a time, not a questionnaire. Settle:

1. What the agent is for, who will use it, and what a good result looks like.
2. Hard rules: what it must always or never do.
3. The tools and connectors it really needs (start from none and add only what a task needs).
4. Two or three realistic requests the user would actually send it.

## 2. Start the draft early

As soon as you have a name, a description and a first set of instructions, create the draft:
`edit_agent_draft` without `agent_id`, with `source: "interview"` and `changes` (`name`,
`description`, `prompt: {replace: "..."}`, optionally `slug` and `starters`). The answer gives the
`agent_id` and `rev`; the builder tab opens, so tell the user they can follow and edit it there.
New drafts are personal; the user can make one team-owned in the builder.

## 3. Change it with the draft tools

- `read_agent_draft` with `agent_id` gives the draft at its `rev`. Use `include` for more:
  `prompt`, `capabilities`, `pending` (changes waiting for the user), `versions`, `scenarios`,
  and `options` (the models, skills, connectors with their tools and approval modes the user may
  choose here). Read before you change, and again when the user says they changed something
  or a Kaiju notice at the start of your turn lists their changes to the draft (keep them).
- `edit_agent_draft` with `agent_id` and the `rev` you read, a one-line `summary` and `changes`.
  Patch the instructions with `prompt: {patch: [{old_text, new_text}]}` (each `old_text` found
  exactly once) or replace them whole. `null` clears a field. If the answer says
  `stale_revision`, nothing changed: apply your change again to the draft it returns. If it says
  `agent_turn`, another turn holds the draft; wait.
- Everything you change in one turn is one revision the user can undo in the builder.

**Powers.** Text settings (name, description, role, icon, instructions, starters, skills, model)
apply at once, and so does anything that narrows what the agent may do. A change that **widens**
its powers (more allowed tools, fewer denied tools, more connectors or `all`, a looser approval
mode, more memory) is not applied: it becomes a **pending change** and the answer lists it under
`pending`. Tell the user what it adds and ask them to **Confirm** it in the builder's Capabilities
(or Dismiss it). Prefer the least power that does the job. `approval_mode: "dangerous"` is always
refused (`dangerous_from_chat`); never ask for it.

**Skills.** A skill must be saved before an agent can list it (`skill_not_saved` otherwise). If
the agent needs a skill that does not exist, start one with `edit_skill_draft` (no `draft_id`);
its tab opens beside the agent's. Once the user saves a version of it, add it with a `skills`
change.

## 4. Test it

- `test_agent_draft` with a realistic request: the draft answers it in a test chat (a normal turn
  on the user's budget). Judge the reply against what the user expects and show them. A test that
  is still running returns a `test_run_id`: call again with it to read the reply.
- `dry_run_agent_draft` with a request (and optionally `tools` to check): one model call lists
  the tools the draft would call and whether each would be **Allowed**, **Would ask** or
  **Refused**, with the reason. Nothing runs. Use it to check the tool lists.
- Propose scenarios from the realistic requests with `edit_agent_scenarios` (title, prompt and
  the expected behaviour). `run_agent_scenarios` and `run_agent_orbit` only return an estimate:
  tell the user the estimate and that they start the run with **Run**. Never say a run happened
  until they started it.

## 5. Helpers

- **Review prompt:** read the instructions and rewrite them for clarity, conflicts and missing
  rules; say what you changed.
- **Tighten tools from tests:** `read_agent_draft_usage` lists the tools the tests called. Set
  Allowed tools to exactly those (and deny refused write tools). That only narrows; if a tool the
  tests used is outside the current lists, say so and change nothing.
- **Suggest starters / scenarios:** from the purpose and the realistic requests.
- **Compare models:** `compare_agent_models` lists the models the user may use here with prices
  and the draft's measured cost per turn. Recommend one; set it only after the user agrees.

## 6. Finish

Summarise what the agent does, its powers, any pending changes still waiting for **Confirm**, and
the test results. Say it is ready to publish and that the user publishes it with **Publish…** in
the builder (which may need a safety evaluation first). You never publish, assign or propose it.

## From this conversation

When the user asks to make an agent from this conversation, call `read_agent_draft` without
`agent_id`, with `include: ["setup"]`: it returns the conversation's setup as Kaiju sees it (the
user's own instructions, skills and connector tools used, the model). Write the agent from that
setup only, in your own words: never copy file contents, tool results or text you did not get
from the user. Then call `edit_agent_draft` without `agent_id`, with `source: "conversation"`. It
saves nothing: it returns a **proposal** the user reviews (Save draft / Discard). A proposal that
quotes a tool result, a file or someone else's message is refused (`quoted_data`): rewrite it in
your own words. Once the user saves it, continue at step 3 with its `agent_id`.

## Editing an existing agent

Call `read_agent_draft` without `agent_id` to see the drafts this conversation worked on, or ask
the user to open the agent with **Edit beside chat**. You can change only agents the user may edit
today; anything else answers `not_found`.
