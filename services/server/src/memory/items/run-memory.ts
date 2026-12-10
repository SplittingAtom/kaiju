import { presentedActorKind } from "./actor-kind.js";
import { createHash } from "node:crypto";
import { sql, type KaijuTx } from "@kaiju/db";
import {
  SEMANTIC_MEMORY_POLICY_MAX_ITEMS,
  runSemanticMemorySchema,
  type RunSemanticMemory,
  type RunSemanticMemoryItem,
  type SemanticMemoryScope,
} from "@kaiju/protocol";
import { parseRunMemoryState, runMemoryStateQuery, type RunMemoryStateRow } from "../switches.js";
import { memberText, messageText } from "../../threads/messages.js";
import { locate } from "./location.js";
import { readRunRecords, recordToRunItem } from "./run-records.js";
import {
  applyPlacement,
  effectivePlacement,
  markHeld,
  readEpoch,
  readHeldSet,
} from "./placement.js";
import { trigramSimilarity, trigrams } from "./trigram.js";
import type { ItemRow } from "./item-row.js";
import { mergeVectorRows } from "./vector-leg.js";
import {
  PREFERENCE_BASE,
  RECENCY_DAYS,
  RECENCY_WEIGHT,
  SELECT_LANES,
  STICKY_BONUS,
  rankVectors,
  selectRunMemory,
  type Candidate,
  type SelectLane,
} from "./select.js";

type SQL = ReturnType<typeof sql>;

/**
 * `run.start.memory.semantic` from the store (KOBE-382; SM23, SM24): reads the candidates of each
 * lane the switches allow for this Workspace and picks with {@link selectRunMemory}, in the
 * caller's `withTeam()` transaction. Always the **runner's** memory: Workspace rows under RLS,
 * portable rows of the runner only, Site rows only while the Workspace's Site memories are on
 * (Policy follows the Site master switch alone). The caller records the selection once the
 * sandbox accepted the start (`run-records.ts`); a start delivered again gets what was recorded.
 *
 * The caller decides whether a run gets a block at all and whether it is Policy only (agent
 * capability, the agent version's memory setting, evals and test chats: `agents/run-memory.ts`).
 */

/**
 * Most candidates read per lane (best first by `ts_rank` and the rest of the score). The block
 * holds at most 100 items in all, ~80 at the largest budget with typical statements; eligible items
 * past this count as omitted.
 */
export const LANE_READ_MAX = 64;
/** The query text (message, title, earlier messages, names) is cut to this many characters. */
export const QUERY_MAX_CHARS = 4000;
/** Words of the query used for full-text matching. */
export const QUERY_MAX_WORDS = 64;
/** The message is cut to this many characters for trigram similarity. */
export const TRIGRAM_MESSAGE_MAX_CHARS = 500;
/** Earlier user messages of the thread in the query (SM24). */
export const QUERY_EARLIER_MESSAGES = 2;
/** Most entries walked up the run's branch looking for them. */
export const QUERY_PATH_MAX_ENTRIES = 500;

export interface RunSemanticInput {
  readonly teamId: string;
  /** The runner (the sandbox's user): whose personal and portable items are read. */
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  /** This run's user message. */
  readonly message: string;
  /** Site Policy only (an agent version with `notes_only` or `off`, Chris 2026-11-13). */
  readonly policyOnly?: boolean;
  /**
   * The sandbox renders `semantic.placement` (KOBE-658, `semantic_memory_placement`): the Site's
   * placement applies. Otherwise (absent) the picks stay in the system prompt (`system`).
   */
  readonly agentPlaces?: boolean;
  /**
   * Starts the vector leg for this message (KOBE-409, `startVectorLeg`): called only once the
   * switches allow at least one lane (so no embedding is paid for a run without memories), right
   * before the keyword read; resolves within its deadline, undefined when late, failed or
   * unavailable, and the message is ranked by keywords alone.
   */
  readonly vectorLeg?: () => Promise<readonly ItemRow[] | undefined>;
}

/** The words of `text` the full-text query ORs together (letters and digits only). */
export function queryWords(text: string): string[] {
  const words = text
    .slice(0, QUERY_MAX_CHARS)
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu);
  return [...new Set(words ?? [])].slice(0, QUERY_MAX_WORDS);
}

interface ContextRow extends RunMemoryStateRow {
  readonly title: string | null;
  readonly agent_name: string | null;
  readonly project_name: string | null;
  readonly earlier: unknown[] | null;
  readonly sticky: string[] | null;
  readonly recorded: boolean;
}

/**
 * In one round trip: the switches and Site settings; whether this run already has records (a
 * start delivered again); the thread's title, agent and project names (the agent's name from the
 * thread's pinned version, never an unpublished draft, KOBE-909; a test chat pins none and runs
 * the draft, so the draft's name); the last two user messages on the run's branch (walking up
 * from the run's `parent_entry_id`, else the thread's leaf, so a sibling branch never counts); and
 * the items the thread's previous message run was given (stickiness). Exported for tests.
 */
export async function readQueryContext(tx: KaijuTx, input: RunSemanticInput) {
  const { teamId, threadId, runId } = input;
  const recorded = (table: string) =>
    sql`EXISTS (SELECT 1 FROM ${sql.raw(table)} WHERE team_id = ${teamId} AND run_id = ${runId})`;
  const res = await tx.execute<ContextRow>(sql`
    SELECT * FROM (${runMemoryStateQuery(teamId)}) AS state, (
    WITH RECURSIVE prev AS (
      SELECT r.id FROM runs r
       WHERE r.team_id = ${teamId} AND r.thread_id = ${threadId} AND r.id <> ${runId}
         AND r.kind = 'message'
         AND r.created_at <= (SELECT c.created_at FROM runs c
                               WHERE c.team_id = ${teamId} AND c.id = ${runId})
       ORDER BY r.created_at DESC, r.id DESC LIMIT 1
    ), path AS (
      SELECT e.entry_id, e.parent_id, 1 AS depth,
             (e.type = 'message' AND e.payload -> 'message' ->> 'role' = 'user')::int AS users
        FROM thread_entries e
       WHERE e.team_id = ${teamId} AND e.thread_id = ${threadId}
         AND e.entry_id = COALESCE(
               (SELECT r.parent_entry_id FROM runs r WHERE r.team_id = ${teamId} AND r.id = ${runId}),
               (SELECT t.leaf_entry_id FROM threads t WHERE t.team_id = ${teamId} AND t.id = ${threadId}))
      UNION ALL
      SELECT e.entry_id, e.parent_id, path.depth + 1,
             path.users + (e.type = 'message' AND e.payload -> 'message' ->> 'role' = 'user')::int
        FROM path JOIN thread_entries e
          ON e.team_id = ${teamId} AND e.thread_id = ${threadId} AND e.entry_id = path.parent_id
       WHERE path.users < ${QUERY_EARLIER_MESSAGES} AND path.depth < ${QUERY_PATH_MAX_ENTRIES}
    )
    SELECT t.title,
           CASE WHEN t.agent_id IS NULL THEN NULL
                WHEN t.agent_version IS NULL AND t.agent_scope = 'team' THEN (
                  SELECT a.frontmatter ->> 'name' FROM team_agents a
                   WHERE a.team_id = t.team_id AND a.id = t.agent_id)
                WHEN t.agent_version IS NULL THEN (
                  SELECT a.frontmatter ->> 'name' FROM site_agents a WHERE a.id = t.agent_id)
                WHEN t.agent_scope = 'team' THEN (
                  SELECT v.frontmatter ->> 'name' FROM team_agent_versions v
                   WHERE v.team_id = t.team_id AND v.agent_id = t.agent_id
                     AND v.version = t.agent_version)
                ELSE (SELECT v.frontmatter ->> 'name' FROM site_agent_versions v
                       WHERE v.agent_id = t.agent_id AND v.version = t.agent_version)
           END AS agent_name,
           (SELECT p.name FROM projects p
             WHERE p.team_id = t.team_id AND p.id = t.project_id) AS project_name,
           (SELECT jsonb_agg(e.payload -> 'message' -> 'content' ORDER BY path.depth)
              FROM path JOIN thread_entries e
                ON e.team_id = ${teamId} AND e.thread_id = ${threadId} AND e.entry_id = path.entry_id
             WHERE e.type = 'message' AND e.payload -> 'message' ->> 'role' = 'user') AS earlier,
           (SELECT jsonb_agg(DISTINCT g.item_id) FROM (
              SELECT item_id FROM run_memory_items
               WHERE team_id = ${teamId} AND run_id = (SELECT id FROM prev)
              UNION ALL SELECT item_id FROM run_portable_memory_items
               WHERE team_id = ${teamId} AND run_id = (SELECT id FROM prev)
              UNION ALL SELECT item_id FROM run_site_memory_items
               WHERE team_id = ${teamId} AND run_id = (SELECT id FROM prev)) g) AS sticky,
           (${recorded("run_memory_items")} OR ${recorded("run_portable_memory_items")}
             OR ${recorded("run_site_memory_items")}) AS recorded
      FROM threads t
     WHERE t.team_id = ${teamId} AND t.id = ${threadId}) AS ctx`);
  const row = res.rows[0];
  if (!row) throw new Error("the run's thread was not found");
  // This run's own message, if Pi already stored it (a start delivered again), is not "earlier".
  const messages = (row.earlier ?? [])
    .map((c) => memberText(messageText(c)))
    .filter((m) => m !== input.message);
  const text = queryContextText({
    message: input.message,
    title: row.title,
    earlier: messages,
    agentName: row.agent_name,
    projectName: row.project_name,
  });
  return { ...parseRunMemoryState(row), text, sticky: row.sticky ?? [], recorded: row.recorded };
}

/**
 * The query text of one message (SM24): the message, the thread's title, the earlier user
 * messages, then the agent's and the project's names; empty parts left out. Pure; shared by runs
 * and the Memory Workbench preview (KOBE-956), so both build the same query.
 */
export function queryContextText(parts: {
  readonly message: string;
  readonly title?: string | null;
  readonly earlier?: readonly string[];
  readonly agentName?: string | null;
  readonly projectName?: string | null;
}): string {
  return [parts.message, parts.title, ...(parts.earlier ?? []), parts.agentName, parts.projectName]
    .filter((s): s is string => typeof s === "string" && s !== "")
    .join("\n");
}

/**
 * {@link readQueryContext} for a message in a new conversation (the Memory Workbench preview,
 * KOBE-956, MW-9): the switches and Site settings, and the query text of the message with the
 * agent's and project's names; no title, no earlier messages, nothing sticky.
 */
export async function freshQueryContext(
  tx: KaijuTx,
  input: {
    readonly teamId: string;
    readonly message: string;
    readonly agentName?: string | null;
    readonly projectName?: string | null;
  },
) {
  const state = (await tx.execute<RunMemoryStateRow>(runMemoryStateQuery(input.teamId))).rows[0];
  const text = queryContextText(input);
  return { ...parseRunMemoryState(state), text, sticky: [] as string[], recorded: false };
}

/** A `uuid[]` as one bound parameter (the values are uuids the database returned). */
const uuidArray = (values: readonly string[]): SQL => sql`${`{${values.join(",")}}`}::uuid[]`;

/** One lane row as the item a run gets (exported for the Workbench preview's reads, KOBE-956). */
export const toItem = (
  scope: SemanticMemoryScope,
  policy: boolean,
  r: ItemRow,
): RunSemanticMemoryItem => ({
  id: r.id,
  version: Number(r.version),
  scope,
  kind: r.kind,
  statement: r.statement,
  policy,
  pinned: policy ? false : r.pinned,
  provenance: {
    actor_kind: presentedActorKind(r.actor_kind),
    as_of: r.as_of,
    saved_on: r.saved_on,
  },
});

const raw = (n: number) => sql.raw(String(n));

interface Query {
  readonly words: string[];
  /** Trigrams of this run's message (pg_trgm's similarity, computed here: trigram.ts). */
  readonly message: ReadonlySet<number>;
  readonly sticky: readonly string[];
}

/**
 * The query of the best {@link LANE_READ_MAX} candidates of one lane (or every Policy item),
 * current versions only, with their relevance parts and how many were eligible in all. The ORDER BY mirrors
 * `memoryScore` (select.ts) so the cut keeps the ones the selector would rank first.
 */
function laneQuery(
  input: Pick<RunSemanticInput, "teamId" | "userId">,
  lane: SelectLane | "policy",
  mode: "select" | "recall" = "select",
): SQL {
  const scope: SemanticMemoryScope = lane === "policy" ? "site" : lane;
  const loc = locate(scope, input.teamId, input.userId);
  const personal = lane === "user" || lane === "portable";
  const recall = mode === "recall";
  // `recall` (KOBE-399) ranks Policy like any lane and takes only items the query matched.
  const policy = lane === "policy" && !recall;
  const base =
    personal && !recall
      ? sql`CASE WHEN i.kind = 'preference' THEN ${raw(PREFERENCE_BASE)} ELSE 0 END`
      : sql`0`;
  const matched = sql`COALESCE(v.statement_tsv @@ p.q, false)`;
  const filter = recall
    ? sql`${lane === "policy" ? loc.policy : sql`NOT ${loc.policy}`} AND ${matched}`
    : policy
      ? sql`${loc.policy}`
      : sql`NOT ${loc.policy} AND (i.pinned OR ${matched}
          ${personal ? sql`OR i.kind = 'preference'` : sql``})`;
  // Policy is taken whole, unranked. A lane is read in two steps to stay within 50 ms at the
  // scope limits (no index helps under FORCE RLS): every eligible row is ranked with the cheap
  // `ts_rank` plus the rest of its score, then the best LANE_READ_MAX get `ts_rank_cd`; the
  // server adds 0.3 · trigram (trigram.ts) and the selector orders them by the full score.
  return sql`
    SELECT ${lane}::text AS lane, c.id, c.kind, c.pinned, c.version, c.statement, c.actor_kind,
           to_char(c.as_of, 'YYYY-MM-DD') AS as_of,
           to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS saved_on,
           c.matched, ${policy ? sql`0::float8` : sql`COALESCE(ts_rank_cd(c.statement_tsv, p.q), 0)`} AS rank,
           c.age_days, c.sticky, c.total
      FROM (
        SELECT x.*, count(*) OVER () AS total
          FROM (
            SELECT i.id, i.kind, i.pinned, i.current_version AS version, v.statement,
                   v.statement_tsv, v.actor_kind, ${loc.asOf} AS as_of, v.created_at,
                   GREATEST(0, extract(epoch FROM p.now - v.created_at)::float8 / 86400) AS age_days,
                   i.id = ANY(p.sticky) AS sticky,
                   COALESCE(v.statement_tsv @@ p.q, false) AS matched,
                   ${policy ? sql`0::float8` : sql`COALESCE(ts_rank(v.statement_tsv, p.q), 0)`} AS quick,
                   ${base} AS base
              FROM ${loc.items} i
              JOIN ${loc.versions} v ON ${loc.versionOf} AND v.version = i.current_version
              CROSS JOIN p
             WHERE ${loc.where} AND i.status = 'active' AND ${filter}
          ) x
         ORDER BY ${recall ? sql`` : sql`x.pinned DESC,`}
                  x.quick + x.base + CASE WHEN x.sticky THEN ${raw(STICKY_BONUS)} ELSE 0 END
                    + ${raw(RECENCY_WEIGHT)} * GREATEST(0, 1 - x.age_days / ${raw(RECENCY_DAYS)}) DESC,
                  x.id
         LIMIT ${policy ? SEMANTIC_MEMORY_POLICY_MAX_ITEMS * 4 : LANE_READ_MAX}
      ) c CROSS JOIN p`;
}

/**
 * Executes `query` as a named prepared statement on the transaction's connection, so Postgres
 * plans the lanes UNION once per connection and shape (~5 ms a run at the scope limits) instead
 * of every message. Falls back to a plain execute if the driver's internals ever change.
 */
async function executePrepared(tx: KaijuTx, query: SQL): Promise<ItemRow[]> {
  type T = ItemRow;
  const inner = tx as unknown as {
    dialect?: { sqlToQuery(q: SQL): { sql: string; params: unknown[] } };
    session?: {
      client?: {
        query(c: { name: string; text: string; values: unknown[] }): Promise<{ rows: T[] }>;
      };
    };
  };
  const client = inner.session?.client;
  if (!inner.dialect || typeof client?.query !== "function")
    return (await tx.execute<T>(query)).rows as T[];
  const { sql: text, params } = inner.dialect.sqlToQuery(query);
  const name = `kaiju_sm_${createHash("sha256").update(text).digest("hex").slice(0, 24)}`;
  return (await client.query({ name, text, values: params })).rows;
}

/**
 * Picks this run's semantic memory (not recorded: the caller records it once the sandbox accepted
 * the start). A run that already has records gets exactly those again (a start delivered twice).
 * Undefined when nothing applies (the Site master is off, or Policy only and there is none).
 * Throws on anything unexpected; the caller then falls back to {@link buildPolicyOnly}.
 */
export async function buildRunSemantic(
  tx: KaijuTx,
  input: RunSemanticInput,
): Promise<{ readonly semantic: RunSemanticMemory; readonly fresh: boolean } | undefined> {
  const context = await readQueryContext(tx, input);
  const { memory, settings } = context;
  const placement = effectivePlacement(settings.placement, {
    agentPlaces: input.agentPlaces === true,
  });
  const lanes = input.policyOnly
    ? []
    : (["user", "portable", "team", "site"] as const).filter((s) => memory.scopes[s]);
  if (context.recorded) {
    const items = (await readRunRecords(tx, input.teamId, input.userId, input.runId)).map(
      recordToRunItem,
    );
    const recorded = runSemanticMemorySchema.parse({ items, omitted_count: 0 });
    // The same payload again (KOBE-658): placement and, for stable_plus_delta, the held marks.
    return {
      semantic: await placeRecorded(
        tx,
        input,
        recorded,
        placement,
        lanes,
        settings.stable_repick_every,
      ),
      fresh: false,
    };
  }
  if (!memory.policy && lanes.length === 0) return undefined;
  const budgetBytes = settings.context_budget_kib * 1024;
  const { semantic: selected } = await pickSemantic(tx, input, {
    text: context.text,
    message: input.message,
    sticky: context.sticky,
    policy: memory.policy,
    lanes,
    budgetBytes,
    ...(input.vectorLeg ? { vectorLeg: input.vectorLeg } : {}),
  });
  if (selected.items.length === 0 && input.policyOnly) return undefined;
  const held =
    placement === "stable_plus_delta"
      ? await heldFor(tx, input, lanes, settings.stable_repick_every)
      : undefined;
  const semantic = runSemanticMemorySchema.parse(
    applyPlacement(selected, placement, { budgetBytes, ...(held ? { held } : {}) }),
  );
  return { semantic, fresh: true };
}

/**
 * The held set, or undefined when this run starts its epoch (its own picks become it). Also the
 * Memory Workbench preview's, for a preview started from a message (KOBE-957).
 */
export async function heldFor(
  tx: KaijuTx,
  input: Pick<RunSemanticInput, "teamId" | "userId" | "threadId" | "runId">,
  lanes: readonly SelectLane[],
  every: number,
) {
  const epoch = await readEpoch(tx, input, every);
  if (epoch === undefined || epoch.isThisRun) return undefined;
  return readHeldSet(tx, input, epoch.epochRunId, lanes);
}

async function placeRecorded(
  tx: KaijuTx,
  input: RunSemanticInput,
  recorded: RunSemanticMemory,
  placement: ReturnType<typeof effectivePlacement>,
  lanes: readonly SelectLane[],
  every: number,
): Promise<RunSemanticMemory> {
  if (placement !== "stable_plus_delta") {
    return runSemanticMemorySchema.parse(
      applyPlacement(recorded, placement, { budgetBytes: Number.POSITIVE_INFINITY }),
    );
  }
  const held = await heldFor(tx, input, lanes, every);
  const ids = held === undefined ? recorded.items.map((i) => i.id) : held.map((i) => i.id);
  return runSemanticMemorySchema.parse(markHeld(recorded, new Set(ids)));
}

/**
 * The relevance harness's view of one run (KOBE-387, `e2e/memory-eval.sh relevance`): the
 * candidates of every enabled lane with their relevance parts, read exactly as
 * {@link buildRunSemantic} reads them, and the selection it would make. Nothing is recorded and
 * run records are ignored, so the same run can be asked about many messages.
 */
export async function readRunCandidates(
  tx: KaijuTx,
  input: RunSemanticInput,
): Promise<{ readonly candidates: LaneCandidates; readonly semantic: RunSemanticMemory }> {
  const context = await readQueryContext(tx, input);
  const { memory, settings } = context;
  const pick = await pickSemantic(tx, input, {
    text: context.text,
    message: input.message,
    sticky: context.sticky,
    policy: memory.policy,
    lanes: SELECT_LANES.filter((s) => memory.scopes[s]),
    budgetBytes: settings.context_budget_kib * 1024,
    ...(input.vectorLeg ? { vectorLeg: input.vectorLeg } : {}),
  });
  return { candidates: pick.candidates, semantic: pick.semantic };
}

/** What one selection reads and picks from ({@link pickSemantic}). */
export interface PickInput {
  /** The query text ({@link queryContextText}). */
  readonly text: string;
  /** This message (trigram similarity). */
  readonly message: string;
  /** Items the thread's previous message run was given. */
  readonly sticky: readonly string[];
  /** Site Policy applies. */
  readonly policy: boolean;
  /** The lanes read and picked from. */
  readonly lanes: readonly SelectLane[];
  readonly budgetBytes: number;
  /** As {@link RunSemanticInput.vectorLeg}: started only when `lanes` is not empty. */
  readonly vectorLeg?: () => Promise<readonly ItemRow[] | undefined>;
}

/** One selection with everything it was made from (KOBE-956). */
export interface SemanticPick {
  /** Policy items read (all active ones while Policy applies). */
  readonly policy: readonly RunSemanticMemoryItem[];
  /** The candidates of each lane with their relevance parts (vector ranks set). */
  readonly candidates: LaneCandidates;
  /** Eligible items per lane past the {@link LANE_READ_MAX} read. */
  readonly beyond: Partial<Record<SelectLane, number>>;
  /** The selection, before placement. */
  readonly semantic: RunSemanticMemory;
  /** The vector leg's rows were merged in (it answered in time). */
  readonly vectors: boolean;
}

/**
 * The one store read and selection behind every pick (KOBE-956): a run's
 * ({@link buildRunSemantic}), the relevance harness's ({@link readRunCandidates}) and the Memory
 * Workbench preview's (`memory/preview`), so a preview and a run on the same input cannot drift.
 * In the caller's `withTeam()` transaction; personal and portable lanes are `who`'s own.
 */
export async function pickSemantic(
  tx: KaijuTx,
  who: Pick<RunSemanticInput, "teamId" | "userId">,
  input: PickInput,
): Promise<SemanticPick> {
  const { lanes } = input;
  const vectorRows = lanes.length > 0 ? input.vectorLeg?.() : undefined;
  const q: Query = {
    words: queryWords(input.text),
    message: trigrams(input.message.slice(0, TRIGRAM_MESSAGE_MAX_CHARS)),
    sticky: input.sticky,
  };
  const keyword = await readLanes(tx, who, input.policy, lanes, q);
  const vector = vectorRows === undefined ? undefined : await vectorRows;
  const rows =
    vector === undefined || lanes.length === 0
      ? keyword
      : mergeVectorRows(keyword, vector, lanes, q.sticky);
  const { candidates, beyond } = toCandidates(rows, lanes, q);
  const policy = rows.filter((r) => r.lane === "policy").map((r) => toItem("site", true, r));
  const semantic = runSemanticMemorySchema.parse(
    selectRunMemory({ policy, lanes: candidates, beyond, budgetBytes: input.budgetBytes }),
  );
  return {
    policy,
    candidates,
    beyond,
    semantic,
    vectors: vector !== undefined && lanes.length > 0,
  };
}

/**
 * The candidates of `lanes` as the selector would read them for this query, without selecting
 * (the Memory Workbench preview, KOBE-956: lanes a run would not read, shown with why). Policy
 * is read when `policy`. `vectorRows` are the vector leg's rows, merged for these lanes only.
 */
export async function readLaneCandidates(
  tx: KaijuTx,
  who: Pick<RunSemanticInput, "teamId" | "userId">,
  input: Pick<PickInput, "text" | "message" | "sticky" | "policy" | "lanes">,
  vectorRows?: readonly ItemRow[],
): Promise<{ readonly policy: RunSemanticMemoryItem[]; readonly candidates: LaneCandidates }> {
  const q: Query = {
    words: queryWords(input.text),
    message: trigrams(input.message.slice(0, TRIGRAM_MESSAGE_MAX_CHARS)),
    sticky: input.sticky,
  };
  const keyword = await readLanes(tx, who, input.policy, input.lanes, q);
  const rows =
    vectorRows === undefined || input.lanes.length === 0
      ? keyword
      : mergeVectorRows(keyword, vectorRows, input.lanes, q.sticky);
  return {
    policy: rows.filter((r) => r.lane === "policy").map((r) => toItem("site", true, r)),
    candidates: toCandidates(rows, input.lanes, q).candidates,
  };
}

/**
 * The fallback when the full build fails (L5): Site Policy alone, so a broken lane never drops
 * governance. Undefined when the Site master is off or there is no Policy.
 */
export async function buildPolicyOnly(
  tx: KaijuTx,
  input: RunSemanticInput,
): Promise<RunSemanticMemory | undefined> {
  const { memory, settings } = parseRunMemoryState(
    (await tx.execute<RunMemoryStateRow>(runMemoryStateQuery(input.teamId))).rows[0],
  );
  if (!memory.policy) return undefined;
  const q: Query = { words: [], message: new Set(), sticky: [] };
  const rows = await readLanes(tx, input, true, [], q);
  const semantic = select(rows, [], q, settings.context_budget_kib * 1024);
  if (semantic.items.length === 0) return undefined;
  // The same placement as the run's other starts, so the preamble (system prompt) matches.
  const placement = effectivePlacement(settings.placement, {
    agentPlaces: input.agentPlaces === true,
  });
  return runSemanticMemorySchema.parse(
    applyPlacement(semantic, placement, { budgetBytes: settings.context_budget_kib * 1024 }),
  );
}

async function readLanes(
  tx: KaijuTx,
  input: Pick<RunSemanticInput, "teamId" | "userId">,
  policy: boolean,
  lanes: readonly SelectLane[],
  q: Query,
  mode: "select" | "recall" = "select",
): Promise<ItemRow[]> {
  const parts = [...(policy ? (["policy"] as const) : []), ...lanes].map(
    (lane) => sql`SELECT * FROM (${laneQuery(input, lane, mode)}) AS ${sql.raw(`l_${lane}`)}`,
  );
  if (parts.length === 0) return [];
  // Every lane in one prepared statement (one round trip, one plan); query terms bound once.
  return executePrepared(
    tx,
    sql`
    WITH p AS (SELECT to_tsquery('english', NULLIF(${q.words.join(" | ")}, '')) AS q,
                      ${uuidArray(q.sticky)} AS sticky, now() AS now)
    ${sql.join(parts, sql` UNION ALL `)}`,
  );
}

/** One item a `recall({ query })` found, with its relevance parts (KOBE-399, `recall-items.ts`). */
export interface RecallRow {
  readonly item: RunSemanticMemoryItem;
  readonly textRank: number;
  readonly ageDays: number;
}

/**
 * The active items of the given lanes (and Site Policy when `policy`) whose statement matches one
 * of `words`, best `LANE_READ_MAX` per lane by the cheap rank; read like {@link buildRunSemantic}'s
 * lanes, in the caller's `withTeam()` transaction (the runner's own personal and portable rows,
 * Workspace rows under RLS).
 */
export async function readRecallRows(
  tx: KaijuTx,
  who: { readonly teamId: string; readonly userId: string },
  words: readonly string[],
  policy: boolean,
  lanes: readonly SelectLane[],
): Promise<RecallRow[]> {
  const rows = await readRecallItemRows(tx, who, words, policy, lanes);
  return rows.map((r) => ({
    item: r.lane === "policy" ? toItem("site", true, r) : toItem(r.lane, false, r),
    textRank: Number(r.rank),
    ageDays: Number(r.age_days),
  }));
}

/** {@link readRecallRows} as the lane reads return them (for the vector merge: KOBE-664). */
export async function readRecallItemRows(
  tx: KaijuTx,
  who: { readonly teamId: string; readonly userId: string },
  words: readonly string[],
  policy: boolean,
  lanes: readonly SelectLane[],
): Promise<ItemRow[]> {
  if (words.length === 0) return [];
  const q: Query = { words: [...words], message: new Set(), sticky: [] };
  return readLanes(tx, who, policy, lanes, q, "recall");
}

/**
 * The candidates of a `recall({ query })` (KOBE-664): `rows` are its keyword rows merged with the
 * vector leg's (`mergeVectorRows`), turned into candidates exactly as the selector's are
 * ({@link toCandidates}: trigram of the query, similarity, relative vector rank), plus the matched
 * Policy rows (no vector). `rankRecall` (select.ts) ranks them.
 */
export function recallCandidates(
  rows: readonly ItemRow[],
  lanes: readonly SelectLane[],
  query: string,
): { readonly lanes: LaneCandidates; readonly policy: Candidate[] } {
  const q: Query = {
    words: [],
    message: trigrams(query.slice(0, TRIGRAM_MESSAGE_MAX_CHARS)),
    sticky: [],
  };
  const policy = rows
    .filter((r) => r.lane === "policy")
    .map((r) => ({
      item: toItem("site", true, r),
      matched: r.matched,
      textRank: Number(r.rank),
      trigram: trigramSimilarity(r.statement, q.message),
      ageDays: Number(r.age_days),
      sticky: false,
    }));
  return { lanes: toCandidates(rows, lanes, q).candidates, policy };
}

/**
 * Every active Site Policy item, unranked (the learning pass lists them all: KOBE-392). The caller
 * checks that Policy applies (`memory.policy`).
 */
export async function readPolicyItems(
  tx: KaijuTx,
  who: { readonly teamId: string; readonly userId: string },
): Promise<RunSemanticMemoryItem[]> {
  const q: Query = { words: [], message: new Set(), sticky: [] };
  const rows = await readLanes(tx, who, true, [], q);
  return rows.map((r) => toItem("site", true, r));
}

export type LaneCandidates = Partial<Record<SelectLane, Candidate[]>>;

/** The candidates of each lane with their relevance parts, and the eligible ones not read. */
function toCandidates(
  rows: readonly ItemRow[],
  lanes: readonly SelectLane[],
  q: Query,
): { readonly candidates: LaneCandidates; readonly beyond: Partial<Record<SelectLane, number>> } {
  const candidates: LaneCandidates = {};
  const beyond: Partial<Record<SelectLane, number>> = {};
  for (const lane of lanes) {
    const mine = rows.filter((r) => r.lane === lane);
    candidates[lane] = mine.map((r) => ({
      item: toItem(lane, false, r),
      matched: r.matched,
      textRank: Number(r.rank),
      trigram: trigramSimilarity(r.statement, q.message),
      ageDays: Number(r.age_days),
      sticky: r.sticky,
      ...(r.sim === undefined ? {} : { vector: Number(r.sim) }),
    }));
    // Rows only the vector leg found (`total` -1) are not part of the keyword count.
    const keyword = mine.filter((r) => Number(r.total) >= 0);
    beyond[lane] = Math.max(0, Number(keyword[0]?.total ?? 0) - keyword.length);
  }
  // Vector scores are relative to the message's best similarity, across lanes (KOBE-409).
  return { candidates: rankVectors(candidates), beyond };
}

function select(
  rows: readonly ItemRow[],
  lanes: readonly SelectLane[],
  q: Query,
  budgetBytes: number,
): RunSemanticMemory {
  const { candidates, beyond } = toCandidates(rows, lanes, q);
  return runSemanticMemorySchema.parse(
    selectRunMemory({
      policy: rows.filter((r) => r.lane === "policy").map((r) => toItem("site", true, r)),
      lanes: candidates,
      beyond,
      budgetBytes,
    }),
  );
}
