# ask_user: agent questions as an answer card (KOBE-1167)

Status: **decided.** Requested by Chris 2026-12-30; decisions AU-1..AU-16 answered by Chris
2026-12-30 (§12). Build tickets in §13.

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

- _Waiting_: controls live, time left; the thread list shows the run waiting and the browser tab
  title gets a dot; no notification or email (AU-11).
- _Answered_: collapses to "You answered" with each question and its answer; no controls.
- _Skipped_: "You skipped these questions; the agent decided itself."
- _Timed out_: "No answer within _N_ minutes; the agent went on without it", with an
  **Answer anyway** button (AU-3) that sends the answers as your next message).
- _Run stopped / sandbox lost_: "The run ended before you answered." No controls.
- _Not shown_: "Kaiju did not show these questions: _reason_" (§6, §9).
- _Replied_: the member typed a message in the composer instead; the message answers the card
  ("You replied in the conversation") and the run goes on (AU-4).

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
{ "status": "replied", "text": "…" }                       // member typed instead (AU-4)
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

Nobody watches scheduled runs, skill evals and agent-builder scenario runs. Decided (AU-6,
AU-16): Kaiju answers at once `declined` / `unattended` (no card, no wait; the row is
recorded as declined), the agent decides itself; a scheduled run lists the questions in its
**skipped actions** (and so in the existing end-of-run notification). **Auto mode asks**: it
waives approvals, but its member is usually watching. Scripted answers for evals are a backlog
follow-up (AU-F). A future delegated/sub-agent run counts
as unattended unless it streams into a thread its member is watching.

## 7. Multiple viewers

Only the run's member (the thread owner whose message started the run) answers, as for
approvals and elicitations (AU-10). Two tabs of the same member: the first answer wins, the other
gets 409 and re-renders the answered card from the `ask.resolved` event. Other viewers see the
waiting card read-only with "Waiting for _Name_ to answer".

## 8. Time limit

Decided (AU-3): a Site setting **Agent question wait** (System settings), 1-60 min, default 30,
separate from the connector timeout (10): a member stepping away for a coffee should not lose the
question, and the approval TTL is already 60. While waiting the sandbox stays awake (the cost of
a longer limit); waiting counts toward run time limits exactly as an approval wait does today.
After the timeout the card keeps **Answer anyway** (sends the answers as the next
message, formatted as the same structured block), so the member never retypes.

## 9. Limits, abuse and audit

- One pending question per run (a parallel second call: `declined` / `busy`); max 25 `ask_user`
  calls per run and 5 in a row without the member answering one (then `declined` / `limit`, the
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

## 12. Decisions (Chris, 2026-12-30)

- **AU-1 Storage:** new team table `agent_questions`. Different retention and delivery from
  connector answers; code and card are reused, not the table.
- **AU-2 Waiting:** the tool polls a stored row. It survives reconnects and replica restarts.
- **AU-3 Time limit:** own Site setting **Agent question wait**, 1-60 min, default 30; the card
  keeps **Answer anyway** after a timeout. A member stepping away should not lose the question.
- **AU-4 Composer while waiting:** a typed message answers the question (`replied`). The member's
  natural reply is never stuck in a queue.
- **AU-5 Run status:** reuse `waiting_approval`. Idle, queue and UI already handle it.
- **AU-6 Unattended runs:** schedules and evals decline at once (listed in skipped actions); Auto
  mode asks. Nobody can answer a schedule; an Auto member is watching.
- **AU-7 Shape:** 1-4 questions, 2-8 options each. Enough for real choices, small enough to read.
- **AU-8 Abuse limits:** 1 pending per run, 25 per run, 5 unanswered in a row (looser than
  proposed). Long guided sessions must not hit the cap; the in-a-row limit still stops a loop.
- **AU-9 Secret-looking questions:** refused whole. A prompt-injected agent must not phish keys.
- **AU-10 Who answers:** only the run's member. As for approvals and elicitations.
- **AU-11 Attention:** waiting state plus a dot in the tab title; no notification or email. Cheap
  and enough while the member is in the app.
- **AU-12 Which agents:** all agents; a deny rule turns it off. No builder step needed.
- **AU-13 Audit:** status and counts only, never prompts or answers. The audit log outlives the
  conversation that holds the content.
- **AU-14 Focus:** announce, never move focus; a shortcut jumps to the card. Typing is not
  interrupted.
- **AU-15 Name:** `ask_user`. Models know the name; the guide says "member".
- **AU-16 Evals:** decline now; scripted answers are a backlog follow-up (AU-F).

## 13. Build tickets

Labels AU-A..AU-F are build tickets (AU-1..AU-16 are decisions). Order: AU-A (migration first)
→ AU-B → AU-C and AU-D in parallel → AU-E. AU-C's capability is announced only once AU-D has
merged (or in the same release), so no agent can ask before the card exists.

**AU-A. Agent questions: table, protocol and setting** (migration first)

- Scope: `packages/db` migration + `src/tenancy/conversations.ts` (`agent_questions`), probe-suite
  fixture; `packages/protocol` (tool params and result schemas, `ask.requested`/`ask.resolved`
  events, answer body and view, kaiju-tools ops `ask.create`/`ask.poll`, sandbox-wire frames,
  registry entry `ask_user` risk read scope kaiju, setting bounds 1/30/60, limits of §4 and §9).
- ac-1: table has `team_id NOT NULL`, ENABLE + FORCE RLS, the `kobe.team_id` policy, FKs cascading
  with run and thread; cross-team probe suite green with a fixture.
- ac-2: schemas reject every limit violation of §4 (counts, lengths, duplicate ids/values,
  `allow_other` on text) and accept the §4 examples.
- ac-3: events and frames have examples in `testing/event-examples.ts`; release-note: none (no
  member-visible change).
- Depends on: none.

**AU-B. Agent questions: server service, wire and answer route**

- Scope: `services/server/src/agent-questions/*` (create, poll with 25 s hold and bus hint
  `ask:<id>`, answer, timeout, sweep), sandbox-wire handlers, run-end cancel, `routes/` answer
  route + OpenAPI, Site setting read/store with audit, unattended decline + skipped actions,
  `looksSecret` reuse, audit `agent_question.resolved`, metrics.
- ac-1: create is idempotent on run and tool call; the run enters `waiting_approval` and returns to
  `running` on resolution.
- ac-2: only the run's member answers (others 404); answered/expired/ended 409; misfit answers 400.
- ac-3: limits AU-8 (1 pending → `busy`, 25 per run and 5 unanswered in a row → `limit`) and
  AU-9 (`secret_question`) enforced, each with a DB test.
- ac-4: schedules, skill evals and scenario runs decline at once (`unattended`, skipped action
  recorded); Auto mode asks.
- ac-5: Stop and run end cancel a pending question; timeout and the stranded sweep resolve it;
  audit rows carry status and counts only.
- ac-6: a typed message while a question waits resolves it `replied` with the text (AU-4).
- Depends on: AU-A.

**AU-C. ask_user tool in the sandbox agent**

- Scope: `services/sandbox-agent/src/kaiju-tools/ask-user-tool.ts`, `tools/ask-broker.ts`,
  capability `ask_user`, `agent.ts` wiring (`failAll` on disconnect), real-Pi test.
- ac-1: tool validates input locally with model-readable errors; prompt guidelines as §4.
- ac-2: poll retries with backoff across a wire drop until `expires_at` + 60 s; real-Pi test
  answers after a forced reconnect.
- ac-3: each result status of §4 reaches the model with its guidance line; Stop aborts the call.
- ac-4: For agents page `docs/guide/for-agents/asking-the-member.md` (tool, results, limits); its
  ledger says `release-note: none` (the tool stays off until AU-D, whose note covers it).
- Depends on: AU-B (capability turned on only with AU-D).

**AU-D. Answer card in the conversation**

- Scope: `apps/web/components/chat/` (question card reusing `elicitation-form.tsx`, extended
  with option descriptions and Other), tool-call rendering, read-only/shared/fork views, reload
  from events, the AU-4 composer reply hint, AU-11 tab dot, AU-14 shortcut; guide page
  `docs/guide/chat/answering-agent-questions.md` + links; release note.
- ac-1: all states of §3 render, live and after reload; shared viewers see no controls.
- ac-2: Send stays disabled until required questions are answered; Other enables its box; Skip
  works; a second tab gets the answered card.
- ac-3: accessibility of §10 (fieldset/legend, keyboard, live region without focus move, axe clean)
  in a Playwright spec.
- ac-4: guide page and release note in the same PR.
- Depends on: AU-B.

**AU-E. Wait setting and Answer anyway**

- Scope: System settings field **Agent question wait** (1-60, default 30); **Answer anyway** on a
  timed-out card (sends the answers as the next message, structured); guide and release note.
- ac-1: setting saved and audited (`site.settings.updated`), bounds enforced in UI and API.
- ac-2: Answer anyway posts one message with the answers in the §4 shape; the card shows it.
- ac-3: guide pages (answering page, System settings) updated; release note.
- Depends on: AU-B, AU-D.

**AU-F. Scripted answers for evals and scenarios** (backlog)

- Scope: agent-builder scenarios and skill evals can give `ask_user` answers per question id.
- ac-1: a scenario with scripted answers gets them as `answered`; without, `declined`/`unattended`.
- ac-2: guide (agent builder, evals) and For agents page updated.
- Depends on: AU-B, AU-C. Not scheduled (AU-16).
