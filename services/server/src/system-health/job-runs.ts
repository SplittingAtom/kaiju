import { sql, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import { KubeApiError } from "../sandbox/kube.js";

/**
 * The background job record (KOBE-928, spec §5.4): one `system_job_runs` row per job with its
 * interval and the outcome of its recent passes, written beside the job's `kaiju_job_runs_total`
 * increment and read by the `background_jobs` check. Any replica may write (the upserts keep the
 * latest times with GREATEST). A failure is stored as a fixed class, never its message (which may
 * hold internal addresses). Recording never fails a job: a write that fails is logged at `warn`,
 * at most once per job per 10 minutes.
 */

export const JOB_ERROR_CLASSES = [
  "timeout",
  "database",
  "kubernetes",
  "network",
  "partial",
  "other",
] as const;
export type JobErrorClass = (typeof JOB_ERROR_CLASSES)[number];

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** A pass that ran but part of whose work failed (already logged); recorded as `partial`. */
export class PartialPassError extends Error {
  constructor(what: string) {
    super(`${what}: part of the pass failed`);
    this.name = "PartialPassError";
  }
}

/** The fixed class of a job failure (`partial`: the pass ran but some of its work failed). */
export function errorClassOf(err: unknown): JobErrorClass {
  if (err instanceof PartialPassError) return "partial";
  if (err instanceof KubeApiError) return "kubernetes";
  if (typeof err !== "object" || err === null) return "other";
  const { name, code, message } = err as { name?: unknown; code?: unknown; message?: unknown };
  if (name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT") return "timeout";
  if (typeof message === "string" && /timed? ?out/i.test(message)) return "timeout";
  if (typeof code === "string" && NETWORK_CODES.has(code)) return "network";
  // SQLSTATE: five characters, digits and upper-case letters (pg's DatabaseError).
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return "database";
  if (err instanceof Error && err.cause !== undefined) return errorClassOf(err.cause);
  return "other";
}

export type JobRunOutcome =
  | { readonly phase: "started" }
  | { readonly phase: "succeeded" }
  | { readonly phase: "failed"; readonly errorClass: JobErrorClass };

/** Writes one pass event of `job` (its interval refreshed each time). Throws on a database error. */
export async function recordJobRun(
  db: KaijuDb,
  job: string,
  intervalS: number,
  outcome: JobRunOutcome,
  at: Date = new Date(),
): Promise<void> {
  const interval = Math.max(1, Math.round(intervalS));
  const ts = at.toISOString();
  if (outcome.phase === "started") {
    await db.execute(sql`
      INSERT INTO system_job_runs (job, interval_s, last_started_at)
      VALUES (${job}, ${interval}, ${ts}::timestamptz)
      ON CONFLICT (job) DO UPDATE SET interval_s = excluded.interval_s,
        last_started_at = GREATEST(system_job_runs.last_started_at, excluded.last_started_at)`);
    return;
  }
  if (outcome.phase === "succeeded") {
    await db.execute(sql`
      INSERT INTO system_job_runs (job, interval_s, last_succeeded_at, failures_in_row)
      VALUES (${job}, ${interval}, ${ts}::timestamptz, 0)
      ON CONFLICT (job) DO UPDATE SET interval_s = excluded.interval_s,
        last_succeeded_at = GREATEST(system_job_runs.last_succeeded_at, excluded.last_succeeded_at),
        failures_in_row = 0`);
    return;
  }
  await db.execute(sql`
    INSERT INTO system_job_runs (job, interval_s, last_failed_at, failures_in_row, last_error_class)
    VALUES (${job}, ${interval}, ${ts}::timestamptz, 1, ${outcome.errorClass})
    ON CONFLICT (job) DO UPDATE SET interval_s = excluded.interval_s,
      last_failed_at = GREATEST(system_job_runs.last_failed_at, excluded.last_failed_at),
      failures_in_row = system_job_runs.failures_in_row + 1,
      last_error_class = excluded.last_error_class`);
}

/** Records job passes for one process; never throws. */
export interface JobRunRecorder {
  record(job: string, intervalS: number, outcome: JobRunOutcome): Promise<void>;
  /**
   * Runs `pass`, recording its start and its outcome; the pass's own result or error passes
   * through. `skipped(result)` true (another replica held the job's lock): no outcome recorded.
   */
  track<T>(
    job: string,
    intervalS: number,
    pass: () => Promise<T>,
    skipped?: (result: T) => boolean,
  ): Promise<T>;
}

/** Wraps one job's passes (given to a job's `start()`); `untracked` records nothing. */
export type PassTracker = <T>(
  pass: () => Promise<T>,
  skipped?: (result: T) => boolean,
) => Promise<T>;
export const untracked: PassTracker = (pass) => pass();

export const trackerFor =
  (recorder: JobRunRecorder, job: string, intervalS: number): PassTracker =>
  (pass, skipped) =>
    recorder.track(job, intervalS, pass, skipped);

const WARN_EVERY_MS = 10 * 60_000;

export function createJobRunRecorder(
  db: KaijuDb,
  log: Pick<Logger, "warn">,
  now: () => Date = () => new Date(),
): JobRunRecorder {
  const warned = new Map<string, number>();
  const record = async (job: string, intervalS: number, outcome: JobRunOutcome) => {
    try {
      await recordJobRun(db, job, intervalS, outcome, now());
    } catch (err) {
      const t = now().getTime();
      if (t - (warned.get(job) ?? -Infinity) >= WARN_EVERY_MS) {
        warned.set(job, t);
        log.warn({ err, job }, "could not record a background job pass");
      }
    }
  };
  return {
    record,
    async track(job, intervalS, pass, skipped) {
      await record(job, intervalS, { phase: "started" });
      try {
        const value = await pass();
        if (skipped?.(value) !== true) await record(job, intervalS, { phase: "succeeded" });
        return value;
      } catch (err) {
        await record(job, intervalS, { phase: "failed", errorClass: errorClassOf(err) });
        throw err;
      }
    },
  };
}

/** A recorder that writes nothing (tests, and processes without a database). */
export const NO_JOB_RUNS: JobRunRecorder = {
  record: async () => undefined,
  track: (_job, _interval, pass) => pass(),
};

export interface JobRunRow {
  readonly job: string;
  readonly intervalS: number;
  readonly lastStartedAt: Date | null;
  readonly lastSucceededAt: Date | null;
  readonly lastFailedAt: Date | null;
  readonly failuresInRow: number;
  readonly lastErrorClass: JobErrorClass | null;
}

const toDate = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

export async function readJobRuns(db: KaijuDb): Promise<JobRunRow[]> {
  const res = await db.execute<{
    job: string;
    interval_s: number;
    last_started_at: Date | string | null;
    last_succeeded_at: Date | string | null;
    last_failed_at: Date | string | null;
    failures_in_row: number;
    last_error_class: JobErrorClass | null;
  }>(sql`SELECT job, interval_s, last_started_at, last_succeeded_at, last_failed_at,
                failures_in_row, last_error_class
           FROM system_job_runs ORDER BY job`);
  return res.rows.map((r) => ({
    job: r.job,
    intervalS: Number(r.interval_s),
    lastStartedAt: toDate(r.last_started_at),
    lastSucceededAt: toDate(r.last_succeeded_at),
    lastFailedAt: toDate(r.last_failed_at),
    failuresInRow: Number(r.failures_in_row),
    lastErrorClass: r.last_error_class,
  }));
}
