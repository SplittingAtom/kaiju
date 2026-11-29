import { z } from "zod";
import type { SiteApi } from "./site-api.js";

/**
 * `kaiju workspace deletion-status [<slug>]` and `kaiju workspace deletion-resume <slug>`
 * (KOBE-797, spec delete-workspace §5.15, Q10). Both go through the site's API as the signed-in
 * Site admin (the Site owner under the owner-only rule): status reads `GET
 * /v1/site/teams/{id}/deletion`, resume sends the same `POST …/confirm` as the Site console's
 * button, so `site.teams.delete`, the approval rule in the `teams` guard, legal holds and the audit
 * event (`governance.workspace_deletion.resumed`) all apply. Nothing here can request, approve,
 * deny, withdraw or cancel a deletion, or deactivate anyone: those stay in the Site console.
 */

const iso = z.string().nullable().catch(null);
const count = z.number().int().nonnegative();

const TeamList = z.object({
  teams: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      name: z.string(),
      state: z.string(),
      /** An active Workspace with a request waiting for approval (the list has it since DW-4). */
      deletionRequested: z.boolean().optional(),
    }),
  ),
});

/** What the status needs from the API's deletion view; everything else is ignored. */
const Deletion = z.object({
  teamId: z.string(),
  slug: z.string(),
  name: z.string(),
  state: z.string(),
  approval: z
    .object({
      deleteAfter: iso,
      confirmationNeeded: z.boolean().optional(),
    })
    .nullable()
    .catch(null),
  progress: z
    .object({
      startedAt: iso,
      step: z.string(),
      waiting: z.string().nullable().catch(null),
      halted: z.string().nullable(),
      haltedAt: iso,
      failures: count.catch(0),
      nextAttemptAt: iso,
      lastError: z
        .object({ step: z.string(), message: z.string(), at: z.string() })
        .nullable()
        .catch(null),
      rows: z.record(z.string(), count).catch({}),
      objects: z.object({ deleted: count, kept: count }).nullable().catch(null),
      kubernetes: z
        .object({
          namespace: z.string(),
          stuckSince: iso,
          remaining: z.array(z.string()).catch([]),
          finalizers: z.array(z.string()).catch([]),
        })
        .nullable()
        .catch(null),
      verification: z
        .object({ failedCheck: z.string(), attempts: count, at: z.string() })
        .nullable()
        .catch(null),
    })
    .nullable()
    .catch(null),
  tombstone: z.object({ deletedAt: iso }).nullable().catch(null),
});
type Deletion = z.infer<typeof Deletion>;

const DeletionAnswer = z.object({ deletion: Deletion });

type Progress = NonNullable<Deletion["progress"]>;

/**
 * One Workspace's deletion as the CLI shows it: state, step, counts, a halt and the last error.
 * No people, no reason, no file keys (the Site console has those).
 */
export interface DeletionStatus {
  readonly teamId: string;
  readonly slug: string;
  readonly name: string;
  readonly state: string;
  readonly deleteAfter: string | null;
  readonly deletedAt: string | null;
  /** A legal hold was released during the grace period: someone must confirm again. */
  readonly confirmationNeeded: boolean;
  readonly step: string | null;
  readonly startedAt: string | null;
  readonly waiting: string | null;
  readonly halted: string | null;
  readonly haltedAt: string | null;
  readonly failures: number;
  readonly nextAttemptAt: string | null;
  readonly lastError: Progress["lastError"];
  readonly rows: Readonly<Record<string, number>>;
  readonly objects: Progress["objects"];
  readonly kubernetes: Progress["kubernetes"];
  readonly verification: Progress["verification"];
}

function statusOf(d: Deletion): DeletionStatus {
  const p = d.progress;
  return {
    teamId: d.teamId,
    slug: d.slug,
    name: d.name,
    state: d.state,
    deleteAfter: d.approval?.deleteAfter ?? null,
    deletedAt: d.tombstone?.deletedAt ?? null,
    confirmationNeeded: d.approval?.confirmationNeeded === true,
    step: p?.step ?? null,
    startedAt: p?.startedAt ?? null,
    waiting: p?.waiting ?? null,
    halted: p?.halted ?? null,
    haltedAt: p?.haltedAt ?? null,
    failures: p?.failures ?? 0,
    nextAttemptAt: p?.nextAttemptAt ?? null,
    lastError: p?.lastError ?? null,
    rows: p?.rows ?? {},
    objects: p?.objects ?? null,
    kubernetes: p?.kubernetes ?? null,
    verification: p?.verification ?? null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function teams(api: SiteApi) {
  return TeamList.parse(await api.get("/v1/site/teams")).teams;
}

/** The Workspace named by `target`: its slug, or its id (a deleted Workspace's slug is released). */
async function resolve(api: SiteApi, target: string) {
  const wanted = target.toLowerCase();
  const team = (await teams(api)).find((t) =>
    UUID.test(wanted) ? t.id.toLowerCase() === wanted : t.slug === target,
  );
  if (!team) {
    throw new Error(
      `No workspace "${target}". A deleted workspace's slug is released: give its id (the Site console's Deleted filter lists it).`,
    );
  }
  return team;
}

const deletionPath = (teamId: string) => `/v1/site/teams/${encodeURIComponent(teamId)}/deletion`;

async function readDeletion(api: SiteApi, teamId: string): Promise<Deletion> {
  return DeletionAnswer.parse(await api.get(deletionPath(teamId))).deletion;
}

/**
 * The deletion of one Workspace, or of every Workspace whose deletion is pending or running
 * (with `all`, the deleted ones too: one request each, so not by default).
 */
export async function deletionStatus(
  api: SiteApi,
  target?: string,
  options: { readonly all?: boolean } = {},
): Promise<DeletionStatus[]> {
  const chosen = target
    ? [await resolve(api, target)]
    : (await teams(api)).filter(
        (t) =>
          (t.state !== "active" || t.deletionRequested === true) &&
          (options.all === true || t.state !== "deleted"),
      );
  const out: DeletionStatus[] = [];
  for (const team of chosen) out.push(statusOf(await readDeletion(api, team.id)));
  return out;
}

/** A halted deletion, or a pending one whose released hold waits for a new confirmation. */
function resumable(s: DeletionStatus): boolean {
  return (
    (s.state === "deleting" && s.halted !== null) ||
    (s.state === "pending_deletion" && s.confirmationNeeded)
  );
}

/**
 * Resumes a halted deletion: the API's `/confirm`, as the signed-in person. The server checks the
 * permission, the approval rule (the guard) and legal holds, and records the audit event; its
 * refusal comes back as the error. Sends nothing when there is nothing to resume.
 */
export async function resumeDeletion(api: SiteApi, target: string): Promise<DeletionStatus> {
  const team = await resolve(api, target);
  const current = statusOf(await readDeletion(api, team.id));
  if (!resumable(current)) {
    const why =
      current.state === "deleting"
        ? "it is running (not halted)"
        : current.state === "pending_deletion"
          ? "it is in its grace period and no released legal hold waits for a confirmation"
          : `its state is ${current.state}`;
    throw new Error(`Nothing to resume for "${team.slug}": ${why}.`);
  }
  const answer = DeletionAnswer.parse(await api.post(`${deletionPath(team.id)}/confirm`));
  return statusOf(answer.deletion);
}

/** C0 and C1 control characters (escape sequences included) never reach the terminal (review I2). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const clean = (text: string) => text.replace(CONTROL, "");

const line = (label: string, value: string) => `  ${`${label}:`.padEnd(13)}${value}`;

function progressLines(s: DeletionStatus): string[] {
  const out: string[] = [];
  if (s.step) out.push(line("step", `${s.step}${s.waiting ? ` (waiting: ${s.waiting})` : ""}`));
  if (s.startedAt) out.push(line("started", s.startedAt));
  if (s.halted) {
    const failures = s.halted === "failed" ? `, after ${s.failures} failures in a row` : "";
    out.push(line("halted", `${s.halted} since ${s.haltedAt ?? "?"}${failures}`));
  } else if (s.failures > 0) {
    out.push(
      line("retrying", `${s.failures} failures in a row, next ${s.nextAttemptAt ?? "soon"}`),
    );
  }
  if (s.lastError) {
    out.push(line("last error", `${s.lastError.step}: ${s.lastError.message} (${s.lastError.at})`));
  }
  const rows = Object.entries(s.rows);
  if (rows.length > 0) out.push(line("rows", rows.map(([step, n]) => `${step} ${n}`).join(", ")));
  if (s.objects) out.push(line("objects", `${s.objects.deleted} deleted, ${s.objects.kept} left`));
  if (s.kubernetes) {
    const k = s.kubernetes;
    out.push(
      line(
        "namespace",
        k.stuckSince ? `${k.namespace} Terminating since ${k.stuckSince}` : k.namespace,
      ),
    );
    for (const r of k.remaining) out.push(`               ${r}`);
    if (k.finalizers.length > 0) out.push(`               finalizers: ${k.finalizers.join(", ")}`);
  }
  if (s.verification) {
    const v = s.verification;
    out.push(line("check", `${v.failedCheck} failed (${v.attempts} attempts)`));
  }
  return out;
}

function formatOne(s: DeletionStatus): string {
  const out = [`${s.slug} (${s.name}, ${s.teamId})`, line("state", s.state)];
  if (s.deleteAfter && s.state !== "deleted") out.push(line("grace ends", s.deleteAfter));
  if (s.deletedAt) out.push(line("deleted", s.deletedAt));
  out.push(...progressLines(s));
  if (resumable(s)) {
    out.push(
      s.state === "pending_deletion"
        ? "  A released legal hold waits for a new confirmation:"
        : "  Fix the cause, then resume:",
      `    kaiju workspace deletion-resume ${s.slug}`,
    );
  }
  return out.join("\n");
}

/** The status as plain text, one block per Workspace. */
export function formatDeletionStatus(list: readonly DeletionStatus[]): string {
  if (list.length === 0) return "No workspace deletion is requested, pending or running.";
  return clean(list.map(formatOne).join("\n\n"));
}
