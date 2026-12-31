# Prompt-cache warming (KOBE-1077)

Evaluation of Pi's `cacheWarming` for Kaiju, 2026-12-30, against the pinned Pi 1.12.0. It follows item
13 and question 12 of [`component-usage-2026-12.md`](component-usage-2026-12.md) and uses the caching
measurement of [KOBE-1068](../ledger/KOBE-1068.md).

**Decision (Chris, 2026-12-30): not adopted, and set to `"off"` explicitly.** The sandbox agent now
writes `{"cacheWarming":"off"}` as Pi's `settings.json`. The findings and tests below describe Kaiju
before that change, when the file was `{}`.

## Summary

- **Warming was not active in Kaiju before the change either.** Pi's default is `"idle"` and Kaiju
  did not turn it off, but Kaiju's model entry lacks what Pi needs, so no warming request was sent.
  That was a side effect of missing metadata, not a setting: a later change to `kaiju-models` could
  have turned it on.
- **Recommendation: do not adopt.** Avoiding every cache write in KOBE-1068's 14 days would have
  saved about $2.23 at list prices, and part of those writes cannot be avoided.
- **`"idle"` would lose money as Kaiju is built now.** Outside a run the gateway writes the lowest
  thinking level into the request, so it no longer matches the conversation's cache entry.
- **Done with this ticket:** `cacheWarming` is set to `"off"` explicitly.

## 1. What Pi does

Source: `@earendil-works/pi-coding-agent` 1.12.0 (`dist/core/cache-warmer.js`, `sdk.js`,
`settings-defaults.js`, `docs/settings.md`, `docs/models.md`) and `@earendil-works/pi-ai` 1.12.0
(`dist/cache-warming.js`).

| Mode               | Behaviour                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `"off"`            | Never warms.                                                                                                   |
| `"streaming"`      | Warms only while the agent runs (for example during a long tool call), at most 60 minutes after a real request |
| `"idle"` (default) | The same, and also between runs, at most 30 minutes after the last real request                                |

A refresh repeats the last session request with a one-token output cap. It is sent at 90% of the cache
lifetime, so every 4.5 minutes for Anthropic's 5-minute cache: at most 13 refreshes in an hour of
"streaming" and 6 in 30 minutes of "idle". Each real request restarts the clock.

All of these must hold, or nothing is sent:

1. **Known lifetime.** The model declares `promptCache.short` (or `.long`) in seconds. In Pi's own
   catalog only the `anthropic`, `github-copilot` and `radius` providers have models that do.
2. **Repeatable request.** On the Anthropic API with thinking on, the model must be marked
   `compat.forceAdaptiveThinking`; the older thinking budget depends on `max_tokens`.
3. **Worth it.** Pi's estimate, from the model's prices, must show at least $0.05 saved. It assumes
   the next request is certain during a run, and 15% likely per refresh when idle.
4. **Unchanged conversation** and the same selected model.

An extension can override condition 3 through `cache_warming_decision`. Kaiju has no such handler.

### Was it active in Kaiju?

No. `settings.json` was `{}` (`services/sandbox-agent/src/models/agent-config.ts`), so the mode was
`"idle"`, also in RPC mode. But `kaijuModel()` (`services/sandbox-agent/src/kaiju-models/provider.ts`)
declares no `promptCache`, sets every price to 0 and sets no `compat`. Each blocks warming on its own
for an Anthropic model with thinking on. Bifrost plays no part: Pi decides before it sends anything.

**Test.** Real Pi 1.12.0, started by the sandbox agent through the repository's test harness, then a
recording proxy, the real model gateway and a fake upstream. The fake reported 400,000 cached tokens,
enough to pass condition 3. The "short lifetime" rows use copies of `kaiju-models` with a 12-second
lifetime, which makes Pi refresh every 2 seconds.

| `kaiju-models`                        | Pi setting        | Situation               | Warming requests |
| ------------------------------------- | ----------------- | ----------------------- | ---------------- |
| **Unchanged**                         | **`{}` (before)** | **Idle for 330 s**      | **0**            |
| **Unchanged**                         | **`{}` (before)** | **320 s `bash` call**   | **0**            |
| Short lifetime only                   | `{}`              | Idle for 5 s            | 0                |
| Short lifetime, prices                | `{}`              | Idle for 5 s            | 0                |
| Short lifetime, adaptive flag         | `{}`              | Idle for 5 s            | 0                |
| Short lifetime, prices, adaptive flag | `{}`              | Idle for 7 s            | 3                |
| Short lifetime, prices, adaptive flag | `"streaming"`     | 5 s tool wait, 5 s idle | 2, none idle     |
| Short lifetime, prices, adaptive flag | `"off"`           | 5 s tool wait, 3 s idle | 0                |

The first two rows outlast the 270 seconds at which Pi would refresh a 5-minute cache. The sixth row
shows that the same setup does warm once all three pieces are present.

## 2. If it were on: gateway, budgets, records, hibernation

"Tested" means seen in the test above; "code" means read in the source.

| Question             | During a run                                                                                                 | Outside a run                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Session token        | Sent and accepted (tested)                                                                                   | Sent and accepted (tested)                                                                                     |
| Run attribution      | The current run (tested)                                                                                     | None: the agent clears the run id at run end (tested)                                                          |
| With run tokens only | Accepted (code)                                                                                              | With `modelGateway.requireRunToken: true` (default false), refused with 401, retried once each time (code)     |
| Thinking level       | The run's level, so the request matches (tested)                                                             | **The lowest level: a "high" run was repeated with thinking disabled (tested)**                                |
| Budgets, rate limit  | Checked, reserved and counted against the member (code)                                                      | The same (code)                                                                                                |
| `run_usage`          | A `run` row with the run id, with no label of its own (code)                                                 | A `run` row with no run or thread: it counts in budgets, but not in the conversation's or agent's usage (code) |
| Audit                | Model calls are recorded in `run_usage` and the log, not the audit log; warming would not change that (code) | The same (code)                                                                                                |

**The thinking mismatch is the main problem.** Anthropic's documentation says a changed thinking
configuration always invalidates cached messages. An idle refresh would then write a new copy of the
messages at the write price and leave the real entry to expire. It would work only where the gateway's
level is the same in both cases: models without a thinking control, or runs already on the lowest
level. The gateway does this on purpose (`callThinkingLevel` in `services/model-gateway/src/thinking.ts`),
so that calls without a run cannot choose more thinking.

**Budget used up.** The gateway answers 402 and nothing is billed (tested). Pi does not stop: it
tries again at the next interval, and when calls were allowed again it resumed (tested). With a
5-minute lifetime the entry has expired by then, so that refresh would be a full-price write. A 429 or
503 is retried by `kaiju-models` for up to 60 seconds, which can also pass the 30 seconds left (code).

**Hibernation.** Warming does not keep a sandbox awake (code). The server decides from commands and
runs in Postgres (`services/server/src/sandbox-lifecycle/store.ts`), and a warming request touches
neither. At the default 15 idle minutes the pod stops and warming with it, after 3 refreshes rather
than 6. Inside the sandbox, each refresh does reset the 10-minute timer that closes an idle Pi process.

**Conversation tree.** Pi writes a `usage` entry for each refresh. After an idle one, the next message
starts beside that entry instead of after it (tested). The server's branch count
(`services/server/src/threads/card.ts`) would then report a branch nobody made (code).

## 3. Cost and benefit

### Prices (Anthropic, read 2026-12-30)

[Prompt caching documentation](https://platform.claude.com/docs/en/build-with-claude/prompt-caching),
USD per million tokens. The 5-minute lifetime runs from the start of the request that writes or reads
the entry, and each read renews it.

| Model           | Input | 5-minute write | Read | Extra cost of a miss (write − read) | Refreshes paid for by one avoided miss |
| --------------- | ----- | -------------- | ---- | ----------------------------------- | -------------------------------------- |
| Sonnet 5.5, 5.6 | 2.00  | 2.50           | 0.10 | 2.40                                | 24                                     |
| Sonnet 4.6      | 3.00  | 3.75           | 0.30 | 3.45                                | 11.5                                   |
| Opus 5.5, 5.6   | 4.00  | 5.00           | 0.20 | 4.80                                | 24                                     |

### Break-even (calculated, assuming the thinking mismatch is fixed)

If all refreshes are sent, warming pays when the chance that the member returns in the covered time is
above _refreshes × read ÷ (write − read)_. Gaps under 5 minutes gain nothing: the cache is still warm.

| Model           | 3 refreshes (default hibernation; covers gaps of 5 to 18.5 min) | 6 refreshes (covers up to 32 min) | Smallest prompt Pi would warm: in a run / idle |
| --------------- | --------------------------------------------------------------- | --------------------------------- | ---------------------------------------------- |
| Sonnet 5.5, 5.6 | 12.5%                                                           | 25%                               | 22k / 192k tokens                              |
| Sonnet 4.6      | 26%                                                             | 52%                               | 16k / 230k tokens                              |
| Opus 5.5, 5.6   | 12.5%                                                           | 25%                               | 11k / 96k tokens                               |

- **Gains:** a large prompt with one tool call, approval or question lasting 5 to about 50 minutes
  (Sonnet 4.6) or 60 minutes (the others, Pi's limit); a long conversation whose member often
  returns after 5 to 18 minutes.
- **Loses:** a conversation that has ended, an approval nobody answers, a member who returns after the
  sandbox hibernated and the cache expired.
- **No effect:** steady chats and quick tool loops, small prompts, and providers that cache on their own.

### Against KOBE-1068's measurement

**Measured** (test install, 14 days to 2026-12-24, agent runs on Anthropic):

| Model      | Calls | Cache read | Cache write | Read share | Write share |
| ---------- | ----- | ---------- | ----------- | ---------- | ----------- |
| Sonnet 4.6 | 42    | 16,707,801 | 426,392     | 97.5%      | 2.5%        |
| Sonnet 5.5 | 19    | 998,563    | 317,255     | 75.9%      | 24.1%       |

**Calculated** from those rows at the prices above:

| Model      | Average prompt | One refresh | One miss avoided | Upper limit on savings, 14 days |
| ---------- | -------------- | ----------- | ---------------- | ------------------------------- |
| Sonnet 4.6 | 408k tokens    | $0.12       | $1.41            | 426,392 × $3.45/M = $1.47       |
| Sonnet 5.5 | 69k tokens     | $0.007      | $0.17            | 317,255 × $2.40/M = $0.76       |

The limit of **$2.23** treats every written token as an expired entry and warming as free. Neither is
true: the first call of a conversation and each new message must be written anyway. The Sonnet 5.5
average is also below the 192k at which Pi would warm when idle. With only 61 calls, this shows what
warming was worth on this install, not what it would be worth on a busier one.

**Not measured:** how many writes followed an expired entry, how long the gaps were, and how much
sooner the first token arrives. The totals cannot show these.

### The query that would settle it

Read-only, for an operator role that can read every Workspace's rows. It was run only on four made-up
rows in an embedded Postgres, to check that it works.

```sql
BEGIN READ ONLY;
WITH calls AS (
  SELECT model, run_id, at,
         cache_write_tokens AS written, cache_read_tokens AS read,
         lag(at) OVER w AS prev_at, lag(run_id) OVER w AS prev_run,
         lag(input_tokens + cache_read_tokens + cache_write_tokens) OVER w AS prev_prompt
    FROM run_usage
   WHERE kind = 'run' AND route = 'anthropic' AND status = 200 AND NOT aborted
     AND thread_id IS NOT NULL AND at >= now() - interval '30 days'
  WINDOW w AS (PARTITION BY team_id, thread_id, model ORDER BY at)
), gaps AS (
  SELECT *, EXTRACT(epoch FROM at - prev_at) / 60 AS gap_min,
         CASE WHEN run_id = prev_run THEN 'in run' ELSE 'between runs' END AS phase
    FROM calls WHERE prev_at IS NOT NULL
)
SELECT model, phase,
       CASE WHEN gap_min < 5 THEN '1: under 5' WHEN gap_min < 15 THEN '2: 5-15'
            WHEN gap_min < 30 THEN '3: 15-30' WHEN gap_min < 60 THEN '4: 30-60'
            ELSE '5: 60+' END AS gap,
       count(*) AS pairs,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY prev_prompt) AS median_prefix,
       sum(prev_prompt) AS prefix_tokens,
       sum(LEAST(prev_prompt, GREATEST(prev_prompt - read, 0), written)) AS rewritten_tokens
  FROM gaps GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
ROLLBACK;
```

`rewritten_tokens` × (write − read price) is what warming could save in that row. "In run" rows from 5
to 60 minutes are the case for `"streaming"`; "between runs" rows from 5 to 30 minutes are the case for
`"idle"`. Compaction and edited messages also cause rewrites, so the figure is on the high side.

## 4. Recommendation

**Do not adopt either mode.** The measured upper limit is about $2 in two weeks, against changes in
Pi's model entry, the gateway and usage reporting.

1. **Set it off explicitly (done):** `GUARDED_CONFIG` writes `{"cacheWarming":"off"}`. Before, only
   missing metadata prevented warming, and adding catalog prices, a cache lifetime or the adaptive
   flag to `kaijuModel()` would have removed those blocks one by one. A real-Pi test
   (`services/sandbox-agent/src/cache-warming.real-pi.test.ts`) gives Pi all three and shows that it
   sends no refresh with Kaiju's file, while a second Pi without the setting does.
2. **Look again if the query shows real spend:** as a suggested threshold, more than $20 a month of
   rewrites in "in run" gaps of 5 to 60 minutes.

If it is adopted later, `"streaming"` only, in the smallest form:

- **Control:** a Site admin checkbox per Anthropic provider, off by default, beside **Gateway prompt
  caching**. No member or agent setting.
- **Pi:** the server sends the lifetime, the catalog prices and the adaptive flag in the model file;
  the sandbox agent writes `"streaming"` or `"off"`.
- **Spend:** a separate `cache_warm` usage kind, shown in the usage dashboard and the conversation's
  cost, and still counted in every budget. The sandbox would supply that label, so it must never
  change what is billed.

`"idle"` would also need the gateway to use the ended run's thinking level, a rule for run tokens after
a run, and the branch count fixed.

## Not verified

- Real Anthropic behaviour: the fake upstream does not cache. The effect of the thinking mismatch comes
  from Anthropic's documentation.
- Bifrost was not in the test. KOBE-1068 showed that v2.9.1 forwards Pi's cache markers unchanged.
- The statements marked "code" above.
