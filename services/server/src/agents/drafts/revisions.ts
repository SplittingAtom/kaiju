import { createHash } from "node:crypto";
import {
  AGENT_DRAFT_REVISION_SUMMARY_MAX,
  AGENT_DRAFT_REVISIONS_KEPT,
  sql,
  type AgentVersionMemorySetting,
  type KaijuTx,
} from "@kaiju/db";
import {
  draftFieldLabel,
  type AgentDraftField,
  type AgentDraftState,
  type AgentFrontmatter,
} from "@kaiju/agent-file";
import { RUN_EVENTS_CHANNEL, encodeAgentDraftHint } from "../../event-stream/notify.js";
import type { AgentRecord } from "../store.js";
import { keyColumns, keyValues, ofDraft, sameDraft, tablesOf, type DraftKey } from "./keys.js";

/**
 * Agent draft revisions (KOBE-1030, Agent builder 5.2, choice 2). Every change of a draft records
 * the agent-level state after it (frontmatter, draft memory, the prompt by hash, and the scenario set
 * by id → content hash, KOBE-1032) with who made it (a member, or a member's agent in a run), the fields it changed and a
 * one-line summary. One agent turn is one revision; a member's saves within 60 s of their first
 * one coalesce into one. The last {@link AGENT_DRAFT_REVISIONS_KEPT} are kept; older ones are
 * squashed into the oldest kept one, and prompt texts nothing names any more go with them. Every
 * function runs inside the caller's transaction holding the agent's row lock (`withTeam` for team
 * agents) and names the team for team rows.
 */

/** A member's saves within this long of their first one are one revision. */
export const MEMBER_COALESCE_MS = 60_000;

export interface RevisionAuthor {
  readonly kind: "member" | "agent";
  /** The member, or the member whose agent it was. */
  readonly userId: string;
  /** The agent's run (agent only). */
  readonly runId?: string;
}

export interface RevisionRow {
  readonly rev: number;
  readonly authorKind: "member" | "agent";
  readonly authorUserId: string;
  readonly runId: string | null;
  readonly summary: string;
  readonly fields: readonly AgentDraftField[];
  readonly frontmatter: AgentFrontmatter;
  readonly memory: AgentVersionMemorySetting | null;
  readonly promptSha256: string;
  /** The agent's scenarios after it (KOBE-1032): id → the content's hash in the draft blobs. */
  readonly scenarios: Readonly<Record<string, string>>;
  readonly restoredFrom: number | null;
  readonly squashed: number;
  readonly createdAt: Date;
}

type RawRevision = {
  rev: number;
  author_kind: "member" | "agent";
  author_user_id: string;
  run_id: string | null;
  summary: string;
  fields: string[];
  frontmatter: Record<string, unknown>;
  memory: AgentVersionMemorySetting | null;
  prompt_sha256: string;
  scenarios: Record<string, string> | null;
  restored_from: number | null;
  squashed: number;
  created_at: Date | string;
};

const toRow = (r: RawRevision): RevisionRow => ({
  rev: r.rev,
  authorKind: r.author_kind,
  authorUserId: r.author_user_id,
  runId: r.run_id,
  summary: r.summary,
  fields: r.fields as AgentDraftField[],
  frontmatter: r.frontmatter as AgentFrontmatter,
  memory: r.memory,
  promptSha256: r.prompt_sha256,
  scenarios: r.scenarios ?? {},
  restoredFrom: r.restored_from,
  squashed: r.squashed,
  createdAt: new Date(r.created_at),
});

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** A summary the column takes: one line, at most 200 characters. */
export function summaryOf(text: string): string {
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim() || "Changed the draft";
  return line.length <= AGENT_DRAFT_REVISION_SUMMARY_MAX
    ? line
    : `${line.slice(0, AGENT_DRAFT_REVISION_SUMMARY_MAX - 1)}…`;
}

/** "Changed Instructions, Starters" (the builder's names). */
export const changedSummary = (fields: readonly AgentDraftField[]): string =>
  fields.length === 0 ? "Saved the draft" : `Changed ${fields.map(draftFieldLabel).join(", ")}`;

/** The draft's state as the agent row holds it. */
export const stateOf = (agent: AgentRecord): AgentDraftState => ({
  frontmatter: agent.frontmatter,
  prompt: agent.prompt,
  memory: agent.draftMemory,
});

/** The kept revisions, newest first. */
export async function listRevisions(tx: KaijuTx, key: DraftKey): Promise<RevisionRow[]> {
  const { revisions } = tablesOf(key);
  const res = await tx.execute<RawRevision>(
    sql`SELECT * FROM ${revisions} WHERE ${ofDraft(key)} ORDER BY rev DESC`,
  );
  return res.rows.map(toRow);
}

/** The newest revision, or null for a draft that has none yet. */
export async function headRevision(tx: KaijuTx, key: DraftKey): Promise<RevisionRow | null> {
  const { revisions } = tablesOf(key);
  const res = await tx.execute<RawRevision>(
    sql`SELECT * FROM ${revisions} WHERE ${ofDraft(key)} ORDER BY rev DESC LIMIT 1`,
  );
  return res.rows[0] ? toRow(res.rows[0]) : null;
}

/** Stores a prompt text once per draft; its hash. */
export async function putBlob(tx: KaijuTx, key: DraftKey, text: string): Promise<string> {
  const { blobs } = tablesOf(key);
  const sha256 = sha256Hex(text);
  await tx.execute(sql`
    INSERT INTO ${blobs} (${keyColumns(key)}, sha256, text_content, size)
    VALUES (${keyValues(key)}, ${sha256}, ${text}, ${Buffer.byteLength(text, "utf8")})
    ON CONFLICT DO NOTHING`);
  return sha256;
}

/** One stored prompt text, or null. */
export async function readBlob(tx: KaijuTx, key: DraftKey, sha256: string): Promise<string | null> {
  const { blobs } = tablesOf(key);
  const res = await tx.execute<{ text_content: string }>(
    sql`SELECT text_content FROM ${blobs} WHERE ${ofDraft(key)} AND sha256 = ${sha256}`,
  );
  return res.rows[0]?.text_content ?? null;
}

/** The state a revision holds (its prompt read back). */
export async function revisionState(
  tx: KaijuTx,
  key: DraftKey,
  row: RevisionRow,
): Promise<AgentDraftState> {
  const prompt = await readBlob(tx, key, row.promptSha256);
  if (prompt === null)
    throw new Error(`agent ${key.agentId}: revision ${row.rev} prompt is missing`);
  return { frontmatter: row.frontmatter, prompt, memory: row.memory };
}

/** One scenario as a revision keeps it (its blob holds this object as canonical JSON). */
interface ScenarioContent {
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
  readonly position: number;
}

const scenarioTable = (key: DraftKey) =>
  key.scope === "team" ? sql.raw(`"team_agent_scenarios"`) : sql.raw(`"site_agent_scenarios"`);

/**
 * The agent's scenario set now (KOBE-1032, spec 11 choice 2), each scenario's content stored once
 * in the draft blobs: id → its hash. A revision keeps it, so Undo and restore put scenarios back.
 */
export async function scenarioSnapshot(
  tx: KaijuTx,
  key: DraftKey,
): Promise<Record<string, string>> {
  const res = await tx.execute<{
    id: string;
    title: string;
    prompt: string;
    expected: string | null;
    position: number;
  }>(sql`
    SELECT id, title, prompt, expected, position FROM ${scenarioTable(key)}
     WHERE ${ofDraft(key)} ORDER BY position, created_at, id`);
  const out: Record<string, string> = {};
  for (const r of res.rows) {
    const content: ScenarioContent = {
      title: r.title,
      prompt: r.prompt,
      expected: r.expected,
      position: r.position,
    };
    out[r.id] = await putBlob(tx, key, JSON.stringify(content));
  }
  return out;
}

/**
 * Puts back the scenario set a revision kept (KOBE-1032): scenarios it does not name are removed,
 * the ones it names get their content back under their own ids (a removed one comes back). `by`
 * is who restores. Inside the caller's draft transaction.
 */
export async function restoreScenarios(
  tx: KaijuTx,
  key: DraftKey,
  row: RevisionRow,
  by: string,
): Promise<void> {
  const table = scenarioTable(key);
  const kept: { id: string; content: ScenarioContent }[] = [];
  for (const [id, sha] of Object.entries(row.scenarios)) {
    const text = await readBlob(tx, key, sha);
    if (text === null)
      throw new Error(`agent ${key.agentId}: revision ${row.rev} scenario ${id} is missing`);
    kept.push({ id, content: JSON.parse(text) as ScenarioContent });
  }
  await tx.execute(sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.agent-scenarios:${key.agentId}`}, 0))`);
  await tx.execute(sql`DELETE FROM ${table} WHERE ${ofDraft(key)}`);
  for (const { id, content } of kept) {
    await tx.execute(sql`
      INSERT INTO ${table} (${keyColumns(key)}, id, title, prompt, expected, position,
                            created_by, updated_by)
      VALUES (${keyValues(key)}, ${id}, ${content.title}, ${content.prompt}, ${content.expected},
              ${content.position}, ${by}, ${by})`);
  }
}

/** Whether two scenario sets differ. */
export const scenariosDiffer = (
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean =>
  Object.keys(a).length !== Object.keys(b).length ||
  Object.entries(a).some(([id, sha]) => b[id] !== sha);

interface NewRevision {
  readonly rev: number;
  readonly author: RevisionAuthor;
  readonly summary: string;
  readonly fields: readonly AgentDraftField[];
  readonly state: AgentDraftState;
  readonly restoredFrom?: number | null;
  readonly squashed?: number;
  /** Keeps the replaced revision's time (a coalesced member revision). */
  readonly createdAt?: Date;
}

async function insertRevision(tx: KaijuTx, key: DraftKey, r: NewRevision): Promise<void> {
  const { revisions } = tablesOf(key);
  const prompt = await putBlob(tx, key, r.state.prompt);
  // Every revision keeps the scenario set as it is when it is written (KOBE-1032).
  const scenarios = await scenarioSnapshot(tx, key);
  const runId = r.author.kind === "agent" ? (r.author.runId ?? null) : null;
  const fields = `{${r.fields.map((f) => `"${f}"`).join(",")}}`;
  await tx.execute(sql`
    INSERT INTO ${revisions} (${keyColumns(key)}, rev, author_kind, author_user_id, run_id,
                              summary, fields, frontmatter, memory, prompt_sha256, scenarios,
                              restored_from, squashed, created_at)
    VALUES (${keyValues(key)}, ${r.rev}, ${r.author.kind}, ${r.author.userId}, ${runId},
            ${summaryOf(r.summary)}, ${fields}::text[], ${JSON.stringify(r.state.frontmatter)}::jsonb,
            ${r.state.memory}, ${prompt}, ${JSON.stringify(scenarios)}::jsonb,
            ${r.restoredFrom ?? null}, ${r.squashed ?? 0},
            ${(r.createdAt ?? new Date()).toISOString()})`);
}

/**
 * A draft whose history has not begun (created before revisions existed, or never changed since
 * its creation) gets its current state as a first revision before its next change, so that change
 * can be undone too.
 */
export async function ensureBaseline(
  tx: KaijuTx,
  key: DraftKey,
  agent: AgentRecord,
  actorUserId: string,
): Promise<void> {
  if (await headRevision(tx, key)) return;
  await insertRevision(tx, key, {
    rev: agent.revision,
    author: { kind: "member", userId: agent.ownerUserId ?? actorUserId },
    summary: agent.revision === 1 ? "Created" : "The draft before its revision history began",
    fields: [],
    state: stateOf(agent),
  });
}

const union = (a: readonly AgentDraftField[], b: readonly AgentDraftField[]) => [
  ...a,
  ...b.filter((f) => !a.includes(f)),
];

/** Whether `head` may absorb a new revision by `author` (one turn; a member's quick saves). */
async function coalescesInto(
  tx: KaijuTx,
  key: DraftKey,
  head: RevisionRow,
  author: RevisionAuthor,
): Promise<boolean> {
  if (head.restoredFrom !== null || head.authorKind !== author.kind) return false;
  if (head.authorUserId !== author.userId) return false;
  if (author.kind === "agent") return head.runId === (author.runId ?? null);
  if (Date.now() - head.createdAt.getTime() > MEMBER_COALESCE_MS) return false;
  // Never the oldest kept revision: Undo must still reach the state before the member's saves.
  const { revisions } = tablesOf(key);
  const res = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM ${revisions} WHERE ${ofDraft(key)} AND rev < ${head.rev}`,
  );
  return (res.rows[0]?.n ?? 0) > 0;
}

/**
 * Records revision `rev` (the draft's revision after the change) holding `state`. An agent's
 * change in the same run as the newest revision, or a member's save within 60 s of their newest
 * revision, replaces that revision (one diff and one Undo for the turn or the burst of saves).
 * Then squashes beyond the kept number and tells open editors (`agent_draft.changed`, on commit).
 */
export async function recordRevision(
  tx: KaijuTx,
  key: DraftKey,
  r: Omit<NewRevision, "squashed" | "createdAt">,
): Promise<void> {
  const head = await headRevision(tx, key);
  if (
    head &&
    head.rev < r.rev &&
    (r.restoredFrom ?? null) === null &&
    (await coalescesInto(tx, key, head, r.author))
  ) {
    const { revisions } = tablesOf(key);
    await tx.execute(sql`DELETE FROM ${revisions} WHERE ${ofDraft(key)} AND rev = ${head.rev}`);
    const fields = union(head.fields, r.fields);
    await insertRevision(tx, key, {
      ...r,
      fields,
      // A member's quick saves name the fields they changed; scenario changes (no field,
      // KOBE-1032) keep their own summaries.
      summary:
        r.author.kind === "agent" || fields.length === 0
          ? turnSummary(head.summary, r.summary)
          : changedSummary(fields),
      squashed: head.squashed,
      createdAt: head.createdAt,
    });
  } else {
    await insertRevision(tx, key, r);
  }
  await squashOld(tx, key);
  await sweepBlobs(tx, key);
  await notifyAgentDraftChanged(tx, key.agentId);
}

/** Two summaries of one agent turn as one line (cut to the column's length). */
export const turnSummary = (before: string, now: string): string =>
  before === now ? now : summaryOf(`${before}; ${now}`);

/**
 * Keeps the newest {@link AGENT_DRAFT_REVISIONS_KEPT} revisions: older ones are deleted and
 * counted into the oldest kept one.
 */
export async function squashOld(tx: KaijuTx, key: DraftKey): Promise<void> {
  const { revisions } = tablesOf(key);
  const res = await tx.execute<{ gone: number }>(sql`
    WITH ranked AS (
      SELECT rev, squashed, row_number() OVER (ORDER BY rev DESC) AS n
        FROM ${revisions} WHERE ${ofDraft(key)}),
    old AS (
      DELETE FROM ${revisions} r USING ranked k
       WHERE ${ofDraft(key, "r")} AND r.rev = k.rev AND k.n > ${AGENT_DRAFT_REVISIONS_KEPT}
      RETURNING k.squashed)
    SELECT coalesce(sum(1 + squashed), 0)::int AS gone FROM old`);
  const gone = res.rows[0]?.gone ?? 0;
  if (gone === 0) return;
  await tx.execute(sql`
    UPDATE ${revisions} SET squashed = squashed + ${gone}
     WHERE ${ofDraft(key)}
       AND rev = (SELECT min(rev) FROM ${revisions} WHERE ${ofDraft(key)})`);
}

/** Removes texts (prompts, scenarios) no kept revision and no held change of the draft names. */
export async function sweepBlobs(tx: KaijuTx, key: DraftKey): Promise<void> {
  const { revisions, blobs, held } = tablesOf(key);
  await tx.execute(sql`
    DELETE FROM ${blobs} b
     WHERE ${ofDraft(key, "b")}
       AND NOT EXISTS (SELECT 1 FROM ${revisions} r
                        WHERE ${sameDraft(key, "r", "b")} AND r.prompt_sha256 = b.sha256)
       AND NOT EXISTS (SELECT 1 FROM ${revisions} r, jsonb_each_text(r.scenarios) e
                        WHERE ${sameDraft(key, "r", "b")} AND e.value = b.sha256)
       AND NOT EXISTS (SELECT 1 FROM ${held} h
                        WHERE ${sameDraft(key, "h", "b")} AND h.value_sha256 = b.sha256)`);
}

/** Open editors of the draft re-read it once this transaction commits (ids only). */
export async function notifyAgentDraftChanged(tx: KaijuTx, agentId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${RUN_EVENTS_CHANNEL}, ${encodeAgentDraftHint(agentId)})`);
}
