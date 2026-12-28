# Ticket agent handoff

How the coordinator hands a ticket to an agent while keeping token use low. Rules for the agent
itself are in [parallel-work.md](parallel-work.md).

## Coordinator steps

```bash
scripts/hadron.sh ignite                 # compact briefing (add --full for project notes)
scripts/hadron.sh next                   # or pick from "Ready now"
scripts/hadron.sh start <N>              # backlog -> ready if needed, claim
git worktree add ../Kaiju-wt<N> -b kobe-<N>-<slug> origin/main
cp CLAUDE.local.md ../Kaiju-wt<N>/
scripts/hadron.sh brief <N> > ../Kaiju-wt<N>/BRIEF.md   # untracked; the agent reads only this
```

Before starting a ticket, check the other open tickets: don't run two tickets at once that touch
the same area (`tenancy/<area>.ts`, a route module, `packages/protocol`), unless one is meant to
wait for the other. Rebase and conflict rounds cost a full re-run of the tests and review. Two
migration tickets can run at once when the second is stacked on the first: start its worktree
from the first branch (`git worktree add ../Kaiju-wt<N> -b <branch> origin/<first-branch>`) and
name the base in the prompt; `scripts/onto-main.sh <base>` keeps it current (see
[parallel-work.md](parallel-work.md#bringing-a-branch-onto-main-or-onto-another-branch)). Audit
events and the OpenAPI document are no longer conflict hotspots (KOBE-815).

## Model per job

| Job                                                                    | Model  |
| ---------------------------------------------------------------------- | ------ |
| Coordinator; review of auth, RLS/migrations, sandbox isolation, policy | Opus   |
| Ticket implementation (Opus since 2026-10-11)                          | Opus   |
| Mechanical fixes                                                       | Sonnet |
| CI watching, rebase/merge chores, ledger and Hadron bookkeeping        | Haiku  |

Ticket agents use Opus (Chris, 2026-10-11); use Sonnet only for mechanical fixes. This matches
[development-process.md](development-process.md).

## Prompt template

Fill the angle brackets; keep the prompt to the brief plus these lines. Don't paste spec text or
other ledgers into it — `BRIEF.md` already holds what the ticket needs.

```text
Implement <KOBE-N> in ../Kaiju-wt<N> (branch kobe-<N>-<slug>). Work only there.
Read BRIEF.md first (ticket, criteria, spec, decisions), then CLAUDE.md and docs/parallel-work.md.
Read other code and ledgers only as needed; prefer grep over reading whole files.

<Anything the brief lacks: dependencies that just merged, a binding decision, files to start from.>

Rules: tests first; a new dependency, image or service gets an entry in THIRD_PARTY_LICENSES.md
(`pnpm licenses:update`; images, chart components and services: a row in
tools/license-check/inventory.yaml; outside MIT/Apache/BSD/MPL: mark it `pending: gate review`
with a reason and carry on, never stop to ask);
user-facing docs: decide how the change belongs in docs/guide/ (served at /docs and /llms.txt) and
update the pages in the same change, or note in the ledger why none is needed; a user-visible
change also adds a release note (docs/release-notes/<YYYY-MM-DD>-<HHMM>-<slug>.yaml, UTC, see
its README; public text, no install details or secrets) for the What's new dialog, else
`release-note: none` and the reason in the ticket's ledger (CI checks a guide change has one or
the other);
notes in docs/ledger/KOBE-<N>.md (template; stay under ~150 lines, link
evidence instead of pasting logs). An audit event's docs/audit-log.md row goes in its area's
packages/db/src/audit/events/<area>.doc.ts, then `pnpm --filter @kaiju/db audit:doc`; never edit
the table or commit services/server/openapi.json. To bring the branch onto main (or onto
<base>), run `scripts/onto-main.sh [<base>]` and act on what it prints. Before pushing run
`pnpm verify` (it formats, so commit after it; it checks only what the branch affects plus every
repo-wide guard, and the coordinator or the merge queue runs `pnpm verify:full`). Open a PR, then wait for CI with exactly one background `gh pr checks <n> --watch`; never
write until/while loops around pgrep or sleep (they outlive you and never exit). Fix failures.
Skip packages/db/drizzle/meta/*_snapshot.json when reading diffs: generated. Don't merge, don't
touch Hadron.

No interim status messages: report once, when CI has finished.
Final report, at most 150 words: PR number, CI status, criteria met (ac-1 ...), open questions,
and your token use (input/output) for `scripts/hadron.sh cost`.
```

A ticket that adds a migration lands it first in its own small PR (schema, migration, RLS policy,
probe fixtures, nothing else), then the feature PR follows without a snapshot in its diff. Two
agents can then work on a migration ticket's feature half while the next migration goes through.

## Review, sized by risk

| Diff touches                                                                | Review                                   |
| --------------------------------------------------------------------------- | ---------------------------------------- |
| `packages/db`, migrations, auth, approvals/HMAC, sandbox, isolation, egress | Opus: one security + DB pass on the diff |
| Other service or web code                                                   | `/code-review medium` on the PR          |
| Docs, CI config, chart values only                                          | Coordinator reads the diff               |

`services/server/openapi.json` is not committed (KOBE-815), so a change to a request or response
schema (zod in a route module or `@kaiju/protocol`) shows only as a source change. When a diff
touches routes, `services/server/src/openapi/` or `packages/protocol`, the reviewer runs
`pnpm --filter @kaiju/server openapi:diff [base-ref]` (default `origin/main`; builds both sides,
about two minutes) and reads the API diff.

One review pass per PR with a combined checklist (it includes: is docs/guide/ updated, or is the
ledger's reason for no doc change sound?); send findings back to the same agent
(`SendMessage`) rather than starting a new one, so it keeps its context. Reviewers read the `.sql`
migrations and the journal, never `drizzle/meta/*_snapshot.json` (generated, 10k+ lines each).

## After merge

```bash
scripts/hadron.sh close <N> <pr>         # complete -> done (refuses gate tickets KOBE-1..4)
scripts/hadron.sh cost <N> <in> <out> <dollars> <model>   # from the agent's report; not optional
git worktree remove ../Kaiju-wt<N>
ps -Ao pid,etime,command | grep shell-snapshots   # kill any wait loop the agent left behind
```

Start a fresh coordinator session per wave; `docs/RUN-LEDGER.md` is the handoff.
