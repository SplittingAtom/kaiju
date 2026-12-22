# KOBE-904: Pi 1.4 out of PI_PREVIOUS_MINORS; what happens to a sandbox whose Pi is refused

- **Status:** in review (PR #1011)
- **Branch / worktree:** `kobe-969-904-cleanup` in `../Kobe-wt969` (with KOBE-969)
- **Depends on:** KOBE-1046 (PR #1009, merged) makes the literal change: `PI_PREVIOUS_MINORS = ["1.6"]`
  (Pi 1.10 pinned), so Pi 1.4 is refused with `unsupported_version` (ac-2: the list holds no 1.4;
  it holds 1.6 for the next move instead of being empty).

## Investigation (2026-12-21, read-only on gate1)

Sandboxes on Pi 1.4 images (built before 0ef80b177, KOBE-890, 2026-12-05 05:50 UTC), all
**Suspended**: `kobe-team-team1/kobe-sandbox-bkws4` (pre-rename `kobe-sandbox:local-e324bb1f2aee`,
claim of one Team1 member) and `kobe-team-stock-analysis/u-db7edc17-…` (`local-6d03f3499056`). No
Running sandbox is on a Pi 1.4 image (the Running ones are on 2026-12-11 or later images). The
current server pods logged no "previous Pi minor" warning (no 1.4 hello since their start).

**Hibernated sandbox: recovers by itself.** A wake of a Suspended Sandbox
(`provision` in `services/server/src/sandbox/provider/claims.ts`, `resume`) replaces the stored pod
template wholesale with `sandboxPodSpec(current settings)`, image included, before setting
`Running`; claim and workspace volume are kept. The pod therefore starts on the current image and
Pi. Covered by `provider-lifecycle.test.ts` "re-applies the pod template from the current settings
(image, …)". Seen on gate1: Team1's `kobe-sandbox-9nxpt` (claimed 2026-11-09, pre-rename image era)
now carries `kaiju-sandbox:local-f7cf2ab97691`, the current image, after its wakes.

**Running sandbox: did not recover (fixed here).** A sandbox running when an upgrade drops its
minor is refused; the agent exits 1 (`#onFatal`), the kubelet restarts it on the same image
(`restartPolicy` Always, CrashLoopBackOff, phase stays Running). A wake found the owned pod "live"
and returned it; nothing changed its template, so each message failed until the member stayed idle
long enough for idle hibernation. Not the case on gate1 today, but it will be at the next minor
drop (1.6) for any sandbox running across that deploy.

## Fix

- `staleImageCrashLoop(pod, image)` (`sandbox/pod-termination.ts`): a Running/Pending pod whose
  container image is not the current `sandbox.image` and whose container restarted and is not
  ready. A pod on the current image, or a healthy old one (accepted previous minor), is never
  reported.
- On a wake (`provision`, wake only, at most one replacement per wake as KOBE-636), such a pod's
  Sandbox gets the current template (`resume`, guarded by resourceVersion) and the pod is deleted,
  so agent-sandbox starts one on the new image. Claim, Sandbox and `/workspace` volume stay; audit
  `sandbox.restarted` (`cause` `stopped`, `podReason` e.g. `CrashLoopBackOff`); the member sees the
  existing "restarting" notice.
- Tests first: `pod-termination.test.ts` (5) and `provider-lifecycle.test.ts` (3) failed before.
- Stale comments: `sandbox-agent/src/version.ts` ("refuses anything outside 1.4.x and 1.0.x"),
  `kaiju-models/pi-ai.d.ts`, `kaiju-exec/pi-api.d.ts` ("the pinned Pi 1.4.0") now name the pinned
  version constant; `pi-version.ts` names the pinned minor `1.10.x` (the rest came with #1009).
  `pi-version.test.ts` already refuses a `1.4.0` hello (from #1009).
- `docs/install.md`: paragraph on a refused running sandbox next to the ended-pod one.

## Verification

- `services/server` `src/sandbox` + `src/sandbox-lifecycle`: 50 files, 546 tests green; typecheck
  clean.

## Docs

- release-note: none. No new member text or setting: a member whose sandbox was stuck after an
  upgrade now gets the existing "restarting" notice and the run goes on. The admin behaviour is in
  `docs/install.md` (not the guide).
