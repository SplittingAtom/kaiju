# KOBE-871: Tool cards: live elapsed-time counter to a tenth of a second while a tool runs

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-871-tool-elapsed` in `../Kaiju-wt871`
- **Depends on:** none

## Plan

- `apps/web/lib/chat/tool-clock.ts` (new, pure): per tool call `ToolClock` in the server's clock
  (envelope `ts` of `tool.call`, `approval.requested`/`approval.resolved`, `tool.result`);
  elapsed = end − call − approval waits; `formatToolDuration` (tenths); run-level `RunClock`
  (browser − server offset).
- `live.ts`: `ToolActivity.clock`, `LiveRun.clock`; `applyRunEvents(run, events, receipt?)` takes
  the batch's receipt time and the run's history seq (from the controller) to learn the offset.
- `lib/chat/ticker.ts` (new): one shared `setInterval` (100 ms, 1 s under
  `prefers-reduced-motion: reduce`), started by the first subscriber, stopped by the last;
  `useTick(active)` via `useSyncExternalStore`.
- `components/chat/tool-elapsed.tsx` (new): the header's time; `tool-call.tsx` renders it.

## Decisions

- D1/D2 from Chris (2026-12-03) applied as written.
- **Format scoped to tool cards.** `formatDuration` in `lib/chat/history.ts` is shared with the
  reasoning block's "step 12 s"; it is unchanged. Tool cards use the new `formatToolDuration`
  ("4.8 s", "12.4 s", "1 min 12.3 s"), keeping the app's "s"/"min" unit style rather than the
  ticket's "4.8s, 1m 12.3s" shorthand. Tenths are cut, not rounded, so the counter never shows
  more than the final value.
- **Everything in server time.** The live counter reads server-now as `Date.now() − offset`, and
  the final duration is `result.ts − call.ts − waits` from the same envelopes, so the counter and
  the final value differ only by delivery jitter (ms): no visible jump (ac-3).
- **Skew (ac-5).** Each event gives `receipt − ts` = skew + age. Events above the run's history
  seq (live) are fresh: their minimum is the skew. Replayed events (reload) only bound it from
  above, so without a live event the skew is taken as 0 unless a replayed event came from the
  browser's future (clock behind). Same idea as the notebook clock's `pastInstant` (review L2).
  The live counter's start is thus the client receipt of `tool.call` up to latency, and after a
  reload it resumes from `tool.call.ts`.
- A call that gets no result before the run ends (interrupted, failed) freezes at the terminal
  event's `ts`; a denied call shows no counter.
- The ticking span is `aria-hidden`; the status label stays the announced text. A finished
  duration is not hidden (as before).

## Open questions (for Chris or the coordinator)

- **D1 for reloaded/old threads.** A finished card loaded from history (no live events in this
  tab) is timed by Pi's clock (assistant entry → tool-result entry), which includes the approval
  wait; the web client has no approval timestamps for past runs. Excluding it there needs the
  server to expose approval request/resolve times per tool call (follow-up ticket?). Guide says
  so in `chat/composer.md`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `components/chat/tool-elapsed.test.tsx` "counts up in tenths every 100 ms";
  `status-cues.test.tsx` "a running card shows its run time…" (through the fake server).
- ac-2: `tool-clock.test.ts` "pauses while waiting for approval…"; `tool-elapsed.test.tsx`
  "pauses while waiting for approval and keeps it out of the final duration".
- ac-3: `tool-clock.test.ts` formatting; `rich-history.test.tsx` now expects "12.0 s" for a
  history card; `tool-elapsed.test.tsx` "shows a history card's duration in tenths".
- ac-4: `tool-elapsed.test.tsx` "shares one ticker…", "ticks once a second when … reduced
  motion", aria-hidden check.
- ac-5: `tool-clock.test.ts` "clock offset"; `live.test.ts` "learns this browser's clock offset
  from live events only"; `tool-elapsed.test.tsx` "resumes a reloaded call from its start".
- ac-6: tests above; guide: `getting-started.md`, `chat/composer.md`, `whats-new.md`.
- No new dependency, image or service (no licence inventory change).
