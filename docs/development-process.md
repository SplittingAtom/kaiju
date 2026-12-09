# The Kaiju development process: a coordinator agent, Hadron and parallel lanes

Written 2026-12-08. This describes how Kaiju was built, so the process can be repeated on other
projects with Hadron tracking the work. The rules agents follow day to day live in
[agent-prompt.md](agent-prompt.md) and [parallel-work.md](parallel-work.md).

## Overview

Kaiju (first called Kobe) was built by one person and a team of Claude agents. A coordinator agent runs the work, ticket agents write the code, reviewer agents check it, and Hadron keeps the record. The owner makes the decisions and approves gates; nothing else needs the owner. Every ticket, criterion, cost and decision lives in Hadron or in the repo, so any session can stop and a new one can pick up from the record.

| Role         | Who                                                 | Does                                                                                         | Never does                                       |
| ------------ | --------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Owner        | Chris                                               | Answers decisions, approves specs and gates, says go on a lane                               | Writes tickets or watches CI                     |
| Coordinator  | One Claude Code session (Opus)                      | Reads the record, plans lanes and waves, starts agents, reviews, merges, deploys, reports    | Writes most feature code itself                  |
| Ticket agent | Subagent (Opus since 2026-10-11)                    | Implements one ticket in its own worktree, tests first, opens the PR, gets CI green          | Merges, or touches Hadron                        |
| Reviewer     | Subagent (Opus for security and DB, Sonnet for web) | Reviews one PR against a checklist sized by risk                                             | Fixes code; findings go back to the ticket agent |
| Chore agent  | Subagent (Haiku)                                    | Watches CI, rebases, keeps ledgers and Hadron current                                        | Makes design choices                             |
| Hadron       | Ticketing service with a REST API                   | Holds specs, tickets, criteria, logs, costs, memories; shows what is ready, running and done | Decides anything                                 |

The loop for one body of work:

1. **Spec.** The owner describes a feature. The coordinator researches it, asks each open decision one at a time, and writes a spec with numbered decisions.
2. **Tickets.** The coordinator files the tickets in Hadron, each with acceptance criteria, in phases closed by a gate ticket.
3. **Plan.** The coordinator orders the tickets into lanes (parallel tracks) and waves (batches that deploy together).
4. **Build.** Each ticket gets a worktree, a brief and an agent. The agent works tests first and opens a PR with CI green.
5. **Review and merge.** A reviewer sized to the risk checks the PR. Fixes go back to the same agent. The PR merges through the merge queue.
6. **Deploy and verify.** After a wave merges, the coordinator deploys it to the test install and runs browser checks against it.
7. **Report and gate.** The coordinator tells the owner what is live. At a gate the owner approves the phase, and the next lane starts.

```mermaid
flowchart LR
  spec["Spec<br/>owner's decisions"] --> tickets["Tickets<br/>criteria in Hadron"]
  tickets --> plan["Plan<br/>lanes and waves"]
  plan --> build["Build<br/>agent per worktree"]
  build --> review["Review<br/>sized by risk"]
  review -- fix findings --> build
  review --> merge["Merge queue<br/>full suite on main"]
  merge --> deploy["Deploy a wave<br/>browser checks"]
  deploy -- failed check: new ticket --> tickets
  deploy --> report["Report or gate<br/>owner approves"]
  report -- next wave --> plan
```

Review findings loop back to the same agent; each deployed wave loops back to the plan for the next one. A failed browser check becomes a new ticket. Hadron records every step: tickets, criteria, logs, costs and memories.

Kaiju reached about 950 tickets and 875 PRs this way between October and December 2026, usually with two to six agents running at once.

## Hadron: the record of the work

Hadron is the one place that says what exists, what is ready, who is on it and what it cost. The coordinator and the owner both read it; only the coordinator writes to it. Ticket agents never touch Hadron, so there is one writer and no races.

**What Hadron holds for a project** (project `kobe`):

| Object              | What it is                                                          | How it is used                                              |
| ------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------- |
| Spec                | The design for a body of work, with its decisions                   | Linked from every ticket it produced; the brief pulls it in |
| Ticket              | KOBE-N: title, description, type, priority, status, phase           | One ticket = one PR (or one part of a combined PR)          |
| Acceptance criteria | ac-1, ac-2 ... on each ticket                                       | Each is marked pass or fail with evidence before completion |
| Links               | depends-on, duplicates, follow-up                                   | Drive the ready queue and stop duplicate filing             |
| Log and notes       | Timestamped progress lines on a ticket                              | The coordinator logs starts, PRs, review results, merges    |
| Cost                | Tokens in, tokens out, dollars, model                               | Recorded per ticket from each agent's final report          |
| Memories            | Durable project conventions and gotchas, up to 4000 characters each | Returned by ignite so every session starts with them        |

**Ticket lifecycle:** backlog → ready → in progress (claimed) → in review (PR open) → done (merged). A merged PR moves its ticket to done; the owner authorized that once and it has stood since.

**The wrapper script.** The coordinator never calls the REST API raw. `scripts/hadron.sh` prints only what a session needs, so JSON never floods an agent's context. It reads the URL, project and key from the gitignored local notes file.

| Command                                 | What it does                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ignite [--full]`                       | Session briefing: the agent's in-progress work, the ready queue, memories; project notes with `--full`     |
| `next`                                  | The highest-priority ready ticket                                                                          |
| `show <N>`                              | One ticket: status, criteria, links                                                                        |
| `brief <N>`                             | Markdown for the agent: ticket, criteria, spec, decisions naming the ticket, other ledgers that mention it |
| `start <N>`                             | Moves backlog to ready if needed, then claims it for the coordinator                                       |
| `log <N> <msg>`                         | A progress line                                                                                            |
| `ac <N> <ac-id> pass\|fail [notes]`     | Marks one criterion                                                                                        |
| `close <N> <pr>`                        | Completes a merged ticket with the PR and commit                                                           |
| `cost <N> <in> <out> <dollars> [model]` | Records what the ticket cost                                                                               |
| `remember <text>`                       | Adds a project memory                                                                                      |

**How Hadron monitors the work.** The ready queue shows what can start now, since dependencies hide blocked tickets. The in-progress list shows every claimed ticket, so a crashed session leaves visible work, not lost work. Criteria and logs show how far each ticket got. The cost records show where tokens go, per ticket, per lane and per model. The owner can open Hadron at any time and see the state without asking the coordinator.

**Rules for filing.** Search before filing (`tickets/search?q=`), and link a duplicate instead of filing twice. Send an `Idempotency-Key` on every ticket POST, so a retried call never makes two tickets. Every review finding that is not fixed in the PR becomes a follow-up ticket with its own criteria, linked to the PR's ticket.

## From idea to spec

No code starts before the owner approves a spec. The product spec itself held 32 decisions (D1 to D32), and decisions there are final: agents do not re-argue them. Every later feature got its own smaller spec the same way.

1. **The owner states the want** in a sentence or two ("split conversations side by side", "a System health page").
2. **The coordinator researches first.** It reads the code the feature touches, searches for existing libraries or patterns, and for a large area files a research ticket (e.g. KOBE-925, KOBE-926) whose output is a written proposal.
3. **Open questions go to the owner one at a time.** Each question is one decision, with two to four options, the recommended option first and the trade-off stated. The owner asked for this after receiving lists: a list gets skimmed, one question gets a real answer.
4. **Answers are recorded at once,** with the date and the owner's name, as numbered decisions in the spec (SC-1..SC-9 for split conversations, TH1..TH12 for theming). A decision made mid-lane goes into the run ledger's open problems and the coordinator's memory the same hour.
5. **The spec is written to the repo** (`docs/specs/<feature>.md`) and to Hadron, opened as a PR, and approved by the owner.
6. **Tickets are filed from the spec.** Each has a description, acceptance criteria that a test or a command can show, a priority, and depends-on links. Large features are split into phases, each closed by a gate ticket ("Gate: projects in conversations").

**What a good ticket looks like** (KOBE-948, filed mid-lane after a decision):

```markdown
KOBE-948: System health: a not-configured check is shown as Not configured
and left out of the overall status

Description: a check for a feature that is not set up answers a distinct
Not configured state, never counted in the overall status. Real unknowns
still rank as unknown. Runs after #872 and #873 merge, before KOBE-931.

ac-1 not_configured state in the engine; excluded from overall status; tests
ac-2 every check that is unknown only for an unset feature returns
not_configured with a reason; real failures stay unknown
ac-3 a fresh install with no optional features is green overall
```

The description names the decision and who made it, where the ticket sits in the order, and what it must not break. Each criterion can be checked by a test. Changes that affect users also update the user guide in the same PR; the ticket and the review both check this like tests.

## Planning: lanes and waves

The coordinator turns a set of tickets into an order that keeps two to six agents busy without them colliding. Two words carry the plan.

- **Lane:** one track of work that runs to an end the owner can see, usually a spec's tickets ("Workspaces lane", "Split conversations lane") or a cleanup pass ("Hardening lane", "Review lane"). A lane has a start the owner approved and ends at a gate or a deploy.
- **Wave:** a batch of tickets inside a lane that run at the same time and deploy together. Wave 2 starts when wave 1 has merged, or earlier when it touches different files.

**How the coordinator builds the plan:**

1. **Read the record.** `RUN-LEDGER.md`, `hadron.sh ignite`, and each ticket's `show`. List every ticket in scope with its depends-on links.
2. **Map each ticket to the files it will touch.** Grep for the module, route, table and UI area. Two tickets that touch the same area (a route module, a protocol type, a database area file, a shared list like the what's-new page) do not run at once unless one is stacked on the other.
3. **Order by dependency, then risk.** Schema and migrations first, in their own small PR. Then the server, then the web UI that renders it, then docs and the browser spec. Risky or foundational tickets go early so their review findings shape the rest.
4. **Cut into waves.** Each wave holds tickets that are independent of each other. Size it to the lane cap: two agents by default, four for a lane the owner allowed, up to six on the larger VM. Memory, not tokens, set the cap: each agent runs its own test suite.
5. **Stack what must be serial.** When ticket B needs ticket A's code, B's worktree starts from A's branch, and a script brings it onto main once A merges. Migrations are always stacked this way.
6. **Write the plan down** in the run ledger and the coordinator's memory: lane, waves, order, deploy points, what the owner must approve. Then tell the owner the plan in a few lines and wait for go on a new lane.

**Example: the lane started 2026-12-06** (three agents at most, a deploy and browser checks after every wave).

| Wave | Tickets                                                                     | How it ran                                                                 | Ended with                                                                              |
| ---- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| W1   | 915, 920 + 921 (one PR), 868                                                | three agents in parallel                                                   | deploy; browser specs 12/12 after one test fix                                          |
| W2   | 656, 643, 637 (a spec, not code)                                            | 656 and 643 both add migrations, so each landed its migration separately   | deploy; 637's spec answered one decision at a time and split into SH-1..SH-4 (928..931) |
| W3   | 642, 928 (SH-1), 933 (a bug the owner hit mid-lane)                         | 642 after 656 (same admin pages); 933 took the third slot                  | deploy + a browser spec for 933                                                         |
| W4   | split conversations 916 → 917 → 918 (stacked on 917) → 919; UI asks 941-943 | the owner moved it ahead of SH-2..SH-4                                     | deploy, browser specs, visual check                                                     |
| W5   | 929 + 930 in parallel → 948 → 931                                           | 929 and 930 used separate check folders; 948 came from a decision mid-lane | deploy, then tell the owner                                                             |

Requests from the owner during a lane (solid thumbs icons, a Steer button, a bigger file limit) became tickets. They joined the current wave if they touched different files, or the next wave if not. A bug the owner hit went to the front of the queue. When the owner changed a priority, the coordinator wrote the new order down before acting on it.

## Running a ticket

Every ticket gets its own git worktree, its own branch, a generated brief and one agent. The agent works alone in that folder and reports once, when CI has finished.

**Coordinator steps (about one minute):**

```bash
scripts/hadron.sh start 948                       # claim it in Hadron
git worktree add ../Kaiju-wt948 -b kobe-948-not-configured origin/main
cp CLAUDE.local.md ../Kaiju-wt948/                  # local infra notes, gitignored
scripts/hadron.sh brief 948 > ../Kaiju-wt948/BRIEF.md   # untracked; the agent reads only this
```

Then the coordinator starts a background subagent with a short prompt from a fixed template (`docs/agent-prompt.md`). The brief carries the ticket, criteria, spec and decisions, so the prompt adds only what the brief lacks: what just merged, a decision from today, the files to start from.

**The prompt template, in full:**

```text
Implement KOBE-<N> in ../Kaiju-wt<N> (branch kobe-<N>-<slug>). Work only there.
Read BRIEF.md first (ticket, criteria, spec, decisions), then CLAUDE.md and
docs/parallel-work.md. Read other code and ledgers only as needed; prefer grep.

<What the brief lacks: what just merged, a binding decision, files to start from.>

Rules: tests first; a new dependency gets a licence entry; user-facing docs:
update docs/guide/ in the same change, or note in the ledger why none is needed;
notes in docs/ledger/KOBE-<N>.md (under ~150 lines, link evidence, no pasted logs).
To bring the branch onto main run scripts/onto-main.sh and act on what it prints.
Before pushing run pnpm verify (it formats, so commit after it). Open a PR, then
wait for CI with exactly one background `gh pr checks <n> --watch`; never write
loops around pgrep or sleep. Fix failures. Don't merge, don't touch Hadron.

No interim status messages: report once, when CI has finished.
Final report, at most 150 words: PR number, CI status, criteria met (ac-1 ...),
open questions, and your token use (input/output).
```

**Model per job.** The cost of a lane is mostly tokens, so each job gets the cheapest model that does it well.

| Job                                                        | Model                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Coordinator; review of auth, database, isolation, security | Opus                                                                                                               |
| Ticket implementation                                      | Opus since 2026-10-11, the owner's choice of quality over cost (Sonnet before, after a weekly usage limit was hit) |
| Review of ordinary web or service code                     | Sonnet                                                                                                             |
| CI watching, rebases, ledger and Hadron bookkeeping        | Haiku                                                                                                              |

**What the ticket agent does,** in order:

1. Reads the brief, the project's CLAUDE.md and the parallel-work rules. Reads other code only as needed.
2. Writes failing tests for each criterion, then the code to pass them.
3. Updates the user guide if a member, admin or in-sandbox agent sees the change.
4. Keeps notes in `docs/ledger/KOBE-<N>.md`: plan, decisions, open questions, evidence per criterion.
5. Runs `pnpm verify`, which checks only what the branch affects plus every repo-wide guard. On a shared machine, verify runs under a file lock so only one agent's test suite uses memory at a time.
6. Commits, pushes, opens the PR, and watches CI with one background command. It fixes failures until CI is green.
7. Sends one report of at most 150 words. The coordinator records the cost in Hadron from it.

**Why the report is short:** everything the coordinator reads goes into its context, which must last the whole lane. Details live in the ledger and the PR, which the coordinator opens only when it needs them.

## Review and merge

Every PR gets one review pass, sized to what the diff touches. Findings go back to the agent that wrote the code, because it already holds the context. Only the coordinator merges, and always through GitHub's merge queue.

| The diff touches                                                          | Review                                |
| ------------------------------------------------------------------------- | ------------------------------------- |
| Database, migrations, auth, approvals, sandbox, isolation, network egress | Opus: one security and database pass  |
| Other service or web code                                                 | Sonnet: a code review of medium depth |
| Docs, CI config, chart values only                                        | The coordinator reads the diff        |

The review uses one checklist that covers correctness, tests per criterion, security, and the docs: is the user guide updated, or is the ledger's reason for no change sound? When a diff changes an API schema, the reviewer also runs an OpenAPI diff and reads it.

**After the review** the coordinator sorts each finding:

- **Fix now:** a bug the PR adds, a broken criterion, a security gap. Sent to the same agent with SendMessage; the agent fixes, re-verifies, pushes and waits for CI again.
- **Follow-up:** real, but not caused by this PR or not blocking. Filed as a new Hadron ticket with criteria and linked (KOBE-940, 946, 949 and 950 came from reviews in one day).
- **Drop:** wrong or not worth it, with a line saying why.

**Merging.** The coordinator enqueues with `gh pr merge <n>`. The merge queue runs the full test suite on the PR combined with main, so nothing reaches main less tested than the full suite. One merge at a time per area.

**Conflicts** come mostly from shared files: a what's-new page, a list of keyboard shortcuts, a registry of checks. The fix is always merge first, then push: `scripts/onto-main.sh` brings the branch onto main and prints what to resolve. The coordinator never chains merge, push and PR in one command, because twice that pushed a conflict to the queue. A PR that drops out of the queue (a conflict, a flaky test) is fixed and enqueued again.

**Flaky tests are tickets.** A test that failed in the queue once without a code cause got its own ticket and a fix the same day (KOBE-937, 939, 944, 945). Re-running until green is not allowed, since the queue is what protects main.

**Closing.** When the PR merges, Hadron moves the ticket to done, the coordinator records its cost, and removes the worktree.

## Deploy and verify

A wave is not done when it merges; it is done when it runs on the test install and its browser checks pass. Kaiju's test install (gate1) runs on the same kind of cluster as production, upgraded with Helm after every wave.

1. **Check out the merged main** at the sha to deploy, detached, in a separate checkout so no agent's work is disturbed.
2. **Run the deploy script** with that sha. It builds the service images in parallel on two remote Docker hosts, imports them to every cluster node, pins them so the node does not clean them away, takes a database backup, and runs `helm upgrade` with the saved values and `--reset-values`. It ends by checking every pod and the server's own reconcile log.
3. **Run it so it survives the session.** The deploy runs as a system unit, not a child of the coordinator's shell, so it finishes even if the coordinator's session dies. Its log goes to a file the coordinator watches.
4. **Check every node has the images,** by count, after the import. A deploy once reported success while two nodes lacked images.
5. **Run the browser specs** against the live install: a Playwright container on a build host signs in as the test owner (and a second member where sharing matters), and runs the specs for the wave plus the regression set. A failed spec is either a bug ticket or a stale test fixed in a small PR.
6. **Look at it.** For UI changes the coordinator takes screenshots in the same container and checks them, as with the solid thumbs icons and the composer's Steer button.
7. **Tell the owner** what is live, with the version tag, what changed, the spec results, and anything that did not pass.
8. **Clean up:** remove old image tags from the nodes and the build hosts, keeping the previous one for rollback.

A gate adds two steps: a gate document listing every criterion with its evidence, and a licence check that fails while any dependency is pending. The owner approves the gate ticket in Hadron, and only then does the next phase start.

## Memory, ledgers and resuming

A lane outlives any one session. Sessions end when the context fills, when the machine runs out of memory, or overnight. So the state lives in six places, each with one job, and a new session rebuilds itself from them in a few minutes.

| Record               | Where                                                              | Written by            | Holds                                                                          |
| -------------------- | ------------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------ |
| Hadron               | Ticketing service                                                  | Coordinator           | Ticket status, criteria, logs, costs, project memories                         |
| Run ledger           | `docs/RUN-LEDGER.md` in the repo                                   | Coordinator only      | A short index: current lanes, recently done, next, open problems and decisions |
| Ticket ledger        | `docs/ledger/KOBE-<N>.md` in the repo                              | The ticket agent      | Plan, decisions, open questions, evidence per criterion; under ~150 lines      |
| Coordinator memory   | Claude Code's memory folder, one fact per file, plus an index file | Coordinator           | Owner decisions with dates, lane plans, feedback on how to work, gotchas       |
| Lane log             | One memory file per lane                                           | Coordinator           | Timestamped lines: what started, merged, deployed, what is next                |
| Project instructions | `CLAUDE.md` (in repo) and `CLAUDE.local.md` (gitignored)           | Owner and coordinator | Commands, architecture, non-negotiables; local hosts and access                |

**The lane log is the most useful of these after a crash.** Each line is one event with a UTC time, e.g.:

```text
2026-12-08 ~23:40Z: #873 (930) merged, wt930 removed; #874 merged. #872 (929)
conflicts with SH-3 (7 files) -> 929 agent resolving. #875 (947) review fixes in
CI. Next: 948 after 872, then 931, then deploy + tell Chris.
```

**Resuming a session:**

1. Read `RUN-LEDGER.md` and the lane log; run `hadron.sh ignite` for in-progress tickets.
2. List the worktrees (`git worktree list`) and open PRs (`gh pr list`) to see what exists.
3. For each in-progress ticket: if its agent is gone, start a new agent in the same worktree with "resume: read your ledger and the branch's commits". Agents push early as draft PRs so a restart loses little.
4. Continue from the last "Next:" line.

**What goes in memory and what does not.** Owner decisions, how the owner wants the work run, and lessons that cost time go in memory. Code facts, git history and anything the repo already records do not. Secrets never do: memory and ledgers point to where a credential is, never its value.

## Lessons and guard rails

Each of these cost real time once. Most became a rule in a project file, a script, or a test, so the next agent cannot repeat the mistake.

| What happened                                                                                         | The rule now                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents wrote wait loops around `pgrep` or `sleep` that matched themselves and never exited            | Wait for CI with exactly one background `gh pr checks --watch`; kill leftovers after each wave                                                 |
| A squash merge silently reverted another ticket's change                                              | Merge origin/main before squashing; prefer the merge queue over manual squashes                                                                |
| A merge, push and PR chained in one command pushed a conflict                                         | Merge first, check, then push                                                                                                                  |
| The owner got a list of questions and the answers were thin                                           | One question per decision, options with a recommendation                                                                                       |
| The machine ran out of memory with many agents' test suites; the session died                         | Cap test workers per agent, serialize verify with a file lock, run deploys as system units, give the session's processes a lower kill priority |
| The build tool stripped the temp-dir variable, so tests filled a RAM-backed `/tmp`                    | Pass the temp dir through explicitly; keep temp files on disk                                                                                  |
| CI ran on every ticket's PR, about 25 minutes of browser tests each                                   | Group tickets into one PR per group; `verify` checks only what a branch affects; the merge queue runs everything                               |
| Every PR conflicted on the same three generated or shared files                                       | A ticket removed the hotspots: per-area files instead of one shared table, generated files not committed                                       |
| A helm upgrade with reuse-values kept old defaults and broke model access                             | Always `--reset-values` with the saved values file                                                                                             |
| A deploy said all nodes had images but two did not; the cluster later garbage-collected unused images | Count images per node after import; pin them                                                                                                   |
| A backup was deleted without asking                                                                   | Never delete a backup or dump without the owner's yes                                                                                          |
| A finding got lost between sessions                                                                   | Every unfixed finding becomes a Hadron ticket the same hour                                                                                    |
| A flaky test kept failing PRs in the queue                                                            | Each flake gets a ticket and a fix the same day                                                                                                |

**Non-negotiables live in the project's CLAUDE.md and are enforced in review,** not left to memory: for Kaiju, things like the sandbox isolation rule, row-level security on every team table, and the licence policy. A guard test in the repo fails the build on the most important ones, so even a wrong review cannot let them through.

## Replicating it on a new project

The setup takes about a day; most of it is writing the project's own rules down. Copy Kaiju's files where noted and change the names.

**1. Hadron**

- [ ] Create the Hadron project and an API key for it. Put the URL, project and key in a gitignored `CLAUDE.local.md`, never in tracked files.
- [ ] Copy `scripts/hadron.sh`; change the ticket prefix and the default agent name.
- [ ] Add the first project memories: the repo's conventions and the owner's working rules.
- [ ] Decide how tickets close: merged PR moves the ticket to done (Kaiju's choice).

**2. Repo files the agents read**

- [ ] `CLAUDE.md`: what the product is, commands (build, test, one test), architecture, non-negotiables, version pins. Keep it under a few hundred lines.
- [ ] `docs/agent-prompt.md`: the coordinator's steps, model per job, the prompt template, the review table. Copy Kaiju's and edit.
- [ ] `docs/parallel-work.md`: worktree per ticket, ledgers, verify, shared files, merging, migrations.
- [ ] `docs/RUN-LEDGER.md` with Current, Done, Next, Open problems; `docs/ledger/TEMPLATE.md` for tickets.
- [ ] `docs/specs/` for feature specs; `docs/gates/` for gate documents.

**3. Scripts and checks**

- [ ] A `verify` command that runs format, lint, typecheck and tests for what the branch changed, plus every repo-wide guard.
- [ ] An `onto-main` script that merges main into a branch and prints what to resolve, including generated files.
- [ ] Guard tests for the non-negotiables, and a public-hygiene scan if the repo is public.
- [ ] CI with a merge queue: fast checks on push, the full suite in the queue.
- [ ] A deploy script for a test environment and a browser-test runner pointed at it.

**4. The machine**

- [ ] Enough memory for the lane cap: Kaiju runs 2 to 6 agents on 12 cores and 23 GB.
- [ ] Cap test workers per agent, lock verify so one suite runs at a time, keep temp files on disk.
- [ ] Run Claude Code in tmux with lingering enabled, so a closed terminal does not end the lane.

**5. Start the first lane**

1. Start the coordinator session in the main checkout. Tell it: read `CLAUDE.md`, the run ledger and `hadron.sh ignite`; you coordinate, agents implement.
2. Give it the feature. It researches, asks decisions one at a time, writes the spec, files tickets with criteria.
3. Approve the spec and the lane plan. Say how many agents may run.
4. Let it run: it reports on each merge and deploy, asks you only for decisions, and tells you when the lane is live.
5. Watch progress in Hadron: the ready queue, in-progress tickets, criteria and costs.

**What to tell the coordinator once, at the start** (it saves these to memory):

- Ask decisions one at a time; never re-argue a recorded decision.
- Merge before push; never delete backups without asking; never print secrets.
- Every change is checked for user docs in the same PR.
- Tell me when a wave is deployed, with what changed and what failed.
