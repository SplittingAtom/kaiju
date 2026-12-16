---
title: Models and thinking levels
summary: How to choose the model (each shown with its logo) and thinking level for a conversation, how the team default model shows as selected, and what budgets (in dollars or tokens, unpriced models) and context limits mean for you.
section: Models
order: 1
audience: member
---

Kaiju can use several AI models. Your team admins decide which ones your workspace may use; you
choose among them per conversation. This page covers picking a model, setting how much the model
thinks before it answers, and the limits you may run into.

## Pick a model

The model pill in the composer's toolbar (**Model for this conversation**) lists every model your
team enables, by name, each with its logo (the provider's or the model family's, such as Claude,
OpenAI, Gemini, Qwen or Ollama; a plain box when Kaiju knows no logo for it). Open it with a click,
or focus it and press the Down arrow, Enter or Space; move with the arrow keys or type the first
letters of a name, choose with Enter, and close without choosing with Escape. A new conversation shows your team's default model as selected: your team
admins chose it, and the conversation follows it until you pick another. Picking the default model
again goes back to following the team default. (If the team's default isn't enabled, the list
starts with **Default model**.)

The choice applies to this conversation and can be changed between messages; `/model <name>` does
the same from the keyboard. If the list says "No models are enabled for your team yet.", ask a team
admin. Some agents always use one model ("This agent always uses _model_."); then the picker is
fixed.

To compare models on the same question, use **Regenerate with…** on an answer: it asks again with
another model as a new version, which you can compare with **Compare versions**. See
[Sharing, forks and the conversation tree](chat/sharing-and-branches.md).

## Choose a thinking level

Many models can reason step by step before answering. The thinking pill (**Thinking level for this
conversation**) offers **Thinking off**, **Thinking low**, **Thinking medium** and **Thinking
high**, plus **Thinking: default** (the model's or agent's own default). `/thinking <level>` does
the same.

- Higher levels usually give better answers to hard questions, but take longer and cost more.
- Low or off is fine for quick lookups and simple edits.
- If a model has no thinking levels, the pill says "This conversation's model has no thinking
  levels to choose."

The model's reasoning appears as steps in the answer; **Show details** opens them.

## Limits you may meet

- **Context window.** Each model can read only so much at once. The gauge under the composer shows
  how full the conversation is; long threads are compacted automatically, or with **Compact now**.
  See [Writing messages](chat/composer.md).
- **Output limit.** A very long answer can stop with "The model hit its output limit here, so this
  reply is incomplete." Ask it to continue, or to write the result to a file.
- **Budgets.** Team admins can set daily or monthly spending budgets for the team, a default for
  each member and budgets for particular members; site admins can cap the whole site. When a
  budget runs out, the current step finishes and new model calls are refused until the next period
  or until an admin raises it. Admins are warned before that happens: at 80% and again at 100%,
  team admins get an email (and a member too, for their own budget), and site admins for the site
  budget. **Each person gets at most 20 budget alert emails a day** (UTC day), counted together
  over the Site and every workspace they belong to; alerts past that are not emailed that day.
- **Dollars and tokens.** A budget can be in dollars, in tokens, or both. Dollars come from the
  prices a site admin sets for each model in the catalog, at the price in effect when the call
  was made; some models cost more per token once a call's prompt passes a size (a long-prompt
  price). A model without prices is **unpriced**: its calls count as $0, so only token budgets
  cap it, and the budget pages say which models those are.

## Where models come from

Site admins connect model providers and build the site's model catalog (**Models and providers**
in the site console, with the catalog on its **Models** tab and providers on **Providers**). Team admins enable models from that catalog for the team and pick the team
default (**Models** in the team console). Model calls go through Kaiju's model gateway; the
sandbox never holds a provider key.

Site admins can also change the logo shown for a provider or a model (see
[Site admin overview](admin/site-admin.md)). The bundled logos are trademarks of their owners and
are shown only to identify each provider or model.

The gateway names each model `provider/model`, as **Usage and spend** and a run's details show
it: a vendor's models under the vendor (`openai/…`), an OpenAI-compatible provider's under a
name made from its id, and the models of the chart's in-cluster service under `kaiju-local`
(it was `kobe-local` before the rename to Kaiju; usage from then counts under the new name).

## Related

- [Team admin overview](admin/team-admin.md)
- [Glossary](glossary.md)
