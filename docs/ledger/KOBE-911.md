# KOBE-911: Kaiju documents e2e run ends run.interrupted with no output

- **Status:** root cause not yet found; diagnostics that will name it land with PR #834
- **Branch / worktree:** `kobe-911-documents-interrupted` in `../Kaiju-wt911`

## Symptom

`e2e/run/43-compaction-and-stop.sh`, step "Kaiju documents: the docx and pdf skills produced and
read back the files offline": the gallery run ends `terminal=run.interrupted` after 4.8-6.5 s,
`first_token_ms=-`, empty text. Seen in the `e2e (suite)` job of three runs on 2026-12-05:

| Run (attempt)                        | Run id                               | terminal_ms |
| ------------------------------------ | ------------------------------------ | ----------- |
| 47531419745 (1), PR #827 merge queue | b49738a2-5d31-4b83-8f9b-b86275368579 | 6547        |
| 47531652616 (1), PR #830             | 6047f85e-99e5-4542-a90a-52dd93fce9da | 4854        |
| 47540317785 (1), PR #826             | ccda3604-7ed4-494a-a70d-4d748d100f93 | 6356        |

All three passed on re-run. About 3 of the ~20 suite runs since 14:35 that day failed this way.

## Evidence

- **The run never reached the model.** The Diagnostics step prints the model gateway's log (both
  replicas). Every other run of the gallery sequence has its `model call` records (the data run
  two, the system-prompt run one, the code run two); the documents run has none, in all three
  failures. So Pi never sent the first request: the interruption happens while the run starts (new
  thread, new Pi), before the bash tool ever runs. Memory pressure from reportlab, Pi 1.6's bash
  output or spill handling and kaiju-exec are ruled out as causes.
- **Not memory.** In a k3d cluster with the CI gVisor release (20260928.0), a pod with a 1 GiB
  limit ran 1.7 GB of node processes plus a 1.2 GB Python allocation without any kill: the pod's
  memory limit is not enforced on gVisor sandboxes in k3d (the pod cgroup showed 36 MB used).
- **Not reproduced by repetition.** 32 documents runs on a k3d cluster on a remote Docker host
  (same images as main at 450a809, same gVisor release): all completed. In CI, dispatched suite
  runs on this branch repeated the step: 24 documents runs (two shards, 12 each), then 3 × 8
  repetitions of the whole gallery sequence: all completed. Only the _first_ documents run of a
  suite has ever failed (3 of ~20 first runs, 0 of ~90 repeats), so the trigger is something that
  happens once per suite, at that point of it.
- **Not the Pi idle reaper or the process cap.** Suites with `KAIJU_PI_IDLE_MS=20000` (Pis reaped
  every 20 s, overlapping run starts throughout) and with `KAIJU_MAX_PI_PROCESSES=2` (an eviction
  at almost every run start): every gallery run completed (8 documents runs each). Locally, 80
  thread starts through the agent and the real Pi 1.6.1 with a cap of 2 and a 1.5 s idle reaper:
  no Pi exit.
- **Not the budget stop just before it.** A suite repeating "budget stop, then the gallery
  sequence" 8 times (each with a fresh budget above the spend so far): 8 budget stops, 8
  completed documents runs.
- **Not the KOBE-290 slow-start request.** Its model call was closed by Pi's abort (gateway record
  `aborted: true` about 5 s before the stop test printed), so the fake model's 120 s answer never
  reaches anyone.
- **Not the lost-sandbox sweep.** `lostRuns()` only takes runs leased more than `lostGraceMs`
  (30 s) ago; the documents run is at most 6.5 s old when it ends. What is left that ends a run
  `run.interrupted` this early: a `pi.exited` frame (Pi died, here before its first request) or a
  reconnect whose `hello` no longer lists the run (`not_resumed`), or a Stop (`cancelled`).
- **When it happens.** The documents run starts about 41 s after the budget stop, 97 s after the
  KOBE-290 stop test and 8 min after the owner's sandbox claim in every run, failed or passed; no
  one-off timer lines up with the three failures only.
- The server's own log for the run is gone in all three: the server pods are replaced later in the
  suite (`54-chart-upgrade.sh`), and the Diagnostics step did not dump the suite member's sandbox
  logs.

## What the next failure will show

A documents run that does not complete now prints, at once, its run events (the
`run.interrupted` payload's `reason`), its audit rows (`run.interrupted` with its `cause`:
`pi_exited`, `not_resumed` or `sandbox_gone`), the member sandboxes' agent warnings (with this
change "Pi process exited" carries the signal and Pi's stderr tail) and the server's lines for the run and the sandbox wire. That separates a Pi crash at
start from a wire reconnect, which the evidence above cannot.

## Changes

- The agent's "Pi process exited" warning now carries the run id, the signal and the tail of Pi's
  stderr (the `pi.exited` frame had them; the log only had the exit code).
- The e2e chat helper prints the `run.interrupted` reason (`sandbox_lost` or `cancelled`).
- `run_diagnostics` in `e2e/run/42-model-gateway-run.sh`, called when the documents run does not
  complete (above).
- The Diagnostics step dumps the agent logs of the suite's member sandboxes (`kaiju-team-e2e`).

## Docs

No guide change: nothing a member, admin or in-sandbox agent sees or can do changes (agent log
fields and e2e diagnostics only).
