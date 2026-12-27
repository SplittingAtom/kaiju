# KOBE-795: DW-8: Kubernetes namespace teardown

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #764); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-166-dw8-k8s-teardown` in `../Kobe-g166`, stacked on
  `group-164-dw6-deletion-job` (DW-6, KOBE-793) and DW-3 (KOBE-790)
- **Depends on:** DW-6 (the `kubernetes` later-step hook). Spec `docs/specs/delete-workspace.md`
  §2.4, §5.9, §6, D12, D17.

## Decisions

- **Hook, in spec order.** `kubernetesStep()` (`workspace-deletion/kubernetes.ts`) is the DW-6
  `laterSteps.kubernetes` handler, wired in `startup/jobs.ts` with the server's own sandbox
  Kubernetes client (`process-jobs.ts` passes `c.sandbox`). It runs after `object-storage`
  (DW-7), so until DW-7 lands a Workspace waits there and never reaches this step in production.
- **Hook signature widened.** `LaterStepHandler` now gets a second argument `LaterStepContext`
  (progress as read, a locked `update`, the job clock, `alertNamespaceStuck`, `underHoldLock`).
  It conflicts with DW-7's `stop` argument (review M1, see below).
- **Which namespace.** `<prefix><slug>` from `teams.slug` (immutable; released only at `deleted`,
  after this step). Deleted only when the namespace read just before is labelled
  `team-namespace=true` and `team-id=<the team>`, with UID **and** resourceVersion preconditions
  (409: re-read next tick). A namespace of that name labelled otherwise (or unlabelled) is left
  alone and the step completes (the provider never used it either). Foreground propagation (new
  `DeleteOptions.propagationPolicy`; default stays Background).
- **Admission.** Policy 1 already matched namespace DELETE with the prefix rule (target =
  `request.name`). Added defense in depth: a DELETE also needs the team-namespace and team-id
  labels on `oldObject` (new variable `deletedLabels`). Self-check: a server-side dry-run delete of
  the **release namespace** (a delete of a missing namespace never reaches admission, and the
  release namespace always exists) must be refused naming the configured prefix. It runs in the
  provider's existing admission self-check (RBAC refusal, a chart without the verb, is accepted
  there) and, cached per process, before the step's first real delete (RBAC refusal is a step
  failure there). Shared in `sandbox/namespace-delete-check.ts`.
- **Polling and stuck.** The job ticks every minute; each tick reads the namespace. The step
  records `deletion_progress.kubernetes = {namespace, deleteRequestedAt, stuckAt, remaining,
finalizers}` (new optional schema field, default null). `deleteRequestedAt` is the job's clock
  at the first delete (or the first time it saw someone else's delete). After 30 minutes
  Terminating: `remaining` from the namespace controller's `True` conditions
  (`NamespaceContentRemaining`, `…FinalizersRemaining`, `…DeletionContentFailure`, discovery and
  group-version failures), finalizers from `metadata.finalizers` + `spec.finalizers`, names and
  messages only, bounded (20 × 500 chars). Read from the namespace object only (`get namespaces`,
  already granted): the RoleBinding inside may already be gone while it terminates.
- **Alert once** under the `teams` row lock (a second leader's write is declined when `stuckAt` is
  already set): error log (team id, remaining, finalizers; no namespace name, it carries the slug,
  §5.16), gauge `kaiju_workspace_deletion_namespaces_stuck` (set in the halted-gauge pass from the
  rows, Workspaces at `step:kubernetes` with `stuckAt`), Site admin email
  `namespaceStuckMessage` via `mailDeletionAdmins` (new `JobAdminMail` kind `namespace_stuck`).
  Not a halt: polling goes on; never a patch, never finalizer removal.
- **No namespace / no client.** No namespace: done at once (ac-4). A server without sandbox
  configuration has no Kubernetes client and no team namespace can exist: the step is a no-op.
- **`GET …/deletion`** progress gets `kubernetes: {namespace, stuckSince, remaining, finalizers}`.
- **Fake kube** (`testing/fake-kube.ts`): dry-run deletes are recorded in `dryRunDeletes` (not
  `calls`, so existing "no delete" assertions hold) and simulate the policy's prefix refusal;
  deleting a Namespace removes everything in it, or leaves it Terminating while it has
  `metadata.finalizers`.

## Review g166 (fixed, additive commit)

- H1: the Kubernetes step now honours legal holds. `runUnit` throws `HoldFound` when a hold covers
  the Workspace before any later-step handler runs, and the delete itself is sent through
  `LaterStepContext.underHoldLock` (team transaction: `lock_timeout` 5 s, `lockLegalHolds`, `teams`
  row FOR UPDATE, `workspace_hold_blocks` check, then the delete, then commit), so a hold approval
  waits on the lock. Tests: `kubernetes-step.db.test.ts` "halts on a hold that covers the Workspace
  at the Kubernetes step …" and "halts when a hold is approved between reading the namespace and
  deleting it" (halted `legal_hold`, no delete, namespace and PVC kept; both failed before the fix).
- M2: the deletion job runs on server replicas only (`serverJobs`, never on the scheduler), so the
  delete verb moved to its own ClusterRole `…-namespace-teardown` bound to the server SA only. The
  scheduler runs under a new SA `<fullname>-scheduler` with every other binding the server has
  (orchestrator ClusterRole, release Role, RuntimeClass reader, Rancher `updatepsa`); team
  RoleBindings name both (`schedulerServiceAccount` in the sandbox config, optional for older
  configs). Admission: policy 1 and the NetworkPolicy policy match both users; a new rule refuses a
  namespace DELETE by anyone but the server; RoleBinding subjects may be either SA. Chart tests
  "namespace delete reaches the server only (KOBE-795)" both ways; e2e 38 `auth can-i` both ways.
  Upgrade note: existing team RoleBindings gain the scheduler at their next convergence.
- M3: `kube.test.ts` pins `?dryRun=All` on a dry-run delete (stub API) and the preconditions body and
  `propagationPolicy=Foreground` of a real one. The self-check now also dry-runs a delete of an
  unlabelled `<prefix>*` namespace when one exists and requires the label rule's refusal
  (`namespace-delete-check.test.ts`, provider self-check case); with none present, the label rule
  is proven by the e2e and chart tests only. Self-check tests assert no real delete is sent.
- L1: `remainingOf` replaces the namespace name with `<namespace>`; the stuck log line carries the
  condition types and finalizer names only. L4: the runbook explains the `kubernetes` and
  `foregroundDeletion` finalizers (kept in the report: hiding `kubernetes` would hide a real stall).
  L5: install guide wording.
- L2 (not done, by design): team namespaces carry no release-specific label (`managed-by` is the
  same for every release), and two releases with one prefix would already collide on namespace
  names; the team-id equality check (a random UUID) is the barrier. A release label plus
  admission rule would need a reconcile backfill; left for a follow-up if wanted.
- M1 (DW-7 conflict): not resolved here, per the coordinator; when stacked on DW-7, add `stop()` to
  `LaterStepContext` and keep both sides. The ledger line saying a one-argument DW-7 handler still
  type-checks was wrong (DW-7's handler takes `stop` as its second argument).

## Merge with DW-7 (group-165, review M1 resolved)

- `LaterStepContext` gains `stop()`; DW-7's `objectStorageStep` takes `(teamId, ctx)` and calls
  `ctx.stop()`. Both `laterSteps` keys in `startup/jobs.ts`; both progress fields (`objects`,
  `kubernetes`, the latter now `.catch(null)` like `objects`) and both `progressView` keys; both
  metrics and `docs/metrics.md` rows; one site-admin bullet per step, only "deleted" still to come.
- One legal-hold helper: `underHoldLock` now runs DW-7's `lockDeletingTeam` (lock timeout,
  statement timeout, `lockLegalHolds`, `teams` FOR UPDATE, state and hold check) instead of its own
  copy.
- After the merge: server unit 4820 passed; chart 454; telemetry 89; DB `src/workspace-deletion`
  (object storage included), `workspace-state-jobs`, `startup-seeds` and the fake-kube DB tests 72
  passed; typecheck + lint, prettier, rename guard, site wording, public hygiene ok.

## Docs

`docs/install.md`: Isolation paragraph (delete confined, two dry runs), new section "Workspace
deletion and namespaces" with the "A namespace stays Terminating" runbook, upgrade note (RBAC +
admission change). `docs/guide/admin/site-admin.md` (namespace step, stuck email, progress field).
`docs/metrics.md` row. No new audit event, no license inventory change (no new component).

## Evidence (acceptance criteria → test or command output)

- ac-1: `charts/kaiju/tests/sandbox.cluster.test.ts` "grants the team-namespace reconcile exactly
  its verbs" (namespaces now include `delete`), "lets the server bind only the manager role, and
  delete namespaces only cluster-scoped", "confines the server's namespace deletes to labelled team
  namespaces under the prefix"; self-check case: `sandbox/provider-team.test.ts` "dry-runs a
  namespace delete outside the prefix …", "refuses to provision when the policy lets a namespace
  delete … through", "provisions when RBAC grants no namespace delete"; `namespace-delete-check.test.ts`.
  On k3d: `e2e/run/38-workspace-namespace-teardown.sh` dry runs as the server ServiceAccount
  (outside the prefix; unlabelled under the prefix).
- ac-2: `workspace-deletion/kubernetes.test.ts` (another team's label, unlabelled, not a team
  namespace: never deleted; changed between read and delete: 409, nothing deleted);
  `kubernetes-step.db.test.ts` "never deletes a namespace labelled for another team".
- ac-3: `kubernetes.test.ts` "deletes … then polls until it is gone", "after 30 minutes in
  Terminating …"; `kubernetes-step.db.test.ts` "deletes the Workspace's namespace and PVCs, polls
  …" and "after 30 minutes Terminating records what is left, alerts once and keeps polling" (one
  email over three ticks, gauge 1 then 0, no patch, finalizers unchanged).
- ac-4: `kubernetes.test.ts` "is a no-op …"; `kubernetes-step.db.test.ts` "passes a Workspace with
  no namespace straight through" (and without a Kubernetes client).
- ac-5: `e2e/run/38-workspace-namespace-teardown.sh` (sourced by `e2e/run.sh` after 37): a used
  Workspace (`teams` row, sandbox ensured, PVC present) moved to `step:kubernetes`; the real job
  deletes its namespace, PVCs gone, progress moves to `step:settlement`, the e2e team's namespace
  UID unchanged. **Not run locally** (no k3d on this workstation); it runs in CI's k3d job.
- Local runs: server unit 4804 passed; chart 449 passed; telemetry 89; DB: `src/workspace-deletion`,
  `workspace-state-jobs`, `startup-seeds` and every DB test using the fake kube passed; typecheck +
  lint (server, chart, telemetry), prettier, rename guard, site wording, public hygiene: ok.
