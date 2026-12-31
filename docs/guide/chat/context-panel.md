---
title: The Context panel
summary: How to see exactly what the model was sent in a conversation, read it formatted or raw, filter it by kind, collapse sections, check how many tokens memories use, download it, and read the conversation's stats (turns, tool calls, tokens, reasoning, timing).
section: Chat and threads
order: 4
audience: member
---

The Context panel shows what your conversation's latest model call sent the model: the system
prompt, agent instructions, skills, memory, the file you were viewing, tool definitions, the
messages and tool results, each as its own section with its token count. Open it by clicking the
context gauge under the message box (or the upright one at the bottom of the collapsed
conversation's strip). Only you, the conversation's owner, can open it: people the
conversation is shared with cannot.

The panel reads the context live from your sandbox when it opens (waking it first if it was
asleep) and keeps nothing. **Refresh the context** reads it again after another message.

## The layout

The panel has three columns:

- **The text**, on the left: every section under a heading such as
  "System prompt · rules · 1.2k tokens", in the order the model saw them. The system prompt
  names the model the call was sent to ("System prompt · Model"); after you switch models in a
  conversation, a "Model (updated)" section shows where the model was told its new name.
  A script's result names the calls it made ("codemode: 3 calls (read, bash ×2)"); what those calls
  returned went to the script, not to the model, so it is not in the panel.
  **Search the context** marks matches; Enter and Shift+Enter step through them.
- **The gauge**, in the middle: the model's context window as a bar running the panel's full
  height, between the text and the right column. The kinds the call used are stacked from the top
  in the same order as the totals list, each as tall as its share of the window, and the free
  space is the bottom part. Hover over a part to see its kind and tokens.
- **The right column**: the totals by kind (each kind with its tokens and its share of the window,
  then the free space), followed by the **Conversation stats** for the whole conversation (see
  [Conversation stats](#conversation-stats)). It scrolls on its own, separately from the text.

On a phone or a narrow window the columns stack: the gauge as a horizontal bar on top (free space
at its right end), then the totals, the stats, and the text last.

## Formatted or Raw

**Formatted** (the default) lays out YAML, XML, HTML and JSON so they are easier to read: indented
and coloured, whether a section is entirely one of them or holds one inside it (a fenced code
block, YAML front matter, or a tagged block such as the system prompt's `<rules>` sections).
Anything else stays as written. **Raw** shows exactly the text sent to the model, character for
character. Your browser remembers which one you chose. Formatted is a reading aid: it may tidy
spacing, quotes or stray closing tags, so use **Raw** when the exact text matters, for example to
spot instructions slipped into a page or file. Sections are formatted as they come into view.

Formatting is for reading only. Context text comes from tools, files and web pages, so the panel
never runs it: HTML is shown as its tags and text, never as a page; scripts are text; nothing is
loaded from the internet; entities such as `&amp;` stay as written. A block that does not parse is
shown as written. Very long sections (and long YAML) are shown as written too, to keep the panel
fast. If the panel ever cannot show a context formatted, it says so and offers **Show it raw**.

## Filter by kind

Click a kind in the totals list (or its part of the gauge) to show only that kind in the text: its
part of the bar is outlined, the rest fade, and the text says "Only Memory (2 sections)" with
**Clear filter**. Click the same kind again, or **Clear filter**, to see everything. The totals'
rows are buttons, so Tab, Enter and Space work too, and screen readers announce the change.

## Collapse sections

Click a section's heading to collapse it to the heading and its token count; click again to open
it. **Collapse all** and **Expand all** do it for every section, which makes a long context easy to
scan by size.

## Open a memory index

Under **Saved memory**, each index the model got (your notes, and the project's when the
conversation is in a project) has an **Open** link on the heading. It opens that `MEMORY.md` as a
note tab beside the conversation (a sheet on a phone), where you can read and edit it (see
[Memory](../memory.md)). A link that is greyed out says why: notes are off, or the conversation is
not in a project. It only opens notes you can open yourself.

## How many tokens memories use

**Memory** is always in the totals list with its tokens, even when the call had none (it then
shows 0 tokens). It adds up every memory section the model got: your saved memory, What Kaiju
knows and the memories picked for the message. The memory tools' own definitions count under
**Tool definitions**. After your sandbox restarted, the panel may only be able to rebuild the
context from the conversation, and says so; Memory then reads "unknown". **Memories in context**
above the text lists the memories themselves (see [Memory](../memory.md#see-which-memories-a-run-got)).

## Download

**Download the context** saves the whole context as a text file named after the conversation and
the time, such as `kaiju-context-<conversation id>-2026-11-25-090807Z.txt`. It holds the model,
the time of the call, the token total, and every section's heading and exact token count followed
by its raw text: exactly what the panel shows you, shortened sections included, and nothing more.
A filter or collapsed sections do not change what is saved. The file can hold your memories, files
and tool output, so treat it like them.

## Conversation stats

Under the totals in the right column, **Conversation stats** sums up the whole conversation, every branch
included, to help you see where time, tokens and tool calls go. Hover over a figure's name to see
what it means (screen readers read it after the value). The stats come from what Kaiju already
records, not from your sandbox, so they show even while the sandbox wakes; **Refresh the context**
reads them again. A figure Kaiju does not have reads **Not recorded**, never 0.

| Group              | Figures                                                                                                                                                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation       | **Turns** (messages Kaiju answered, retries included), **Outcomes** (completed, failed, interrupted, stopped, budget stopped, in progress), **Failures by code**, **Retries**, **Compactions** (automatic or **Compact now**), **Branch summaries**, **Models** (model calls by model)             |
| Tools              | **Tool calls**, **Failed** (calls that returned an error, refused and denied ones included), **Refused by policy** (refused without asking), **Approvals** (asked, allowed, denied, expired, waiting), **Skills used** (by skill), **Connector calls** (by connector)                              |
| Tokens & reasoning | **Input**, **Cached input** (read from and written to the provider's prompt cache), **Output**, **Reasoning** (output tokens spent thinking; ≈ means estimated), **Thinking on** (turns with thinking on, by level), **Cost** (at the catalog's prices; **Not recorded** when no call had a price) |
| Performance        | **First token** and **Turn duration**: the median and the 95th percentile (p95: 19 turns in 20 were faster)                                                                                                                                                                                        |

Some details of a turn are kept for 7 days after it ends: **Failures by code**, **Refused by
policy** and **First token** count only the turns still within those 7 days, and the panel says
so when older turns are left out (or shows **Not recorded** when none are left). Token counts are
the turns' own model calls; the title and follow-up suggestions Kaiju writes after a turn are not
counted. Cost is the same figure the answers' footers and `/session` show.

People the conversation is shared with cannot open the panel, but anyone who can read the
conversation can read the same figures through the API (`GET /v1/threads/{id}/stats`): they are
counts and names they can already see in the conversation, its answers' footers and its approval
cards, never its content.

## Related

- [Writing messages](composer.md)
- [Memory](../memory.md)
