# KOBE-907: Flaky real-git "larger repository" test (curl 52 Empty reply)

- **Status:** merged (PR #829)
- **Branch / worktree:** `kobe-907-real-git-flake` in `../Kaiju-wt907`
- **Migrations / endpoints:** none.

## Root cause

Reproduced on the first loop iteration with 14 busy loops on a 12-core machine. With
`GIT_TRACE_CURL` and the proxy's audit rows printed on failure, the failing request was the
clone's last `POST git-upload-pack` (the `done` round): the audit row read
`outcome: failed, reason: upstream_timeout, bytesDown: 13`, and curl reported "Empty reply from
server" exactly 5.02 s after it sent the request.

Two things together produced it:

1. **Harness idle timeout = git's keep-alive interval.** The 13 bytes are upload-pack's v2 section
   header `000dpackfile\n`. After it, `clone -q` makes pack-objects quiet, and upload-pack sends
   its first empty keep-alive packet only after `uploadpack.keepAlive`, which defaults to **5 s**
   (git-config(1)). The test harness ran the proxy with `idleTimeoutMs: 5_000`, so the upstream
   TLS idle timer fired whenever pack-objects needed more than about 5 s for the ~11 MiB repository
   on a loaded machine. Production's idle timeout is 300 s (`KAIJU_EGRESS_IDLE_TIMEOUT_MS`), well
   above git's keep-alive, so real users don't hit this cut. The test harness is where it happens.
2. **The proxy turned that cut into an empty reply (a real proxy defect).** `relay.ts` called
   `res.writeHead()` as soon as the upstream head arrived. Node then reports `headersSent` as
   true, but it sends the head only with the first body write. The 13 bytes were shorter than the
   credential scanner's hold-back (`SecretScanner` keeps the last `longest needle - 1` bytes), so
   nothing was written. On the timeout `fail()` saw `headersSent`, took the "already answering"
   branch and destroyed the socket: git got no status line at all. A real user whose git request
   fails before the first relayed body byte (deadline, idle, sandbox closed by the tunnel
   registry) would have seen the same unexplained `curl 52` instead of the proxy's 504/502
   message.

Ruled out: server `headersTimeout`/`requestTimeout` (60 s + bounds; the request had been fully
read), keep-alive reuse (every git response carries `Connection: close`, and curl opened a fresh
connection per request), Content-Length vs chunked handling (the head was never sent), and
backpressure (13 bytes).

## Fix

- `services/egress-proxy/src/git/relay.ts`: the response head goes out together with the first
  body bytes the scanner cleared, or at the end of the stream. Before that, a failure is still
  answered with its status and message (504 for `upstream_timeout`).
  Both upstream handlers now return once a failure is set: a failure before the first relayed
  byte now ends `res` with the proxy's own answer, and the upstream's `end` (queued behind the
  chunk that failed, e.g. a reflected credential in a one-chunk body) would otherwise end it again
  ("write after end"). The first CI run caught this; without the guard
  `git-proxy.test.ts` showed 3 unhandled errors on every local run, and none with it.
- `services/egress-proxy/src/testing/git-harness.ts`: new `idleTimeoutMs` option (default
  unchanged, 5 s).
- `services/egress-proxy/src/git/real-git.test.ts`: the real-git suite uses `idleTimeoutMs: 30_000`,
  well above git's 5 s keep-alive.
- Deterministic test (`git-proxy.test.ts`, "answers a timeout before any body byte was relayed
  with 504"): a fake host sends `000dpackfile\n` and stalls; with a 1 s idle timeout the sandbox
  must get 504 naming `upstream_timeout`, and none of the held bytes. It failed before the fix
  (status 0, an empty reply) and passes after it.

## Evidence

- Before the fix, under load: failed at loop runs 1 and 3 (curl 52, audit `upstream_timeout`
  after 5.0 s, 13 bytes down).
- **AC-2:** after the fix, 50 consecutive passes of
  `vitest run src/git/real-git.test.ts -t "larger repository"` under parallel load: 14 busy-loop
  processes on 12 cores and the whole egress-proxy suite in a loop alongside (load average 15-21).
  Each run took about 18 s.

## Docs

No guide change: no member, admin or agent-visible behaviour changes. The only visible effect is
that a failed git request now gets the proxy's error message where it used to get an empty reply.
