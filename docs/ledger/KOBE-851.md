# KOBE-851: AO-2: Active sessions on the console homes with CPU and memory per sandbox

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #750); earlier: in review (committed on the branch; the coordinator pushes and opens the PR)
- **Branch / worktree:** `group-153-admin-overview-sessions` in `../Kobe-g153`
- **Depends on:** none. KOBE-850 (attention area, `../Kobe-g152`) also edits `overview.tsx`:
  this ticket adds one import and one line (`<ActiveSessions kind={kind} />` right before the
  section list), so the merge is trivial.

## What was built

- **Server** `services/server/src/session-usage/`: `metrics.ts` (metrics.k8s.io reader through
  the existing `KubeClient.list`, 15 s cache per namespace and for the nodes with one request in
  flight, failures mapped to a reason), `quantities.ts` (n/u/m CPU, Ki/Mi… memory), `store.ts`
  (team reads in `withTeam()`, Site counts with `scanTeams()`; no new team setter), `report.ts`.
- **Routes** `routes/session-usage.ts`: `GET /v1/team/sessions` (`team.members.manage`),
  `GET /v1/site/sessions` (`site.usage.read`); 20 per minute per user (shared bucket,
  `session-usage:<user>`), `cache-control: private, no-store`. Wired in `app.ts`; the reader is
  built in `startup/listeners.ts` from the sandbox runtime's client and settings.
- **Chart**: `sandbox.sessionMetrics.enabled` (default true; schema, `_sandbox.tpl` defaults and
  server config). Manager ClusterRole (bound per team namespace only): `metrics.k8s.io pods [list]`.
  Orchestrator ClusterRole: `metrics.k8s.io nodes [list]`, and `nodes [list]` for allocatable
  capacity when volume-loss detection (which already grants nodes get/list) is off.
- **Web** `components/admin/active-sessions.tsx` (+ `lib/admin/api/sessions.ts`,
  `lib/admin/use-visible-poll.ts`), rendered from `overview.tsx`. Site Teams rows got an anchor
  `#team-<id>` that the Site table links to.
- **Docs**: guide `admin/team-admin.md` and `admin/site-admin.md` ("Active sessions"),
  `whats-new.md`; `docs/install.md` prerequisite row + "Session metrics (metrics-server)";
  `docs/rate-limits.md` row. OpenAPI catalog entries (team, site-people) with response schemas.
  No "For agents" change: nothing an in-sandbox agent sees or can do changed. No audit events
  (read-only views).

## Decisions

- **gVisor numbers are real, shown as is.** Checked on gate1 (2026-11-28, read-only `kubectl get
--raw`): PodMetrics for a runsc pod `u-<uuid>` reports `cpu 654664697n, memory 888492Ki` for
  container `agent`, and carries the pod's labels including `agents.x-k8s.io/claim-uid`. Warm-pool
  sandboxes ~5m / 155Mi. The figures are the pod sandbox cgroup (Sentry + guest processes + gVisor
  page cache): what the node pays and what the limits apply to, slightly above in-guest `top`.
  Documented in install.md. "Not available" is kept only for a missing/forbidden/failing API,
  `sessionMetrics.enabled: false`, or no sandbox runtime.
- **Pods are matched by the claim-uid label on the PodMetrics itself** (= `sandboxes.sandbox_id`),
  so no pod list is needed; limits come from the sandbox settings (the template's limits).
- **Totals** are every sandbox pod in the team namespace (warm pool included) against the
  members' quota `limits.cpu`/`limits.memory` (`sandbox.teamQuota`; requests if limits unset).
- **A session** = a member with an awake sandbox or a run queued/running/waiting_approval, one row
  per member; state priority waiting_approval > running > queued > idle; idle rows show "hibernates
  in N min" (last activity + the Workspace's idle minutes). An asleep sandbox with a queued run
  says "(sandbox starting)".
- **Agent names:** team and gallery agents by name; a member's personal agent shows only
  "Personal agent" (it is theirs); none pinned → "Default agent". No thread titles (coordinator
  default). No stop/hibernate actions.
- **Site Workspace link** goes to `/admin/site/teams#team-<id>` (the Site admin may not be a member,
  so the Team console is not a safe target).
- Polling 20 s while visible (`visibilitychange` stops and restarts it); the last good answer stays
  on a failed poll.
- A missing namespace (team never used) answers an empty PodMetrics list: usage 0.

## Open questions (for Chris or the coordinator)

- The Site metrics status is the first unavailable Workspace's reason; one failing namespace marks
  only that row "Not available" but shows the notice. Fine for now?
- A follow-up could add stop/hibernate actions and a cluster-wide PodMetrics read (one call
  instead of one per namespace) if Chris accepts the wider grant.

## Evidence (acceptance criteria → test or command output)

- **ac-1** `charts/kaiju/tests/sandbox.cluster.test.ts` (3 KOBE-851 tests: grants, nodes when
  volume-loss off, all dropped when disabled); `session-usage/metrics.test.ts` (reads, TTL cache,
  404/403/503/500 → reasons, capacity optional, disabled reads nothing).
- **ac-2** `session-usage/session-usage.db.test.ts`: rows with member/agent/state/usage vs limit,
  totals vs quota; no title in the JSON; member 403; other Workspace by header 409; RLS check
  (unfiltered reads in `withTeam(finance)` see only finance). Web:
  `components/admin/active-sessions.test.tsx` (columns, no title column, not-available notice).
- **ac-3** db test "totals per Workspace with node usage, for Site admins only"; web test links
  `/admin/site/teams#team-<id>` and node table.
- **ac-4** web test "refreshes every 20 s while visible and stops while the tab is hidden"; db test
  "is rate limited per user"; metrics test TTL cache.
- **ac-5** `e2e/browser/tests/active-sessions.spec.ts` written, not run (coordinator runs it on
  gate1 after deploy; needs `KAIJU_USER` team admin + site admin).
- **ac-6** guide pages above; install.md "Session metrics (metrics-server)".

## Review fixes (review-g153.md)

- **M1:** a PodMetrics list refused with 403/404 in a namespace that does not exist (Workspace never
  woke a sandbox: no namespace, no RoleBinding) is "no pods" (usage 0). The Site notice comes only
  from a cluster-wide reason (`not_configured`, `disabled`, `no_metrics_api`) or every Workspace
  failing; one refused Workspace marks only its row. Tests: metrics unit + db ("fresh", "locked").
- **L1:** every metrics read has a 2 s deadline (`METRICS_CALL_TIMEOUT_MS`); the Site report reads
  8 namespaces at a time in parallel with the nodes, within a 2.5 s budget (unanswered → "error",
  cached by the reader). The web poller skips a tick while a request is pending. Tests: unit, db,
  web.
- **L2:** the Site link goes to the Teams page row on purpose: who runs what stays with the
  Workspace's team admins (privacy).
- **I1:** totals include every pod in the namespace (warm pool, eval and scan Jobs).

## Verification

- `pnpm verify` (twice, incl. after the review fixes) green except one unrelated flake: egress-proxy `src/git/real-git.test.ts` "clones
  and fetches a larger repository" timed out under load; passes alone (4/4).
- `@kaiju/server` test:db: `session-usage/` and `routes/site-routes.db.test.ts` 46/46.
- Chart tests green in `pnpm verify` (`charts/kaiju`, 434 tests).
