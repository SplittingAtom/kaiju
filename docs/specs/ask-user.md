# ask_user: agent questions as an answer card (KOBE-1167)

Status: **draft, for Chris.** Every open choice is a numbered decision (AU-1..AU-16,
§12) with options and a recommendation; nothing is decided and nothing is built before approval.
Requested by Chris 2026-12-30.

## 1. Problem

When the agent needs the member to choose ("Which region?", "Overwrite or keep both?"), it writes
the question as prose and ends its turn. The member types a reply, the agent parses it, and a
multi-part question comes back half answered. Kaiju already shows a form card and waits for the
member when a **connector** asks for input (KOBE-986, `mcp/elicitation/*`), but the agent itself
has no way to ask that way.

Goal: an `ask_user` Kaiju tool. The agent passes one to four questions, the conversation shows
them as an answer card (radio buttons, checkboxes, short text, yes/no, an optional "Other" box),
the run waits like it does for an approval, and the agent gets the answer back as structured data
in the tool result.

Prior art: Claude Code's `AskUserQuestion` (1-4 questions, 2-4 options each, multi-select, an
automatic "Other"); MCP form elicitation (flat primitive fields), which KOBE-986 already renders.

## 2. What exists today (research)

- **Kaiju tools** (`services/sandbox-agent/src/kaiju-tools/`): Pi extension tools with a JSON
  Schema, `promptSnippet` and `promptGuidelines`, registered per capability the agent announces
  (for example `propose_file_edit` only with `file_edits`). Each call is checked by kaiju-policy
  first (server decides every tool call; the registry entry in `packages/protocol/src/tools.ts`
  gives `source: "kaiju"`, risk, scope), then goes over fd 4 to `kaiju-sandbox-agent`, a broker
  there, and a sandbox-wire frame to the server. Requests time out after 30 s
  (`TOOLS_TIMEOUT_MS`; `run_python` waits up to an hour) and **every pending request fails when
  the wire drops** (`agent.ts` `onDisconnected` → `failAll`).
- **Approvals** hold the run in `waiting_approval`; the TTL is 1 hour, after which the call is
  denied and the run fails. Bus hints (`apr:<id>`, Postgres `LISTEN/NOTIFY`) wake the waiter.
- **Connector elicitation** (KOBE-986): team table `mcp_elicitations`, events
  `elicitation.requested`/`.resolved`, run in `waiting_approval`, `POST /v1/elicitations/{id}`
  (run's member only), Site timeout 1-30 min (default 10), 50 per run, unattended runs declined
  with a notification, a stranded-request sweep (KOBE-1025), secret-looking fields refused (EL-3),
  audit without content. The answer never reaches the sandbox and is deleted once delivered. Web:
  `elicitation-card.tsx`, `elicitation-form.tsx` (read-only for shared viewers).
- **Hibernation** never takes a sandbox whose owner has a run `queued`, `running` or
  `waiting_approval` (`sandbox-lifecycle/store.ts`), so a waiting question keeps the pod up.
- Pi's own extension dialogs (`pi.ui_request`) reach the server but have no UI (always cancelled).
  No sub-agent or delegated runs exist in v1.

**What differs from elicitation:** the answer is _for_ the agent (it must reach the sandbox and
stay in the conversation), the question text is written by the model (untrusted, may be
prompt-injected), and there is no connector.

## 3. Member experience

**Card layout** (inside the `ask_user` tool call's card, like an elicitation): a header "_Agent_
asks you" with the time left ("waits 28 min"); then each question as a group: its prompt (bold,
plain text), an optional one-line hint, and the control:

| Kind     | Control                                                                 |
| -------- | ----------------------------------------------------------------------- |
| `single` | radio buttons, each option label plus an optional description line      |
| `multi`  | checkboxes, optional min/max selections ("choose up to 2")              |
| `yes_no` | two radio buttons Yes / No (labels the agent may rename)                |
| `text`   | one-line input, or a 3-line area when `multiline`; placeholder optional |
| `other`  | on `single`/`multi`, a last option "Other" with a text box it enables   |

Footer: **Send answers** (enabled once every required question has an answer) and **Skip**
("let the agent decide"). Optional questions say "optional".

**States** (each shown on the card, also after reload, from the run's events):

- _Waiting_: controls live, time left; how else the member is told is AU-11.
- _Answered_: collapses to "You answered" with each question and its answer; no controls.
- _Skipped_: "You skipped these questions; the agent decided itself."
- _Timed out_: "No answer within _N_ minutes; the agent went on without it" (and, per AU-3, an
  **Answer anyway** button that sends the answers as your next message).
- _Run stopped / sandbox lost_: "The run ended before you answered." No controls.
- _Not shown_: "Kaiju did not show these questions: _reason_" (§6, §9). Composer while waiting:
  AU-4.

**Other views.** Shared and read-only viewers (project, team share) see the card and, once
answered, the answers, without controls (as `elicitation-card.tsx` `readOnly`). A fork copies the
card in its final state, never answerable; in the conversation tree the card belongs to its
run's node like any tool call, and a branch from an earlier message leaves it as recorded.

## 4. Agent contract

Tool `ask_user`, registry entry `source: "kaiju"`, `risk: "read"`, `scope: "kaiju"` (asks nobody
for approval; deny rules and an agent's `tools.deny` still turn it off). Registered only when the
agent announces capability `ask_user` (AU-12).

```
{ "title": "Set up the report",                // optional, <= 80 chars, card header
  "questions": [{                              // 1..4 (AU-7)
    "id": "region",                            // ^[a-z][a-z0-9_]{0,31}$, unique in the call
    "prompt": "Which region?",                 // <= 300 chars, plain text
    "hint": "Data is copied there",            // optional, <= 200
    "kind": "single",                          // single | multi | yes_no | text
    "options": [{ "value": "eu", "label": "EU", "description": "Frankfurt" }],  // 2..8
    "allow_other": true, "required": true,     // Other: single/multi only; required default true
    "min": 1, "max": 2,                        // multi only
    "multiline": false, "max_length": 500 }] } // text only, <= 2000
```

Result (`details` structured, `content` the same as compact JSON plus one sentence of guidance):

```
{ "status": "answered", "answers": {
    "region": { "choice": "eu" },                          // single
    "tables": { "choices": ["a", "b"], "other": "c_v2" },  // multi (+ Other text)
    "confirm": { "value": true },                          // yes_no
    "note":   { "text": "…" },                             // text
    "extra":  { "skipped": true } } }                      // optional, left empty
{ "status": "skipped" }                                    // member chose Skip
{ "status": "timed_out", "waited_s": 1800 }
{ "status": "declined", "reason": "unattended" | "limit" | "secret_question" | "busy" | "disabled" }
{ "status": "replied", "text": "…" }                       // only if AU-4 (b)
```

A stopped run gets no result (Pi aborts the call). Guidance lines tell the model what to do:
`skipped`/`timed_out`/`declined` → "decide yourself, state your assumption, do not ask again for
the same thing". Prompt guidelines: ask only when blocked on a choice only the member can make;
put all questions in one call; never ask for passwords, tokens or keys; prefer options over text.

**Validation** in the extension (fast, model-readable errors) and again on the server (authority):
schema, limits, unique ids and option values, option count, `allow_other` only on choice kinds.

## 5. Data flow and storage

1. Pi calls `ask_user`; kaiju-policy checks it (allowed, risk read).
2. The tool sends `ask.create {tool_call_id, title, questions}` over fd 4 → `AskBroker` in
   sandbox-agent → frame `ask.create` → server. The server, in one `withAppendTx`: locks thread and
   run, checks the run is active and attended (§6), limits (§9) and secret-looking prompts
   (`looksSecret` from `elicitation/form.ts`), inserts the row (idempotent on run and tool call
   id, so a re-sent create returns the same question), appends `ask.requested` (the
   card) and moves the run to `waiting_approval` (AU-5). It answers `{id, expires_at}` or a
   terminal result (`declined`).
3. The tool then **polls** `ask.poll {id}` (AU-2): the server holds each poll up to 25 s and
   answers early on the bus hint `ask:<id>`. A dropped wire fails one poll; the tool retries with
   backoff until `expires_at` + 60 s, so reconnects and server replica restarts do not lose the
   question. The sandbox cannot hibernate meanwhile (the run is `waiting_approval`).
4. The member answers: `POST /v1/agent-questions/{id}` `{action: "answer" | "skip", answers?}`
   (`team.chat`; only the run's member, others 404; 409 when answered, expired or the run ended;
   400 when answers do not fit). The server checks answers against the stored questions, stores
   them, appends `ask.resolved` (status, by, and the answers, for the card), returns the run to
   `running`, notifies `ask:<id>`.
5. The next poll returns the result; the tool returns it to Pi.
6. Timeout: a poll past `expires_at` resolves it `timed_out` (by `timeout`). Run end (Stop,
   failure, sandbox lost): the run-end path cancels pending questions (by `run_ended`). A sweep
   (like KOBE-1025) times out rows no poll touched for 2 minutes.

**Storage** (AU-1): a new team table `agent_questions` in `packages/db/src/tenancy/conversations.ts`:
`team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the standard `kobe.team_id` policy,
probe-suite fixture; columns `id, run_id, thread_id, user_id, tool_call_id, request jsonb, status
(pending|answered|skipped|timed_out|declined|cancelled), answered_by
(member|timeout|run_ended|kaiju), reason, decided_by, answers jsonb, expires_at, created_at,
answered_at, last_polled_at`; FKs cascade with run and thread (Workspace deletion and retention
follow the thread). Unlike connector answers, `answers` are kept: they are conversation content
(they are in the tool result and the session anyway) and the card shows them on reload.

**Reused from KOBE-986:** the protocol field schema ideas and limits (`ELICITATION_*`), form
checking (`checkContent`, extended for `other`), `looksSecret`, the card shell and form controls
in `elicitation-form.tsx` (extended with option descriptions and Other), `resolvePending`'s run
transition and `otherPendingCount` logic, the sweep shape and the notification plumbing.

## 6. Unattended runs

Nobody watches scheduled runs, skill evals and agent-builder scenario runs. Options in AU-6.
Recommended: Kaiju answers at once `declined` / `unattended` (no card, no wait; the row is
recorded as declined), the agent decides itself; a scheduled run lists the questions in its
**skipped actions** and the end-of-run notification lists "the agent had 2 questions" with their
prompts. **Auto mode** waives approvals, but its member is usually watching: AU-6 asks whether
Auto asks (recommended) or declines like elicitation does. A future delegated/sub-agent run counts
as unattended unless it streams into a thread its member is watching.

## 7. Multiple viewers

Only the run's member (the thread owner whose message started the run) answers, as for
approvals and elicitations (AU-10). Two tabs of the same member: the first answer wins, the other
gets 409 and re-renders the answered card from the `ask.resolved` event. Other viewers see the
waiting card read-only with "Waiting for _Name_ to answer".

## 8. Time limit

AU-3. Recommended: a Site setting **Agent question wait** (System settings), 1-60 min, default 30,
separate from the connector timeout (10): a member stepping away for a coffee should not lose the
question, and the approval TTL is already 60. While waiting the sandbox stays awake (the cost of
a longer limit); waiting counts toward run time limits exactly as an approval wait does today.
After the timeout the card keeps **Answer anyway** (sends the answers as the next
message, formatted as the same structured block), so the member never retypes.

## 9. Limits, abuse and audit

- One pending question per run (a parallel second call: `declined` / `busy`); max 10 `ask_user`
  calls per run and 3 in a row without the member answering one (then `declined` / `limit`, the
  tool guidance says stop asking) (AU-8). Size limits: §4, request at most 16 KiB.
- A prompt, hint or option that looks like a password/token/key question is refused whole
  (`secret_question`), as EL-3 (AU-9). Text is plain, never markup or links, so a prompt-injected
  agent cannot render a fake sign-in form.
- Answers are capped (text 2000 chars, Other 200) and treated as untrusted member input in the
  tool result (JSON, never spliced into instructions).
- Audit: `agent_question.resolved` per question card: run, thread, status, by, number of questions,
  never prompts or answers (AU-13). Declined-by-Kaiju ones are throttled like refusals
  (`AuditThrottle`). Metrics: counter by status, histogram of wait time.
- Workspace switch: none by default; a Workspace admin turns `ask_user` off with a team deny rule.

## 10. Accessibility

Each question is a `fieldset` with its prompt as `legend`; native radio and checkbox inputs
(arrow keys inside a radio group, Space toggles); "Other" text box labelled "Other answer for
_prompt_", enabled and focused when Other is picked; required questions marked in text, not only
colour; errors linked with `aria-describedby`. The card's appearance is announced once through a
polite live region ("The agent asked you 2 questions"), without stealing focus from the composer;
a keyboard shortcut in the composer jumps to it (AU-14). The countdown is not announced each
minute (only at 5 and 1 minutes left). Enter in a one-line text input does not submit the card.
Targets at least 24 px, theme tokens for contrast, reduced motion respected. Checked with axe in
the Playwright spec.

## 11. Guide, For agents, release note

- New page `docs/guide/chat/answering-agent-questions.md` (card, states, Skip, time limit, Answer
  anyway, who answers, unattended runs, what is recorded); link from the chat index, the
  approvals page and glossary ("agent question").
- New For agents page `docs/guide/for-agents/asking-the-member.md`: the tool's schema and results,
  limits, when to ask and when not, what to do on each status (served in `/llms.txt`).
- `connectors-and-apps.md`: one line distinguishing connector questions from agent questions.
- System settings: the wait setting (admin page).
- Release note in the first user-visible PR (AU-D), one for the setting if it ships later.

## 12. Decisions (for Chris, one at a time)

- **AU-1 Storage.** (a) new team table `agent_questions`; (b) generalise `mcp_elicitations`
  (nullable `connector_id`, a `source` column, keep answers for one source only). **Rec: (a)**:
  different retention and delivery rules; the code and card are reused, not the table.
- **AU-2 Waiting mechanism.** (a) tool polls a durable row (survives reconnects); (b) one
  long-held request like `run_python` (lost on any wire drop); (c) end the turn and start a new
  run with the answer. **Rec: (a)**.
- **AU-3 Time limit.** (a) own Site setting 1-60 min, default 30; (b) reuse the connector setting
  (default 10); (c) fixed 60 like approvals. Plus: keep **Answer anyway** after timeout? **Rec:
  (a) + yes**.
- **AU-4 Member types in the composer while a card waits.** (a) message queued until the card is
  answered or times out; (b) the message answers the card (`replied` with its text) and the run
  goes on; (c) composer disabled. **Rec: (b)**.
- **AU-5 Run status.** (a) reuse `waiting_approval`; (b) new `waiting_input`. **Rec: (a)** (idle,
  queue, budgets and UI already handle it; the event says what is awaited).
- **AU-6 Unattended runs.** Schedules/evals: (a) declined at once, listed in skipped actions;
  (b) notify and wait. Auto mode: (c) asks; (d) declines. **Rec: (a) + (c)**.
- **AU-7 Shape limits.** (a) 1-4 questions, 2-8 options; (b) 1-4 and 2-4 (Claude Code); (c) up to
  20 fields like elicitation. **Rec: (a)**.
- **AU-8 Abuse limits.** (a) 1 pending, 10 per run, 3 unanswered in a row; (b) only the 50-per-run
  cap of elicitation. **Rec: (a)**.
- **AU-9 Secret-looking questions.** (a) refused whole; (b) shown with a warning. **Rec: (a)**.
- **AU-10 Who answers.** (a) run's member only; (b) any member who can write in a shared thread.
  **Rec: (a)**.
- **AU-11 Getting the member's attention.** (a) the card and the run's waiting state in the
  thread list, as for approvals; (b) plus a dot in the browser tab title; (c) plus a notification
  after 2 minutes. **Rec: (b)**.
- **AU-12 Which agents get it.** (a) every agent by default (capability announced by the sandbox
  agent, deny-able); (b) opt-in per agent in the builder. **Rec: (a)**.
- **AU-13 Audit content.** (a) status and counts only, never prompts or answers; (b) prompts too.
  **Rec: (a)** (the conversation keeps the content; the audit log outlives it).
- **AU-14 Focus.** (a) never move focus, announce and offer a shortcut; (b) move focus to the card.
  **Rec: (a)**.
- **AU-15 Name.** `ask_user` (as proposed) or `ask_member` (Kaiju's word for people). **Rec:
  `ask_user`**: models know the name from other agents; the guide says "member".
- **AU-16 Eval and scenario answers.** (a) always declined; (b) a scenario may script answers
  (later ticket). **Rec: (a) now, (b) filed as follow-up.**

## 13. Tickets (small PRs, migration first)

| Ticket | Content                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AU-A   | Migration + protocol: `agent_questions` (RLS, probe fixture, tenancy area), tool params/result schemas, `ask.requested`/`ask.resolved` events, answer API schema, registry entry, setting. |
| AU-B   | Server: create/poll/answer service, sandbox-wire frames, bus hint, run-end cancel, sweep, limits, unattended decline + skipped actions, audit, route, OpenAPI.                             |
| AU-C   | Sandbox agent: `ask_user` tool + `AskBroker`, capability, poll with retry, validation, real-Pi test (answer, skip, reconnect mid-wait).                                                    |
| AU-D   | Web: card (reuse elicitation form), all states, read-only/fork views, reload, a11y, Playwright spec; guide pages, For agents page, release note.                                           |
| AU-E   | Settings page field, attention cues (AU-11), Answer anyway, composer reply (AU-4); guide and release note updates.                                                                         |

Order AU-A → AU-B → AU-C → AU-D → AU-E; AU-C and AU-D can run in parallel after AU-B. The tool
is registered only from AU-C, and AU-C ships behind the capability so no agent sees it before
the card exists (AU-D merges first or together with AU-C).
