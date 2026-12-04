# KOBE-887: flaky team-apps validation test

- Cause: "takes one validation per member at a time" slept 30 ms and assumed the first
  (catastrophic-pattern) validation was still in flight; it sometimes had finished.
- Fix: test only. The test now holds Alice's first validation open on a deferred the test
  releases, waits until the validator has been entered, then checks the second call (503
  `validation_busy`), that Bob is not blocked, and that the first completes once released.
  No production change; the pool's own one-per-owner rule stays covered by `validate-pool.test.ts`.
- Guide: no change needed (test only, nothing a member, admin or agent sees).
