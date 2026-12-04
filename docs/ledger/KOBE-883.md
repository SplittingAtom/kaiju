# KOBE-883: Learn from this chat: passes fail with schema_rejected and the reason is not logged

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-883-learn-schema` in `../Kaiju-wt883`
- **Depends on:** none (follows KOBE-393 SMB5)

## Root cause (gate1, glm-5.3-flash, Ollama Cloud)

- gate1 read-only: the 3 failed passes (2026-11-25 x2, 2026-12-04) made 2 calls each, both HTTP 200,
  555-769 output tokens (cap 16 384), 1-4 s: never truncated, never a refusal. The provider kind
  is `ollama`, so no `response_format` is sent (structured output only for `openai`, KOBE-393).
- Reproduced without reading content: the failed pass's input rebuilt in the gate1 server pod
  in a read-only transaction, sent straight to Bifrost with the owner's virtual key (decrypted
  in-process, never printed), each reply reduced to its shape (zod paths/codes, lengths, finish
  reason). 59 replies:
  - every reply finished `stop`; candidates were always valid;
  - 25 (42%) failed the schema, **all in `skill_hints`**: extra keys on a hint (`confidence`,
    `reason`, `kind`, `evidence`, `note`, ...), a summary over 300 characters, a missing summary;
  - 6 (10%) were not JSON, each failing within the last few characters (the one inspected: a
    bare string where a key belongs in the last skill hint).
  - With `response_format: json_schema` sent anyway (6 replies), Ollama did not enforce it: an
    extra hint key and a non-JSON reply still came back. So sending the schema is no fix.
- Why the whole pass failed: `memoryExtractorOutputSchema` is strict over the whole reply, so one
  bad skill hint rejected every candidate; the retry hit the same ~50% and the pass failed (observed pass failure: 3 of 12).

## Fix

1. `parseMemoryExtractorOutput` (protocol) checks the envelope (both arrays, counts, no other
   key) and then each candidate and skill hint on its own: an invalid element is dropped and
   counted (`dropped`), with `issues` (path + zod code, at most 20, never values or unknown key
   names). Envelope failures and non-JSON stay `schema_rejected` with `stage` `json`/`shape`.
   The zod contract schema itself is unchanged.
2. `execute.ts` logs each refused reply ("learning pass reply refused": attempt, stage, issues,
   reply length, finish reason, whether the structured format was asked for) and each reply with
   dropped items; invalid candidates count as `dropped` (and `replied`) in the event, audit and
   `usage.counts`, plus `usage.counts.invalid {candidates, skill_hints}`.
3. The server-call client reports `finish_reason` and reply length through `onReply` (also for
   truncated/empty replies), never the text.
4. Eval scoring follows the pass: a reply with dropped items is used (`outcome ok`), counted as
   not schema-valid first, and `dropped.schema_invalid` counts the invalid candidates.

Expected effect on gate1: every JSON reply now completes the pass; a pass fails only if both
attempts are non-JSON (~1% at the observed rate).

## Decisions

- **ac-3 accept-and-drop does not conflict with a written decision.** KOBE-393 / SM15 say
  "Validate output: schema" and the retry rule; nothing requires one bad element to fail the
  reply, and the screen already drops candidates one by one. Per-element strictness is kept
  (an element with an unknown key, e.g. the `extractor-invalid-extra-key` fixture's
  `instructions`, is dropped, not stripped). Envelope faults (missing array, too many items,
  extra top-level key) still refuse the whole reply.
- Prompt text unchanged (a fix in the prompt would be v4 with new recordings; not needed).
- The adversarial `site-scope` fixtures (v1-v3) now pass by the candidate being dropped rather
  than the reply being refused; no Site candidate reaches the screen either way.

## Member-facing state (ac-4)

- Today a failed pass is announced in the chat (status notice) with the server's sentence
  ("The learning model's answer couldn't be read, twice. Try again.") and Try again from
  - › Memory; To review lists suggestions only and opens only after a successful pass. The
    states are unchanged; the guide (`docs/guide/memory.md`, Learn from this chat) now says a
    malformed suggestion is left out and only an unreadable answer, twice, stops the pass.

## Open questions (for Chris or the coordinator)

- ac-2's "a pass over the Christmas Markets thread succeeds" is for the coordinator after deploy.
- To review shows nothing for a failed pass (only the chat notice). Out of scope here; a
  follow-up if wanted.

## Evidence (acceptance criteria -> test or command output)

- ac-1: `memory-learn-pass.outcomes.db.test.ts` "fails schema_rejected after the retry" (log lines
  by shape, no content); `learning.test.ts` "reports where a reply failed without any of its
  text"; `gateway-client.test.ts` "tells the caller the finish reason and reply length".
- ac-2 (partial): root cause above; fix in code; post-deploy pass check pending (coordinator).
- ac-3: `learning.test.ts` "drops invalid candidates and skill hints and keeps the rest";
  outcomes DB test "drops an invalid candidate or skill hint and keeps the rest, in one call".
- ac-4: guide sentence; states checked as above.
