# Documentation review, part C: specs and ledgers (KOBE-1051, 2026-12-26)

Scope: items 4 and 5 of KOBE-1051, specs (`docs/specs/**`, Hadron specs) and ledgers
(`docs/ledger/**`). The guide (part A) and the operator and internal docs (part B) are reviewed
separately. Sources: Hadron tickets and specs (read only), `git log` of `origin/main`, merged pull
requests, and the ticket ledgers.

## 1. Repository specs (ac-4)

Every spec in `docs/specs/` now opens with a **Build status** block: status, the tickets and PRs
that built it, where the build diverged from the spec, decisions changed later, and what is
still open. Spec bodies are unchanged. Divergences come from the ticket ledgers; each names its
ticket.

| Spec                            | Status                                    | Open                                                |
| ------------------------------- | ----------------------------------------- | --------------------------------------------------- |
| `agent-builder.md`              | Implemented                               | none                                                |
| `agent-creator.md`              | Implemented                               | none                                                |
| `agents-roster.md`              | Implemented                               | email notices, search and sort, owner notifications |
| `connector-resources.md`        | Implemented (later follow-ups open)       | KOBE-1125, KOBE-1126                                |
| `context-viewer.md`             | Implemented                               | none                                                |
| `conversation-tree.md`          | Implemented                               | none                                                |
| `delete-workspace.md`           | Implemented                               | none                                                |
| `egress-access.md`              | Implemented                               | none                                                |
| `file-editor.md`                | Implemented                               | none                                                |
| `gallery-agents.md`             | Implemented, partly superseded (KOBE-254) | none                                                |
| `html-iteration.md`             | Implemented                               | none                                                |
| `specs/kobe-admin-mcp.md`       | Implemented                               | none                                                |
| `mcp-apps-host.md`              | Implemented                               | KOBE-838 (drop pre-rename app names)                |
| `mcp-skills.md`                 | Implemented                               | none                                                |
| `memory-notes-view.md`          | Implemented                               | `@note` mentions (deferred)                         |
| `memory-workbench.md`           | Implemented                               | umbrella KOBE-955 still backlog                     |
| `notebooks.md`                  | Implemented                               | none                                                |
| `projects-in-conversations.md`  | Implemented (gate not run)                | gate KOBE-594                                       |
| `rename-kaiju.md`               | Partially implemented                     | KOBE-754 (RN-10), KOBE-838                          |
| `site-member-credentials.md`    | Implemented                               | none                                                |
| `skill-builder.md`              | Implemented                               | none                                                |
| `smart-starters.md`             | Implemented, extended (KOBE-968)          | none                                                |
| `split-conversations.md`        | Implemented                               | none                                                |
| `sso-oidc-scim.md`              | Partially implemented                     | KOBE-632, 635, 644, 1041                            |
| `system-health.md`              | Implemented                               | none                                                |
| `theming.md`                    | Partially implemented (optional parts)    | KOBE-504 (T8), KOBE-505 (T9)                        |
| `thread-file-map.md`            | Implemented                               | none                                                |
| `thread-lineage-and-folders.md` | Implemented                               | none                                                |
| `workspace-git.md`              | Partially implemented (gate not run)      | KOBE-769 gate run                                   |
| `workspaces.md`                 | Implemented                               | none                                                |

Counts: 26 implemented (one of them partly superseded, one extended), 4 partially implemented,
0 superseded as a whole, 0 not started. Projects in conversations is counted as implemented,
although its gate never ran. The git integration is counted as partial, because its gate run
is part of its last build ticket.

Eleven built specs still have an original status line that says "draft", "awaiting approval",
"in progress" or "nothing is built": agent-builder, connector-resources, delete-workspace,
egress-access, mcp-skills, memory-notes-view, memory-workbench, projects-in-conversations,
skill-builder, smart-starters and system-health. The new block says the line is out of date. The
line itself stays, as part of the agreed text.

## 2. Hadron specs

28 Hadron specs. Hadron has only `draft` and `approved`; ten built specs are still `draft`.

| Hadron spec                                 | Hadron status | Tickets         | Build status                                                                      |
| ------------------------------------------- | ------------- | --------------- | --------------------------------------------------------------------------------- |
| v1.0 Product Spec (umbrella) `4aea67ce`     | approved      | 7 done          | Implemented                                                                       |
| Platform Foundation `2529cc88`              | approved      | 9 done          | Implemented                                                                       |
| Identity, Teams & Governance `ab527001`     | approved      | 9 done          | Implemented (D7's SSO deferral lifted by the SSO spec)                            |
| Sandbox Runtime `333e717a`                  | approved      | 8 done          | Implemented (Pi moved 1.x to 1.10, KOBE-890, KOBE-1046)                           |
| Conversations, Runs & Streaming `f47aeb26`  | approved      | 6 done          | Implemented                                                                       |
| Policy, Approvals & Egress `fed3b51c`       | approved      | 5 done          | Implemented (extended by Egress access)                                           |
| Models & Budgets `1f9b854e`                 | approved      | 5 done          | Implemented                                                                       |
| Agents, Skills, Gallery & Orbit `37e2256b`  | approved      | 34 done         | Implemented; gallery partly superseded (KOBE-254), skills extended by v1.2        |
| Workspace Features `e7bdebc2`               | approved      | 5 done          | Implemented; projects model superseded by Workspaces (`b1e23088`)                 |
| MCP Connectors & Web Search `5fb155cf`      | approved      | 21 done         | Implemented; built-in web search later removed (KOBE-606, via MCP connectors now) |
| Personal Schedules `e999c4e6`               | approved      | 2 done          | Implemented                                                                       |
| v1.1 Conversational Enhancements `0c460537` | approved      | 33 done         | Implemented                                                                       |
| v1.2 Skills System `297b36e1`               | approved      | 41 done         | Implemented                                                                       |
| v1.3 Semantic Memory `4b0acbf3`             | approved      | 63 done         | Implemented                                                                       |
| MCP Apps Host `7119888c`                    | approved      | 10 done         | Implemented (KOBE-838 cleanup open, not linked to the spec)                       |
| Thread lineage and folders `71dcf77b`       | draft         | 6 done          | Implemented                                                                       |
| Conversation tree `e8b1281a`                | draft         | 9 done          | Implemented                                                                       |
| Agents rosters `4a057ebf`                   | draft         | 9 done          | Implemented                                                                       |
| Workspaces `b1e23088`                       | draft         | 8 done          | Implemented                                                                       |
| Tokenomics `141d12ca`                       | draft         | none            | Not started (placeholder, 2026-11-10)                                             |
| Egress access `34074f6c`                    | draft         | 4 done          | Implemented                                                                       |
| Threads panel file map `dc9b1ed8`           | draft         | 5 done          | Implemented                                                                       |
| Admin MCP server `aebf89f6`                 | draft         | 7 done          | Implemented                                                                       |
| SSO, OIDC, SCIM `d930af9a`                  | draft         | 9 done, 3 open  | Partially implemented (KOBE-632, 635, 644)                                        |
| Rename to Kaiju `7423e332`                  | approved      | 9 done, 1 open  | Partially implemented (KOBE-754)                                                  |
| Workspace git `6d287131`                    | approved      | 12 done, 1 open | Partially implemented (KOBE-769 gate run)                                         |
| Smart Starters `2cdcd01a`                   | draft         | 5 done          | Implemented                                                                       |
| Split conversations `a6b44699`              | draft         | 4 done          | Implemented                                                                       |

Seventeen repository specs have no Hadron spec. Their tickets were filed without a `spec_id`:
agent builder, agent creator, connector resources, context viewer, delete Workspace, file
editor, gallery agents, HTML iteration, MCP skills, memory notes, Memory Workbench, notebooks,
projects in conversations, Site member credentials, skill builder, system health, theming. The
v1.x and foundation specs live only in Hadron and the product spec.

## 3. Ledgers (ac-1 for item 5)

973 ledgers: 955 ticket ledgers and 18 lane, gate and batch ledgers.

- **Status drift, fixed.** 848 ledgers of tickets that are done in Hadron had a Status line
  that never moved past "in review", "in progress", "PR pending", "ready for review" or
  "committed on <branch>, not pushed". 825 of them now read `merged (PR #N)`. Each PR number was
  matched to a merge commit on `origin/main`, through the ticket's branch, the PR title or the
  PR the line already named. Where the old line said more than the PR, the old text is kept
  after `earlier:`. Group-branch tickets with no PR of their own were mapped by hand to the PR
  that carried them: KOBE-451, 528..530, 573, 586, 588, 593, 599, 603, 604, 606, 612..615, 617,
  619..622, 626..634, 715, 722, 768, 896, 912. KOBE-55, the artifacts epic, now says every part
  merged. Only the Status line changed.
- **Left as they are.** 22 done tickets have multi-part or partial lines, for example "phase 1
  merged, phase 2 done on gate1" or "PR 1 merged, PR 2 in review". Rewriting those would mean
  rewriting the ledger. The index shows their merge state from git: KOBE-1, 202, 213, 241, 255,
  414, 449, 525, 548, 557, 563, 567, 568, 605, 718, 757, 911, 931, 966, 967, 979, 1047.
- **Lane ledgers.** These were stale: agents roster, thread lineage, group 47, ci-speed,
  contracts, contracts cleanup and the 2026-12-25 dependency triage. They now carry a done or
  merged status with their PRs. The other lane ledgers already end with a summary. Workspaces,
  projects, conversation tree and skills phase A each have their own summary section.
- **Open tickets.** The only open ticket with a ledger is KOBE-769. Its ledger has the template
  fields and points to `git-gate.md`. Ledgers missing for open tickets: KOBE-863..865 and
  KOBE-1065/1073, which are in review or in progress, and every backlog ticket. Infra tickets
  keep their notes outside the repository, so those are left as they are.
- **Template drift, not fixed.** 58 ledgers have no `**Status:**` line. Most are from the MCP
  Apps lane (KOBE-430..441) and coordinator notes. 60 ledgers are over the ~150-line guideline.
  Neither is trivial to fix without rewriting, so both are listed in the index.

### Archive and index policy (proposal)

A flat folder of ~970 files is unwieldy to browse. The paths, though, are referenced from specs,
ledgers, briefs (`scripts/hadron.sh brief` greps `docs/ledger/`), the release-note check and
`git log`. Moving files into archive folders would break those references and buy little.

1. **Keep every ledger where it is. Do not archive.**
2. **Index, generated.** `node scripts/ledger-index.mjs` writes `docs/ledger/INDEX.md`. It has one
   line per ledger: the title, plus the merge state read from git (`merged #N`) or the ledger's
   own Status line. The coordinator regenerates it at gates and after a lane. Ticket agents do
   not touch it, and CI does not check that it is current, so it never blocks a ticket. CI runs
   the generator's unit test (`scripts/ledger-index.test.mjs`).
3. **Status lines.** Hadron is the record of ticket status, and the index shows merge state from
   git. A ledger's Status line records what the ticket agent last saw. Coordinators set it to
   `merged (PR #N)` when they land a group branch, if they touch the ledger anyway. Backfills
   like this one are done in bulk at reviews, not per ticket.
4. **Epic and lane ledgers** end with a status line naming the PRs, as they do now.

## 4. Questions for Chris (one decision each)

1. Ten Hadron specs are fully built but still `draft`: rosters, tree, lineage, Workspaces, egress
   access, file map, admin MCP, Smart Starters, split conversations and SSO. Should they be set
   to `approved`, given that Hadron has no `implemented` state?
2. KOBE-955 (Memory Workbench umbrella) is in backlog, but all four parts (KOBE-956..959) are
   done. Should it be closed?
3. KOBE-594, the Projects in conversations gate, was never run. Its gate document was merged in
   PR #513. Should it be closed, or folded into the final gate KOBE-1079?
4. Tokenomics (`141d12ca`) has been an empty placeholder since 2026-11-10. Parts of it shipped
   elsewhere: model prices KOBE-977, sparklines KOBE-978 and the Usage page. Keep it, or retire
   it?
5. Agents-roster leftovers have no tickets: email notices, search and sort, owner notifications.
   Should they be filed, or dropped?
