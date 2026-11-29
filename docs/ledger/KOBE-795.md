# KOBE-795: DW-8: Kubernetes namespace teardown

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (branch committed, not pushed)
- **Branch / worktree:** `group-166-dw8-k8s-teardown` in `../Kobe-g166`, stacked on
  `group-164-dw6-deletion-job` (DW-6, KOBE-793) and DW-3 (KOBE-790)
- **Depends on:** DW-6 (the `kubernetes` later-step hook). Spec `docs/specs/delete-workspace.md`
  §2.4, §5.9, §6, D12, D17.

## Decisions

- **Hook, in spec order.** `kubernetesStep()` (`workspace-deletion/kubernetes.ts`) is the DW-6
  `laterSteps.kubernetes` handler, wired in `startup/jobs.ts` with the server's own sandbox
  Kubernetes client (`process-jobs.ts` passes `c.sandbox`). It runs after `object-storage`
  (DW-7), so until DW-7 lands a Workspace waits there and never reaches this step in production.
- **Hook signature widened, compatibly.** `LaterStepHandler` now gets a second argument
  `LaterStepContext` (progress as read, a locked `update`, the job clock, `alertNamespaceStuck`).
  A one-argument handler (DW-7, DW-9) still type-checks; the only DW-6 line changed is the call.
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
