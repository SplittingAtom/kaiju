import { z } from "zod";
import { deletionSequence, type DeletionStep, type TeamTable } from "@kaiju/db";
import { errorClassOf } from "../system-health/job-runs.js";
import { KubeApiError } from "../sandbox/kube.js";

/**
 * The deletion job's progress (KOBE-793, spec delete-workspace §5.7, §5.16), stored in
 * `teams.deletion_progress` in the same transaction as each batch's work, so a crash or a new
 * leader resumes exactly where it stopped. Pure: no database here.
 */

/** Steps after the table steps, each owned by a later ticket (hooks in the job). */
export const LATER_STEPS = ["object-storage", "kubernetes", "settlement", "verify"] as const;
export type LaterStep = (typeof LATER_STEPS)[number];

/** One resumable piece of the job, in run order; `key` is what the progress stores. */
export type DeletionUnit =
  | { readonly key: "freeze"; readonly kind: "freeze"; readonly step: "freeze" }
  | {
      readonly key: `table:${string}`;
      readonly kind: "table";
      readonly step: Exclude<DeletionStep, "object-storage">;
      readonly table: TeamTable;
    }
  | { readonly key: `step:${string}`; readonly kind: "later"; readonly step: LaterStep };

let units: readonly DeletionUnit[] | undefined;

/**
 * Step 1 (freeze check), every table the steps 2-11 delete themselves in plan order
 * (`deletionSequence()`, packages/db deletion-plan.ts), then the object storage (DW-7),
 * Kubernetes (DW-8), site-level settlement and verification (DW-9) steps.
 */
export function deletionUnits(): readonly DeletionUnit[] {
  units ??= [
    { key: "freeze", kind: "freeze", step: "freeze" },
    ...deletionSequence().flatMap((e): DeletionUnit[] =>
      e.step === "object-storage"
        ? []
        : [{ key: `table:${e.table}`, kind: "table", step: e.step, table: e.table }],
    ),
    ...LATER_STEPS.map((step): DeletionUnit => ({ key: `step:${step}`, kind: "later", step })),
  ];
  return units;
}

/** The unit's position; an unknown key (the plan changed in an upgrade) starts over at 0. */
export function unitIndex(key: string): number {
  const i = deletionUnits().findIndex((u) => u.key === key);
  return i < 0 ? 0 : i;
}

/** Whether the key names a unit of this build's plan. */
export function isKnownUnit(key: string): boolean {
  return deletionUnits().some((u) => u.key === key);
}

export const MAX_FAILURES = 10;
/** Busy (rows held by other transactions) this long counts as one failure (review L2). */
export const BUSY_LIMIT_MS = 60 * 60_000;
const MINUTE = 60_000;

export type Halt = "legal_hold" | "failed";

const isoTime = z.iso.datetime({ offset: true });

/**
 * The Kubernetes step's own record (KOBE-795, §5.9): the namespace it deletes, when it first
 * asked (the job's clock), and once it stayed Terminating past 30 minutes, when that was found
 * and what is left (the namespace controller's conditions and the finalizers, names only).
 */
export const kubernetesProgressSchema = z.object({
  namespace: z.string().min(1).max(63),
  deleteRequestedAt: isoTime.nullable(),
  stuckAt: isoTime.nullable(),
  remaining: z.array(z.string().max(500)).max(20),
  finalizers: z.array(z.string().max(253)).max(20),
});
export type KubernetesProgress = z.infer<typeof kubernetesProgressSchema>;
const count = z.number().int().nonnegative();

/** Kept keys reported in the progress (the count is exact; the list is a sample). */
export const MAX_KEPT_KEYS = 20;
/** Longest list cursor stored; a longer one restarts the current folder (review L2). */
export const MAX_CURSOR = 8192;
/** The sweep's folders (`teamRoots`): `teams/<id>/`, `skills/teams/<id>/`, `skills/drafts/<id>/`. */
export const SWEEP_ROOTS = 3;

/**
 * The object storage step's own cursor and counts (KOBE-794, §5.8): `drain` empties the release
 * queue, `sweep` pages through the team's folders (`root` 0: `teams/<id>/`, 1:
 * `skills/teams/<id>/`, 2: `skills/drafts/<id>/`) from `cursor`, again from the start while a pass
 * deleted anything, and
 * `finish` clears the queue's leftovers; `done` once audited.
 */
const objectsSchema = z.object({
  phase: z.enum(["drain", "sweep", "finish", "done"]),
  root: z
    .number()
    .int()
    .min(0)
    .max(SWEEP_ROOTS - 1),
  cursor: z.string().max(MAX_CURSOR).nullable(),
  pass: count,
  /** Objects deleted and kept by the current sweep pass. */
  passDeleted: count,
  passKept: count,
  /** Objects the queue drain deleted. */
  drained: count,
  /** Objects the sweep deleted (every pass). */
  deleted: count,
  /**
   * Objects left (the last, complete pass): referenced by a row, or a listed key of an odd shape
   * (a folder marker, an empty or dot segment) that is never deleted (review L1).
   */
  kept: count,
  keptKeys: z.array(z.string().max(1024)).max(MAX_KEPT_KEYS),
});
export type ObjectsProgress = z.infer<typeof objectsSchema>;

export function initialObjects(): ObjectsProgress {
  return {
    phase: "drain",
    root: 0,
    cursor: null,
    pass: 0,
    passDeleted: 0,
    passKept: 0,
    drained: 0,
    deleted: 0,
    kept: 0,
    keptKeys: [],
  };
}

/**
 * After one sweep page: the next page of the same prefix, the second prefix, another pass from
 * the start (this pass deleted something), or `finish` (a complete pass of both prefixes found
 * only kept keys, or nothing).
 */
export function advanceSweep(
  o: ObjectsProgress,
  page: {
    readonly deleted: number;
    readonly kept: readonly string[];
    readonly next: string | undefined;
  },
): ObjectsProgress {
  const passDeleted = o.passDeleted + page.deleted;
  const passKept = o.passKept + page.kept.length;
  const base: ObjectsProgress = {
    ...o,
    deleted: o.deleted + page.deleted,
    passDeleted,
    passKept,
    keptKeys: [...o.keptKeys, ...page.kept].slice(0, MAX_KEPT_KEYS),
  };
  if (page.next !== undefined && page.next.length > MAX_CURSOR) {
    // Too long to store (review L2): this folder again from its start; never the pass's end.
    return { ...base, cursor: null, passDeleted: Math.max(passDeleted, 1) };
  }
  if (page.next !== undefined) return { ...base, cursor: page.next };
  if (o.root < SWEEP_ROOTS - 1) return { ...base, root: o.root + 1, cursor: null };
  if (passDeleted > 0) {
    return {
      ...base,
      root: 0,
      cursor: null,
      pass: o.pass + 1,
      passDeleted: 0,
      passKept: 0,
      keptKeys: [],
    };
  }
  return { ...base, phase: "finish", cursor: null, kept: passKept };
}

/**
 * What the Workspace held when its deletion began (KOBE-796, §5.14, Q7), taken by the freeze
 * check before any row goes, so the tombstone can carry totals of rows that are gone by then:
 * counts per area, bytes in storage, spend and tokens by month, first and last activity.
 */
export const snapshotSchema = z.object({
  takenAt: isoTime,
  counts: z.object({
    members: count,
    threads: count,
    projects: count,
    files: count,
    agents: count,
    skills: count,
    schedules: count,
    connectors: count,
  }),
  bytes: count,
  spendByMonth: z
    .array(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        // A spend correction can make a month negative (review g167 L3): keep it as it is.
        costUsd: z.number(),
        tokens: count,
      }),
    )
    .max(1200),
  firstActivityAt: isoTime.nullable(),
  lastActivityAt: isoTime.nullable(),
});
export type DeletionSnapshot = z.infer<typeof snapshotSchema>;

/**
 * The site-level settlement's own record (KOBE-796, §5.10): its phase and what it settled. Site
 * memory proposals still open are withdrawn (decided ones kept), pending Registry submissions
 * withdrawn, open break-glass grants revoked, SSO access mappings deleted, session pointers cleared.
 */
export const settlementSchema = z.object({
  phase: z.enum(["proposals", "submissions", "access", "done"]),
  proposalsWithdrawn: count,
  proposalsKept: count,
  submissionsWithdrawn: count,
  grantsRevoked: count,
  /** Open grants no site admin could revoke (the only one is the subject): they lapse in 24 h. */
  grantsLeftToLapse: count.default(0),
  mappingsDeleted: count,
  pointersCleared: count,
});
export type SettlementProgress = z.infer<typeof settlementSchema>;

export function initialSettlement(): SettlementProgress {
  return {
    phase: "proposals",
    proposalsWithdrawn: 0,
    proposalsKept: 0,
    submissionsWithdrawn: 0,
    grantsRevoked: 0,
    grantsLeftToLapse: 0,
    mappingsDeleted: 0,
    pointersCleared: 0,
  };
}

/**
 * Counts of a step's record the verification cleared to run the step again (review g167 L1), so
 * the tombstone still totals what the first run did.
 */
export const carriedSchema = z.object({
  objectsDeleted: count,
  proposalsWithdrawn: count,
  submissionsWithdrawn: count,
  grantsRevoked: count,
  mappingsDeleted: count,
  pointersCleared: count,
});
export type CarriedCounts = z.infer<typeof carriedSchema>;

export function noCarried(): CarriedCounts {
  return {
    objectsDeleted: 0,
    proposalsWithdrawn: 0,
    submissionsWithdrawn: 0,
    grantsRevoked: 0,
    mappingsDeleted: 0,
    pointersCleared: 0,
  };
}

/** The last failed nothing-left check (KOBE-796, §5.11) and how many in a row failed. */
export const verificationSchema = z.object({
  failed: z.string().max(128),
  attempts: count,
  at: isoTime,
});

const progressSchema = z.object({
  unit: z.string().min(1).max(128),
  /** Rows deleted per step (counts only). */
  rows: z.record(z.string(), z.number().int().nonnegative()),
  failures: z.number().int().nonnegative(),
  nextAttemptAt: z.iso.datetime({ offset: true }).nullable(),
  lastError: z
    .object({
      step: z.string(),
      code: z.string().nullable(),
      message: z.string(),
      at: z.iso.datetime({ offset: true }),
    })
    .nullable(),
  halted: z.enum(["legal_hold", "failed"]).nullable(),
  haltedAt: z.iso.datetime({ offset: true }).nullable(),
  /** A later step this build does not run yet (DW-7..9): the job waits there. */
  waiting: z.string().nullable(),
  /** Since when every attempt found its rows held by other transactions (database clock). */
  busySince: z.iso.datetime({ offset: true }).nullable().default(null),
  /** The Kubernetes step (DW-8); null before it ran, or when the Workspace had no namespace. */
  kubernetes: kubernetesProgressSchema.nullable().default(null).catch(null),
  /** The object storage step's cursor and counts (KOBE-794); null before it starts. */
  // An unreadable value restarts the object step only (idempotent), never the whole progress.
  objects: objectsSchema.nullable().default(null).catch(null),
  /** KOBE-796: taken by the freeze check; kept through restarts (it never changes after). */
  snapshot: snapshotSchema.nullable().default(null).catch(null),
  /** KOBE-796: the site-level settlement step; null before it starts. */
  settlement: settlementSchema.nullable().default(null).catch(null),
  /** KOBE-796: the last failed verification; null while none failed. */
  verification: verificationSchema.nullable().default(null).catch(null),
  /** KOBE-796 (review g167 L1): counts of records a rewind cleared. */
  carried: carriedSchema.default(noCarried).catch(noCarried),
  /**
   * KOBE-796 (review g167 L3): a stored snapshot could not be read (so `snapshot` is null); kept
   * once set, logged by the verification and shown in the tombstone summary.
   */
  snapshotUnreadable: z.boolean().default(false),
});
export type DeletionProgress = z.infer<typeof progressSchema>;

export function initialProgress(): DeletionProgress {
  return {
    unit: "freeze",
    rows: {},
    failures: 0,
    nextAttemptAt: null,
    lastError: null,
    halted: null,
    haltedAt: null,
    waiting: null,
    busySince: null,
    kubernetes: null,
    objects: null,
    snapshot: null,
    settlement: null,
    verification: null,
    carried: noCarried(),
    snapshotUnreadable: false,
  };
}

/** What the column holds, or the start (a missing or unreadable value: every step is idempotent). */
export function parseProgress(raw: unknown): DeletionProgress {
  const parsed = progressSchema.safeParse(raw);
  if (!parsed.success) return initialProgress();
  // A snapshot that was written but no longer parses is flagged, never silently dropped (L3).
  const stored = (raw as { snapshot?: unknown }).snapshot;
  const lost = stored !== undefined && stored !== null && parsed.data.snapshot === null;
  return lost ? { ...parsed.data, snapshotUnreadable: true } : parsed.data;
}

/** 1 min, doubling, at most 1 h (§5.16). */
export function backoffMs(failures: number): number {
  return Math.min(60 * MINUTE, MINUTE * 2 ** Math.max(0, failures - 1));
}

export interface ErrorSummary {
  readonly code: string | null;
  readonly message: string;
}

/** A step's own refusal (its text is ours, no content). */
export class StepError extends Error {
  override name = "StepError";
}

const MESSAGE_MAX = 300;

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

/** The first of `pick` along the cause chain (at most 5 deep). */
function alongCauses<T>(err: unknown, pick: (e: object) => T | undefined): T | undefined {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 5; depth += 1) {
    const found = pick(e);
    if (found !== undefined) return found;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Why an unexpected error happened, from fixed fields only (KOBE-1107): its class, its kind
 * (`timeout`, `network`, `kubernetes`, `database`), a system error code such as `ECONNREFUSED`
 * and an HTTP status (Kubernetes, object storage). Never its message, which can name internal
 * hosts, addresses, buckets or row content.
 */
function unexpectedDetail(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const name = SAFE_NAME.test(err.name) ? err.name : "Error";
  const parts: string[] = [];
  const kind = errorClassOf(err);
  if (kind !== "other") parts.push(kind);
  const code = alongCauses(err, (e) => {
    const c = (e as { code?: unknown }).code;
    return typeof c === "string" && SAFE_CODE.test(c) ? c : undefined;
  });
  if (code !== undefined) parts.push(code);
  const status = alongCauses(err, (e) => {
    const s =
      e instanceof KubeApiError
        ? e.status
        : (e as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode;
    return typeof s === "number" && Number.isInteger(s) && s >= 100 && s <= 599 ? s : undefined;
  });
  if (status !== undefined) parts.push(`HTTP ${status}`);
  return parts.length > 0 ? `${name}: ${parts.join(", ")}` : name;
}

/**
 * The error as the progress keeps it: the Postgres SQLSTATE and message (never its detail, which
 * can quote row values, nor Drizzle's wrapper, which quotes the query's parameters), our own
 * step errors' text, and for anything else only fixed fields ({@link unexpectedDetail}).
 */
export function errorSummary(err: unknown): ErrorSummary {
  for (let e: unknown = err, depth = 0; e && depth < 5; depth += 1) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, message: String(message ?? "").slice(0, MESSAGE_MAX) };
    }
    e = (e as { cause?: unknown }).cause;
  }
  if (err instanceof StepError) return { code: null, message: err.message.slice(0, MESSAGE_MAX) };
  return { code: null, message: `unexpected error (${unexpectedDetail(err)})` };
}

/**
 * `now` is the job's clock (the backoff is compared with it); `haltedAt` is the database's, since
 * the guard stamps the confirmation that ends a halt with the database's `now()`.
 */
export function afterFailure(
  p: DeletionProgress,
  err: ErrorSummary,
  step: string,
  now: Date,
  haltedAt: Date = now,
): DeletionProgress {
  const failures = p.failures + 1;
  const halt = failures >= MAX_FAILURES;
  return {
    ...p,
    failures,
    lastError: { step, code: err.code, message: err.message, at: now.toISOString() },
    nextAttemptAt: halt ? null : new Date(now.getTime() + backoffMs(failures)).toISOString(),
    halted: halt ? "failed" : p.halted,
    haltedAt: halt ? haltedAt.toISOString() : p.haltedAt,
  };
}

export function afterSuccess(p: DeletionProgress): DeletionProgress {
  return { ...p, failures: 0, nextAttemptAt: null, lastError: null, busySince: null };
}

/**
 * A batch found its rows held (lock timeout, deadlock, locked threads): the first time starts the
 * clock; past {@link BUSY_LIMIT_MS} it counts as a failure toward the halt and the clock restarts;
 * otherwise nothing changes (`undefined`), and the failure count is never reset by it.
 */
export function afterBusy(
  p: DeletionProgress,
  step: string,
  now: Date,
  dbNow: Date,
): DeletionProgress | undefined {
  if (!p.busySince) return { ...p, busySince: dbNow.toISOString() };
  if (dbNow.getTime() - Date.parse(p.busySince) < BUSY_LIMIT_MS) return undefined;
  const message = "rows stayed held by other transactions for more than an hour";
  return {
    ...afterFailure(p, { code: null, message }, step, now, dbNow),
    busySince: dbNow.toISOString(),
  };
}

/**
 * The stored unit is not in this build's plan (a table renamed or removed by an upgrade while the
 * Workspace was in deletion, review M1): start over at the freeze check (every batch is
 * idempotent), recorded as a failure so it is visible and counts toward the halt.
 */
export function restartUnknownUnit(p: DeletionProgress, now: Date, dbNow: Date): DeletionProgress {
  const message = "the deletion plan changed since this step was recorded; starting over";
  return { ...afterFailure(p, { code: null, message }, "plan", now, dbNow), unit: "freeze" };
}

/** `at`: the database's time (see {@link afterFailure}). */
export function halt(p: DeletionProgress, reason: Halt, at: Date): DeletionProgress {
  return { ...p, halted: reason, haltedAt: at.toISOString(), nextAttemptAt: null };
}

export function resumed(p: DeletionProgress): DeletionProgress {
  return { ...p, halted: null, haltedAt: null, failures: 0, nextAttemptAt: null, lastError: null };
}

export interface HaltContext {
  /** `teams.deletion_confirmed_at`: the renewed confirmation (§5.6). */
  readonly confirmedAt: Date | null;
  /** A requested or active legal hold covers the Workspace (`workspace_hold_blocks`). */
  readonly held: boolean;
}

/**
 * `run`, `wait` (backoff), `halted`, or `resume`: a halted deletion goes on only after a person
 * the approval rule allows confirmed it again after the halt and, for a hold, once no hold covers
 * the Workspace (the guard refuses that confirmation under a hold anyway).
 */
export function readiness(
  p: DeletionProgress,
  now: Date,
  ctx: HaltContext,
): "run" | "wait" | "halted" | "resume" {
  if (p.halted) {
    const haltedAt = p.haltedAt ? Date.parse(p.haltedAt) : 0;
    const confirmed = ctx.confirmedAt !== null && ctx.confirmedAt.getTime() > haltedAt;
    if (!confirmed) return "halted";
    return p.halted === "legal_hold" && ctx.held ? "halted" : "resume";
  }
  if (p.nextAttemptAt && Date.parse(p.nextAttemptAt) > now.getTime()) return "wait";
  return "run";
}

/** The audit log's step name (`[a-z][a-z0-9_]*`). */
export const auditStep = (step: string): string => step.replace(/-/g, "_");

/**
 * The progress as Site admins see it (`GET …/deletion`): the step, counts, halts and the last
 * error's message; never row content.
 */
export function progressView(raw: unknown, startedAt: Date | null) {
  const p = parseProgress(raw);
  const unit = deletionUnits()[unitIndex(p.unit)];
  return {
    startedAt: startedAt?.toISOString() ?? null,
    step: unit?.step ?? "freeze",
    waiting: p.waiting,
    halted: p.halted,
    haltedAt: p.haltedAt,
    failures: p.failures,
    nextAttemptAt: p.nextAttemptAt,
    lastError: p.lastError
      ? { step: p.lastError.step, message: p.lastError.message, at: p.lastError.at }
      : null,
    rows: p.rows,
    /** KOBE-795: the namespace, and what keeps it Terminating once it stayed past 30 minutes. */
    kubernetes: p.kubernetes
      ? {
          namespace: p.kubernetes.namespace,
          stuckSince: p.kubernetes.stuckAt,
          remaining: p.kubernetes.remaining,
          finalizers: p.kubernetes.finalizers,
        }
      : null,
    objects: p.objects
      ? {
          deleted: p.objects.drained + p.objects.deleted,
          kept: p.objects.kept,
          keptKeys: p.objects.keptKeys,
        }
      : null,
    /** KOBE-796: what the site-level settlement withdrew, revoked and cleared. */
    settlement: p.settlement
      ? {
          proposalsWithdrawn: p.settlement.proposalsWithdrawn,
          proposalsKept: p.settlement.proposalsKept,
          submissionsWithdrawn: p.settlement.submissionsWithdrawn,
          grantsRevoked: p.settlement.grantsRevoked,
          grantsLeftToLapse: p.settlement.grantsLeftToLapse,
          mappingsDeleted: p.settlement.mappingsDeleted,
          pointersCleared: p.settlement.pointersCleared,
        }
      : null,
    /** KOBE-796: the nothing-left check that failed last (`table:<name>`, `objects`, ...). */
    verification: p.verification
      ? {
          failedCheck: p.verification.failed,
          attempts: p.verification.attempts,
          at: p.verification.at,
        }
      : null,
  };
}
