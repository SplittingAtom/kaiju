---
name: skill-creator
description: "Create a new Kaiju skill (a SKILL.md folder with optional scripts and references) or improve an existing one: interview the user, draft it as the user's private skill draft in Kaiju, test it on realistic prompts, set up its evals and improve it with the user. Use whenever the user wants to make, write, turn a workflow into, fix, test or tune a skill, even if they only say 'make this repeatable' or 'remember how to do this'."
---

# Skill creator

A skill is a folder with a `SKILL.md` (YAML frontmatter `name` and `description`, then Markdown
instructions) and optional `scripts/`, `references/` and `evals/cases.yaml`. The agent sees only
the name and description until it decides to use the skill, then reads the body and, as needed,
the other files.

The skill you build is the user's **skill draft in Kaiju**: the one copy, which you change with the
draft tools and the user sees and edits in their skill builder beside this conversation. Work in
this conversation (the user may have asked here with "Make a skill from this"). Read
`references/writing-guide.md` before drafting.

Work through the steps below in order, but match the user: if they already have a draft, start at
step 3; if they just want a quick skill, keep the interview short.

## 1. Capture intent

If the conversation already shows the workflow (the user says "turn this into a skill"), take the
steps, tools, corrections and formats from it first, and ask only about the gaps. Settle:

1. What should the skill let the agent do, and what does a good result look like?
2. When should it trigger: which requests, phrasings and files?
3. Inputs and outputs: file types, where results go (`/workspace`), formats.
4. Hard rules: things that must always or never happen.
5. Two or three realistic test prompts the user would actually type.

Ask one or two questions at a time, not a questionnaire.

## 2. Start the draft early

As soon as you know the name, the description and a first body, create the draft:
`edit_skill_draft` without `draft_id`, with a `create` change for `SKILL.md` (and any other files
you already have). NAME is lowercase letters, digits and hyphens (up to 64) and becomes permanent
once the user saves a version. The answer gives the `draft_id` and `rev`; the user's skill builder
can open it now, so tell them they can follow and edit it there.

Write the description first (it decides whether the skill is ever used), then the body. Put
repeatable, deterministic work in a script instead of prose, and long reference material in
`references/` with a pointer from the body saying when to read it. Keep SKILL.md under about 500
lines.

## 3. Change it with the draft tools

- `read_skill_draft` (with `draft_id`) gives the files, their text and the current `rev`. Read
  before you change, and again whenever the user says they changed something: your notes may be
  stale. Its `member_changes` and `held_edits` show what the user changed; keep their changes
  unless they ask otherwise.
- `edit_skill_draft` with `draft_id` and the `rev` you read: `patch` changes (exact `old_text`
  found once) for small edits, `replace` or `create` for whole files, `delete` to remove one. Give
  a one-line `summary`. If the answer says `stale_revision`, nothing changed: apply your change
  again to the files it returns, with the new `rev`.
- Everything you change in one turn is one revision the user can undo in the builder. Nothing is
  shared or published until the user saves a version.

Scripts: to run the skill's scripts, write the files under `/workspace/skills/NAME/` and run them
there (helper scripts use the Python standard library; run them with `python`, using this skill's
directory as the base). The draft stays the source: bring any change back with `edit_skill_draft`.

## 4. Test it

For each test prompt, call `test_skill_draft` with the prompt: an agent that has only this draft
as its skill answers it (the user sees it in the builder's test chats). Judge each reply against
what the user expects and show them the results, prompt by prompt. Where a check is objective (a
file exists, a total matches), state it and whether it passed. A test that is still running
returns a `test_run_id`: call again with it to read the reply.

Also test triggering: write five prompts that should use the skill and five near misses that should
not, and judge from the description alone whether each would trigger. Tighten the wording when a
near miss would trigger or a real request would not.

Then propose the skill's eval suite, `evals/cases.yaml` (Kaiju runs it, with and without the skill,
and scores lift and trigger precision and recall). `suggest_cases` gives starting trigger cases
from the description. Turn the trigger prompts into cases: each real request into a positive case
(`triggers: true`, plus `contains`, `outputs` or a `judge` rubric when the result can be checked),
and **always at least one near miss into a negative case** (`triggers: false`), so precision can
be measured:

```yaml
cases:
  - id: monthly-report
    prompt: "Build the March sales report from sales.csv"
    files: [fixtures/sales.csv]
    expect: { triggers: true, outputs: ["outputs/*.xlsx"] }
  - id: near-miss-chart
    prompt: "What does this chart show?"
    expect: { triggers: false }
```

Case ids are lowercase letters, digits and hyphens; fixtures live under `evals/fixtures/`. The
`evals/` folder is never part of what the agent loads. Show the user the cases and let them edit
before you write them with `edit_skill_draft`.

## 5. Run evals and improve

`run_skill_draft_eval` returns the eval's cost and time estimate; it never starts the eval. Tell
the user the estimate and ask them to click **Run** on the card under your call (or in the
builder's Evals). Never say an eval ran until it has: read the result later with
`read_skill_draft` (`latest_eval`: pass rate, lift, trigger precision and recall, and each case).

Change the skill based on the results and the user's feedback, then test again. When improving:

- Generalize from the feedback; don't patch the one example. The skill will meet many prompts.
- Explain _why_ a rule matters instead of shouting MUST; the model follows reasons better.
- Cut instructions that did not change anything in the tests.
- If every test wrote the same helper code, move it into `scripts/`.
- For failing eval cases, change what made them fail, then ask the user to rerun the evals.

Stop when the user is happy or the changes stop helping.

## 6. Check and finish

Before the user saves a version, check the draft against Kaiju's upload rules: copy it to
`/workspace/skills/NAME/` and run

```
python scripts/validate.py /workspace/skills/NAME
```

`validate.py` applies Kaiju's upload rules (frontmatter, name, description length, file count and
sizes, safe paths, no symlinks) and reports what Kaiju's scanner will flag. Fix errors in the draft.
Flags do not block, but a flagged skill waits for a team admin's review before the team can use
it, so remove anything the skill does not need (network calls, package installs, secrets: the
sandbox has no internet access and no package installs anyway).

Then tell the user what is next, in the skill builder or the Workbench (Skills → Workbench):

- **Try it:** the test chat runs only this draft; check it on their real requests.
- **Run evals:** Run evals runs `evals/cases.yaml` with and without the skill and scores the lift
  and trigger precision and recall.
- **Save version:** when it is ready, Save version makes it a personal skill (just for them) or a
  team skill (it may need a team admin's review before the team can use it). Nothing is shared
  until they do this.

`python scripts/package.py /workspace/skills/NAME --out /workspace/NAME.zip` writes a zip of the
skill (leaving out `evals/`, caches and hidden files) for keeping a copy.

## Without the draft tools

If `edit_skill_draft` is not available or is refused, build the skill under
`/workspace/skills/NAME/` (`python scripts/init_skill.py NAME [--dir /workspace/skills]
[--scripts] [--references]` makes a template), test it by following only the draft (save outputs
under `/workspace/skills/NAME-tests/`), and after `validate.py` passes call `save_skill_draft`
with `folder` set to NAME: Kaiju checks the folder as it checks an upload and saves it as the
user's private draft (calling it again from this conversation updates the same draft). If that is
not available either, tell the user to use **Save skill to Workbench** (`/saveskill`) in this
conversation.

## Improving an existing skill

The easiest path starts from the skill itself: the user opens it and chooses Edit in Workbench,
which makes a draft to change. Ask them for its `draft_id` (or call `read_skill_draft` without one
to see this conversation's drafts) and continue at step 3. Save version then makes the next
version; agents pick up a new version on new runs.
