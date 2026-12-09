# KOBE-950: System health SH-2 follow-ups: per-namespace failures, Prometheus size cap, list cost, object-store probe permissions

- **Status:** in review (PR #880)
- **Branch / worktree:** `kobe-950-sh2-followups` in `../Kaiju-wt950`
- **Depends on:** KOBE-929 (SH-2), KOBE-948 (on main)

## Plan

1. `readTeams()` in `checks/compute/sources.ts` replaces the all-or-nothing `mapLimit` reads in
   `sandbox_pods`, `warm_pool`, `node_allocation` (`allKaijuPods`), `workspace_volumes` and
   `sandbox_evictions`.
2. Prometheus: body capped, `volumes` query filtered to the team namespace prefix in PromQL.
3. Kubernetes lists: `KubeClient.list` takes `{ signal, pageSize, maxItems }`; the health reader
   aborts at its 2 s deadline and pages at 500.
4. Object-store probe: PUT, GET, DELETE of one key; no HEAD bucket.

## Decisions

- **Partial reads keep their status.** A failing namespace is counted in the label
  ("(1 Workspace not read)") and never named; the status comes from the namespaces that answered.
  Unknown only when the namespace list fails or every namespace failed (first error's fixed
  reason). Not raised to Warning: a namespace being deleted is routine and would flap the row.
- **Long-unread namespaces warn (coordinator, review of #880):** the same namespace unread on
  every pass for over 10 minutes (`UNREAD_WARN_MS`, `HealthMemory` key `unread:<check>:<ns>`)
  turns an OK row Warning and names its Workspace, unless `teams.state = 'deleting'` (one Site
  query, only once a namespace passes 10 minutes; if it fails, no Warning). A worse status stays.
- **Probe always deletes (review of #880):** once the PUT was sent, the DELETE runs whatever the
  PUT or GET answered (a lost PUT answer may still have written); the first failing step is
  reported.
- **Warm pool clocks survive a failed read:** `HealthMemory.keepOnly()` takes prefixes of unread
  namespaces and keeps their conditions, so one failed read does not restart "none ready for
  10 minutes".
- **Abort:** `KubernetesObjectApi.list` uses only `baseServer` from its per-call options, so the
  client wraps it to call `RequestContext.setSignal()`; fetch then cancels the HTTP request. The
  reader also races the deadline, so a client that ignores the signal still gives up.
- **Bounded cost:** pages of 500 items, refused past 5,000 (the read answers Unknown with a fixed
  reason), at most one in-flight read per (kind, namespace) because every read ends by 2 s and
  the 15 s cache shares it within a pass. The cycle itself is not slowed (runner.ts untouched;
  KOBE-949 follows); evictions stay on the 10-minute cycle.
- **Prometheus cap:** 2 MiB (`PROM_MAX_BYTES`), checked on `content-length` and while streaming;
  over it the answer is `too_large` ("Prometheus answer too large", Unknown). The `volumes` query
  matches `namespace=~"<prefix>.+"`; the prefix is one of the two fixed team prefixes and is
  validated as DNS label characters before it is put in the query. Samples are still filtered by
  the listed namespaces afterwards.
- **Object store:** steps `put`, `get`, `delete`; labels "Writing to / Reading from / Deleting
  from the bucket failed". One key per server pod is reused; on a versioned bucket each probe
  leaves a noncurrent version and a delete marker of that key: documented in the guide with a
  lifecycle-rule suggestion rather than skipping the DELETE (spec §8 says the object is deleted).

## User-facing docs

`docs/guide/admin/system-health.md`: the "(N Workspaces not read)" partial answer, and the object
storage probe (steps, object-scoped key, versioned buckets).

## Open questions (for Chris or the coordinator)

- None (the unread-namespace question was settled by the coordinator; see Decisions).

## Evidence (acceptance criteria → test or command output)

- ac-1: `sandboxes.test.ts` (partial pods, all failing, warm pool clock kept), `nodes.test.ts`,
  `volumes.test.ts` (evictions), `prometheus-checks.test.ts` (workspace volumes),
  `sources.test.ts` (`readTeams`).
- ac-2: `prometheus.test.ts` (declared and streamed bodies over the cap; PromQL prefix filter;
  prefix validation), `prometheus-checks.test.ts` (query sent with the prefix).
- ac-3: `sandbox/kube.test.ts` (request aborted at the stub API server; `limit`/`continue`
  paging; `maxItems`), `sources.test.ts` (reader aborts its signal and gives up at the deadline).
- ac-4: `object-store.test.ts` (PUT, GET, DELETE only; no HEAD bucket; DELETE still runs after a
  failed or timed-out GET and after a failed PUT).
- Unread Warning: `sandboxes.test.ts` ("a namespace that stays unread"), `volumes.db.test.ts`
  (real `teams.state`).
