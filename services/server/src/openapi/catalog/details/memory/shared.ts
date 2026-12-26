import { SITE_MEMORY_PROPOSAL_STATE_VALUES } from "@kaiju/db";
import { SEMANTIC_MEMORY_KINDS } from "@kaiju/protocol";
import { memoryPreviewRequestSchema } from "../../../../memory/preview/wire.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import {
  arr,
  bool,
  dateTime,
  int,
  nullable,
  num,
  obj,
  oneOfStrings,
  refTo,
  str,
  uuid,
} from "../../json.js";

export /**
 * Request and response schemas of the memory catalog areas (KOBE-771): Memory (Notes docs,
 * settings, To review, Workspace proposals, Site proposals from the Workspace, suggestions,
 * quality, vectors) and Site: memory. Bodies are the zod schemas the routes validate with; most
 * answers are built by the memory services without a schema, so they are `untyped(...)` with the
 * fields read from `memory/review`, `memory/proposals`, `memory/suggestions` and `memory/quality`.
 * A saved memory item is the hand-written `SemanticMemoryItemDetail` component.
 */

type JsonSchema = Record<string, unknown>;

export const counts: JsonSchema = { type: "object", additionalProperties: int };

export const itemDetail = refTo("SemanticMemoryItemDetail");

export const kind = oneOfStrings(...SEMANTIC_MEMORY_KINDS);

export const person = obj({ id: uuid, name: str });

export const evidence = arr(obj({ entry_id: str, quote: str }));

export const related = obj({ id: uuid, version: int, statement: str });

export const issue = obj({ code: str, message: str });

export const Proposed = untyped(
  "MemoryProposalCreated",
  obj({ proposal_id: uuid, candidate_id: uuid, expires_at: dateTime }),
);

export const notesPreviewFields = {
  project_id: uuid,
  path: str,
  section: oneOfStrings("Learned"),
  base_version: int,
  line: str,
  warnings: arr(issue),
  approval: str,
};

export const notesAddedFields = { project_id: uuid, memory_doc_id: uuid, version: int, line: str };

export // ---- Site proposals ----------------------------------------------------------------------

const siteProposalCommon = {
  id: uuid,
  statement: str,
  kind,
  justification: str,
  endorsed: bool,
  state: oneOfStrings(...SITE_MEMORY_PROPOSAL_STATE_VALUES),
  rounds: int,
  proposer: person,
  confirmed_by: nullable(person),
  confirmed_at: nullable(dateTime),
  reason: nullable(str),
  changes_note: nullable(str),
  decided_at: nullable(dateTime),
  merged_into: nullable(uuid),
  expires_at: dateTime,
  created_at: dateTime,
  updated_at: dateTime,
};

export // ---- Quality -----------------------------------------------------------------------------

const ItemSignals = untyped(
  "MemoryItemSignals",
  obj({
    scope: oneOfStrings("user", "team", "site"),
    thresholds: obj({ check_min_runs: int, check_down_ratio: num, unused_after_days: int }),
    counts: obj({ all: int, check_this: int, unused: int }),
    items: arr(
      obj({
        id: uuid,
        statement: str,
        kind,
        pinned: bool,
        policy: bool,
        runs: int,
        down_runs: int,
        last_received_at: nullable(dateTime),
        flags: obj({ check_this: bool, unused: bool }),
      }),
    ),
  }),
);

export const QueueHealth = untyped(
  "MemoryQueueHealth",
  obj({
    window_days: int,
    queues: arr(
      obj({
        queue: oneOfStrings("workspace_proposals", "project_suggestions", "site_proposals"),
        pending: int,
        oldest_pending_at: nullable(dateTime),
        decided: int,
        median_decision_seconds: nullable(int),
      }),
    ),
  }),
);

export const passSignals = {
  passes: int,
  failed: int,
  shown: int,
  saved: int,
  proposed: int,
  suggested: int,
  dismissed: int,
  expired: int,
  open: int,
  edited_before_save: int,
};

export // The Memory Workbench preview (`routes/memory-workbench.ts`, KOBE-957): one body, three places.
const PreviewBody = named("MemoryPreviewBody", memoryPreviewRequestSchema);

export const Preview = untyped("MemoryPreview", {
  ...obj({
    viewpoint: oneOfStrings("self", "all_members", "member", "site_layers"),
    query: { type: "object" },
    agent: { type: "object" },
    budget: { type: "object" },
    placement: str,
    candidates: arr({ type: "object" }),
    picked: arr({ type: "object" }),
    omittedCount: int,
    heldCount: int,
    notRead: counts,
    hidden: nullable({ type: "object" }),
    rendered: nullable({ type: "object" }),
    notes: { type: "object" },
    vectors: { type: "object" },
    recall: nullable(arr({ type: "object" })),
    weights: { type: "object" },
  }),
  description:
    "The engine's answer (`memory/preview/types.ts` PreviewResult): every candidate with its " +
    "verdict, reason and score parts, the picked list in delivery order with bytes, notes, " +
    "vector status, what recall would return. Shared views never carry personal memories.",
});

export const PREVIEW_ERRORS = ["403", "404", "429"] as const;

export const preview: CatalogDetail = {
  body: PreviewBody,
  response: Preview,
  errors: [...PREVIEW_ERRORS],
};
