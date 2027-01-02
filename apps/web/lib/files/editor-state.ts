/**
 * The file editor's state shared across the canvas (KOBE-463), held by the chat session
 * so it survives a tab or thread switch: unsaved drafts per file (the column warns before one is
 * lost) and the agent's proposals under review. Immutable snapshots, so `useSyncExternalStore`
 * readers re-render only on a change.
 */
import type { FileEditProposedPayload } from "@kaiju/protocol";
import type { TextViewMode } from "./preview";

type Listener = () => void;

class Snapshots<T> {
  #value: ReadonlyMap<string, T> = new Map();
  #listeners: readonly Listener[] = [];

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners = [...this.#listeners, listener];
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== listener);
    };
  };

  protected get map(): ReadonlyMap<string, T> {
    return this.#value;
  }

  protected replace(next: ReadonlyMap<string, T>): void {
    this.#value = next;
    for (const l of this.#listeners) l();
  }

  protected without(key: string): void {
    if (!this.#value.has(key)) return;
    const next = new Map(this.#value);
    next.delete(key);
    this.replace(next);
  }
}

/** Text the member typed and has not saved, with the version it was based on. */
export interface EditDraft {
  readonly text: string;
  readonly baseSha256: string;
}

export class EditDraftStore extends Snapshots<EditDraft> {
  /**
   * The member's explicit Rendered/Raw switch per file path (KOBE-802): kept while the page
   * lives, so a tab closed and reopened shows the file as they left it. Read at mount only.
   */
  readonly chosenModes = new Map<string, TextViewMode>();

  #historyAsked = new Map<string, number>();
  /** Drafts a move left behind, and where it would have taken them (see {@link move}). */
  readonly #stayed = new Map<string, string>();

  /**
   * The file's ⋯ menu asked for its History (KOBE-877): the file's editor opens History when it
   * mounts or, when it is already open, on the next change of {@link historyAsked}.
   */
  requestHistory(path: string): void {
    this.#historyAsked = new Map(this.#historyAsked).set(
      path,
      (this.#historyAsked.get(path) ?? 0) + 1,
    );
    this.replace(this.map);
  }

  /** Pending History requests for this path (a snapshot for `useSyncExternalStore`). */
  historyAsked(path: string): number {
    return this.#historyAsked.get(path) ?? 0;
  }

  /** The editor takes a pending request (true when there was one); nobody is notified. */
  takeHistoryRequest(path: string): boolean {
    if (!this.#historyAsked.has(path)) return false;
    const next = new Map(this.#historyAsked);
    next.delete(path);
    this.#historyAsked = next;
    return true;
  }

  get(path: string): EditDraft | undefined {
    return this.map.get(path);
  }

  set(path: string, draft: EditDraft): void {
    const old = this.map.get(path);
    if (old?.text === draft.text && old.baseSha256 === draft.baseSha256) return;
    this.replace(new Map(this.map).set(path, draft));
  }

  clear(path: string): void {
    this.#stayed.delete(path);
    this.without(path);
  }

  hasAny(): boolean {
    return this.map.size > 0;
  }

  /** Every draft, by key: the same map until a draft changes (for `useSyncExternalStore`). */
  snapshot = (): ReadonlyMap<string, EditDraft> => this.map;

  /**
   * A file or folder moved (`from` -> `to`): its drafts follow. One whose new path has a draft
   * already stays where it is, as two texts can't share a path (KOBE-1206): those paths are returned,
   * and their tabs must stay too, where they say that the file is gone. A move is told more than once
   * (its answer, the change stream), so a draft that stayed does not follow the same move later.
   */
  move(from: string, to: string): ReadonlySet<string> {
    const stay = new Set<string>();
    const next = new Map(this.map);
    for (const [path, draft] of this.map) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const target = `${to}${path.slice(from.length)}`;
      if (target === path) continue;
      if (this.#stayed.get(path) === target || this.map.has(target)) {
        this.#stayed.set(path, target);
        stay.add(path);
        continue;
      }
      this.#stayed.delete(path);
      next.delete(path);
      next.set(target, draft);
    }
    // Also when all stay: their tabs read again.
    if (stay.size > 0 || [...next.keys()].some((path) => !this.map.has(path))) this.replace(next);
    return stay;
  }

  /** The file of this draft moved away without it. */
  stayed(path: string): boolean {
    return this.#stayed.has(path);
  }
}

/** A `propose_file_edit` proposal (the event payload or a list row), in web casing. */
export interface ProposalView {
  readonly toolCallId: string;
  readonly path: string;
  readonly baseSha256: string;
  readonly content: string;
  readonly summary: string;
  /** The server's id of the proposal, for Accept on a project file (KOBE-591). */
  readonly proposalId?: string | undefined;
  /** The conversation's project this file belongs to; absent for the member's own files. */
  readonly projectId?: string | undefined;
  /** The project's head when proposed (0 before its first commit). */
  readonly baseCommitSeq?: number | undefined;
  /** A proposed new file: it has no base (`baseSha256` is ""). */
  readonly isNew?: boolean | undefined;
  /** The conversation it was proposed in: the proposal frame's lookup names it (KOBE-873). */
  readonly threadId?: string | undefined;
  /**
   * KOBE-878 (HI10): the pending proposal of the same conversation this one builds on, as the
   * server decided it. Its content may hold that one's changes, also when the member rejected it,
   * so its review compares with the file as it is and says so (KOBE-1213).
   */
  readonly basedOnProposalId?: string | undefined;
}

/** Fields the server records only for project files and new files, in web casing. */
export function proposalExtras(raw: {
  readonly proposalId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly baseCommitSeq?: number | undefined;
  readonly baseSha256?: string | undefined;
  readonly basedOnProposalId?: string | undefined;
}): Pick<
  ProposalView,
  "proposalId" | "projectId" | "baseCommitSeq" | "isNew" | "basedOnProposalId"
> {
  return {
    ...(raw.proposalId === undefined ? {} : { proposalId: raw.proposalId }),
    ...(raw.basedOnProposalId === undefined ? {} : { basedOnProposalId: raw.basedOnProposalId }),
    ...(raw.projectId === undefined ? {} : { projectId: raw.projectId }),
    ...(raw.baseCommitSeq === undefined ? {} : { baseCommitSeq: raw.baseCommitSeq }),
    ...(raw.baseSha256 === undefined ? { isNew: true } : {}),
  };
}

export function proposalFromEvent(payload: FileEditProposedPayload): ProposalView {
  return {
    toolCallId: payload.tool_call_id,
    path: payload.path,
    // A proposed new file has no base (KOBE-591): "" here, and `isNew` says so.
    baseSha256: payload.base_sha256 ?? "",
    content: payload.content,
    summary: payload.summary,
    ...proposalExtras({
      proposalId: payload.proposal_id,
      projectId: payload.project_id,
      baseCommitSeq: payload.base_commit_seq,
      baseSha256: payload.base_sha256,
      basedOnProposalId: payload.based_on_proposal_id,
    }),
  };
}

export type ReviewOutcome = "committed" | "discarded";

/**
 * The proposal under review per file (at most one), and how reviews ended, per tool call.
 * KOBE-878 (HI10): it also knows the proposals the conversation's cards have shown (by proposal
 * id), and which of them a newer one replaced.
 */
export class FileReviewStore extends Snapshots<ProposalView> {
  #outcomes: ReadonlyMap<string, ReviewOutcome> = new Map();
  #known: ReadonlyMap<string, ProposalView> = new Map();
  #replaced: ReadonlySet<string> = new Set();

  /** A card shows `proposal`: remember it, and that it replaces the one it builds on. */
  register(proposal: ProposalView): void {
    const id = proposal.proposalId;
    if (id === undefined) return;
    const was = this.#known.get(id);
    if (
      was !== undefined &&
      was.threadId === proposal.threadId &&
      was.content === proposal.content &&
      was.basedOnProposalId === proposal.basedOnProposalId
    ) {
      return;
    }
    this.#known = new Map(this.#known).set(id, proposal);
    const older = proposal.basedOnProposalId;
    if (older !== undefined && !this.#replaced.has(older)) {
      this.#replaced = new Set(this.#replaced).add(older);
    }
    this.replace(new Map(this.map));
  }

  /** A newer proposal of the conversation builds on this one. */
  isReplaced(proposalId: string | undefined): boolean {
    return proposalId !== undefined && this.#replaced.has(proposalId);
  }

  reviewOf(path: string): ProposalView | undefined {
    return this.map.get(path);
  }

  outcomeOf(toolCallId: string): ReviewOutcome | undefined {
    return this.#outcomes.get(toolCallId);
  }

  /** Review starts (the card's Review): it replaces a review of the same file. */
  start(proposal: ProposalView): void {
    if (this.map.get(proposal.path) === proposal) return;
    this.replace(new Map(this.map).set(proposal.path, proposal));
  }

  /** A card that reviews inline ends a proposal without the editor (a project file, a new file). */
  record(toolCallId: string, outcome: ReviewOutcome): void {
    this.#outcomes = new Map(this.#outcomes).set(toolCallId, outcome);
    this.replace(new Map(this.map));
  }

  finish(path: string, outcome: ReviewOutcome): void {
    const review = this.map.get(path);
    if (!review) return;
    this.#outcomes = new Map(this.#outcomes).set(review.toolCallId, outcome);
    const next = new Map(this.map);
    next.delete(path);
    this.replace(next);
  }
}

/**
 * What auto-open did with a live proposal: started its review, held back over unsaved edits, or
 * skipped it (the switch was off when it arrived; turning it on later never opens it).
 */
export type AutoOpenOutcome = "opened" | "held" | "skipped";

/**
 * The member's "Open edits automatically" switch (KOBE-489) as flipped on this page, shared by
 * every proposal card (until flipped, the stored preference applies). It also remembers the live proposals already acted on (by
 * `<run>:<tool call>`), so a remounted card never reopens one.
 */
export class AutoOpenEditsStore {
  #chosen: boolean | undefined;
  #listeners: readonly Listener[] = [];
  #handled: ReadonlyMap<string, AutoOpenOutcome> = new Map();

  outcomeOf(key: string): AutoOpenOutcome | undefined {
    return this.#handled.get(key);
  }

  /** Records what auto-open did with the proposal under `key` (once: the first answer stays). */
  record(key: string, outcome: AutoOpenOutcome): void {
    if (this.#handled.has(key)) return;
    this.#handled = new Map(this.#handled).set(key, outcome);
  }

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners = [...this.#listeners, listener];
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== listener);
    };
  };

  /** The member's choice on this page; undefined until they flip the switch. */
  chosen = (): boolean | undefined => this.#chosen;

  /** The member flips the switch. */
  set(on: boolean): void {
    if (this.#chosen === on) return;
    this.#chosen = on;
    this.#notify();
  }

  #notify(): void {
    for (const l of this.#listeners) l();
  }
}
