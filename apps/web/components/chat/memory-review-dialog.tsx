"use client";

import { Dialog } from "radix-ui";
import { useId, useState } from "react";
import {
  announceReviewChanged,
  defaultDestination,
  destinationsFor,
  type Destination,
} from "../../lib/chat/memory-toast";
import { TO_REVIEW_HREF } from "../../lib/chat/learn-api";
import type { ProposalsApi } from "../../lib/memory/proposals-api";
import type { Candidate, ReviewApi } from "../../lib/memory/review-api";
import { visible } from "../../lib/security/visible";
import { draftError } from "../memory/item-fields";
import { useNavigate } from "../shell/use-navigate";
import { Button } from "../ui/button";
import { chatPortalContainer } from "../ui/chat-portal";

/** What one Save did, for the line the composer shows afterwards. */
export interface ReviewOutcome {
  readonly saved: number;
  readonly proposed: number;
  readonly discarded: number;
}

interface Row {
  readonly statement: string;
  readonly destination: Destination;
  readonly error: string | null;
  readonly done: boolean;
}

/** "1 memory saved, 1 discarded." */
export function outcomeText(o: ReviewOutcome): string {
  const parts = [
    o.saved > 0 ? `${o.saved === 1 ? "1 memory" : `${o.saved} memories`} saved` : null,
    o.proposed > 0 ? `${o.proposed} proposed to the Workspace's curators` : null,
    o.discarded > 0 ? `${o.discarded} discarded` : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return "";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * Review now (KOBE-900): the candidates of one learning pass in a dialog over the chat, without
 * leaving it. Each candidate's text is editable as in To review, and goes to a place To review
 * allows ({@link destinationsFor}: Only in this workspace, All my workspaces, Workspace memories)
 * or is discarded. Save applies every choice with To review's own calls (save, dismiss, and
 * propose for a Workspace memory from someone who doesn't curate); the server checks each again.
 * A refusal stays on its candidate with the server's words; Open To review has the full cards
 * (evidence, project notes, Site proposals, Save anyway).
 */
export function MemoryReviewDialog({
  threadId,
  candidates,
  canCurateWorkspace,
  api,
  proposalsApi,
  onClose,
}: {
  readonly threadId: string;
  readonly candidates: readonly Candidate[];
  readonly canCurateWorkspace: boolean;
  readonly api: Pick<ReviewApi, "save" | "dismiss">;
  readonly proposalsApi: Pick<ProposalsApi, "propose">;
  /** Closed; `outcome` when Save handled every candidate. */
  readonly onClose: (outcome: ReviewOutcome | null) => void;
}) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ReadonlyMap<string, Row>>(
    () =>
      new Map(
        candidates.map((c) => [
          c.id,
          {
            statement: c.statement,
            destination: defaultDestination(c, canCurateWorkspace),
            error: null,
            done: false,
          },
        ]),
      ),
  );
  const [busy, setBusy] = useState(false);
  const update = (id: string, change: Partial<Row>) =>
    setRows((m) => {
      const row = m.get(id);
      return row ? new Map(m).set(id, { ...row, ...change }) : m;
    });

  async function apply(c: Candidate, row: Row): Promise<keyof ReviewOutcome | string> {
    if (row.destination === "discard") {
      const res = await api.dismiss(c.id);
      return res.ok ? "discarded" : res.error.message;
    }
    const bad = draftError({ statement: row.statement, kind: c.kind, tags: "" });
    if (bad) return bad;
    const statement = row.statement === c.statement ? {} : { statement: row.statement };
    if (row.destination === "team" && !canCurateWorkspace) {
      const res = await proposalsApi.propose(c.id, statement);
      return res.ok ? "proposed" : res.error.message;
    }
    const res = await api.save(c.id, {
      ...statement,
      ...(row.destination === c.scope && row.destination !== "portable"
        ? {}
        : { scope: row.destination }),
      ...(c.targetChanged && c.target ? { targetVersion: c.target.version } : {}),
    });
    return res.ok ? "saved" : res.error.message;
  }

  async function save() {
    setBusy(true);
    const outcome = { saved: 0, proposed: 0, discarded: 0 };
    let failed = false;
    for (const c of candidates) {
      const row = rows.get(c.id);
      if (!row || row.done) continue;
      const result = await apply(c, row);
      if (result === "saved" || result === "proposed" || result === "discarded") {
        outcome[result] += 1;
        update(c.id, { done: true, error: null });
      } else {
        failed = true;
        update(c.id, { error: result });
      }
    }
    setBusy(false);
    if (outcome.saved + outcome.proposed + outcome.discarded > 0) announceReviewChanged(threadId);
    if (!failed) onClose(outcome);
  }

  const open = candidates.filter((c) => rows.get(c.id)?.done !== true);
  return (
    <Dialog.Root open onOpenChange={(next) => (next ? undefined : onClose(null))}>
      <Dialog.Portal container={chatPortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" data-kaiju-portal />
        <Dialog.Content
          data-kaiju-portal
          data-kaiju-memory-review=""
          className="bg-background text-foreground fixed top-1/2 left-1/2 z-50 flex max-h-[min(40rem,calc(100vh-2rem))] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border p-5 shadow-lg"
          onCloseAutoFocus={(e) => {
            const composer = document.getElementById("kaiju-composer");
            if (!composer) return;
            e.preventDefault();
            composer.focus();
          }}
        >
          <Dialog.Title className="m-0 text-base font-semibold">Review new memories</Dialog.Title>
          <Dialog.Description className="text-muted-foreground m-0 text-sm">
            Kaiju found these in this conversation. Edit the text if needed and choose where to keep
            each one. Nothing is saved until you choose Save.
          </Dialog.Description>
          <ul aria-label="New memories" className="m-0 flex list-none flex-col gap-3 p-0">
            {open.map((c, i) => {
              const row = rows.get(c.id);
              return row ? (
                <li key={c.id}>
                  <CandidateRow
                    index={i + 1}
                    candidate={c}
                    row={row}
                    canCurateWorkspace={canCurateWorkspace}
                    disabled={busy}
                    onChange={(change) => update(c.id, change)}
                  />
                </li>
              ) : null;
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="link"
              className="me-auto px-0"
              onClick={() => {
                onClose(null);
                navigate(TO_REVIEW_HREF);
              }}
            >
              Open To review
            </Button>
            <Dialog.Close asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Later
              </Button>
            </Dialog.Close>
            <Button type="button" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CandidateRow({
  index,
  candidate,
  row,
  canCurateWorkspace,
  disabled,
  onChange,
}: {
  readonly index: number;
  readonly candidate: Candidate;
  readonly row: Row;
  readonly canCurateWorkspace: boolean;
  readonly disabled: boolean;
  readonly onChange: (change: Partial<Row>) => void;
}) {
  const id = useId();
  const options = destinationsFor(candidate, canCurateWorkspace);
  const chosen = options.find((o) => o.value === row.destination);
  return (
    <fieldset className="m-0 flex flex-col gap-2 rounded-md border p-3" disabled={disabled}>
      <legend className="px-1 text-sm font-medium">{`Memory ${index}`}</legend>
      <label htmlFor={`${id}-text`} className="sr-only">
        {`Text of memory ${index}`}
      </label>
      <textarea
        id={`${id}-text`}
        value={row.statement}
        rows={2}
        disabled={row.destination === "discard"}
        onChange={(e) => onChange({ statement: e.target.value, error: null })}
        className="border-input bg-background w-full resize-y rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]"
      />
      <div
        role="radiogroup"
        aria-label={`Where to keep memory ${index}`}
        className="flex flex-wrap gap-x-4 gap-y-1"
      >
        {options.map((o) => (
          <label key={o.value} className="inline-flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={`${id}-dest`}
              value={o.value}
              checked={row.destination === o.value}
              onChange={() => onChange({ destination: o.value, error: null })}
            />
            {o.label}
          </label>
        ))}
      </div>
      {row.destination === "portable" && (
        <p className="text-muted-foreground m-0 text-xs">
          Kaiju will use this preference in every workspace you belong to.
        </p>
      )}
      {chosen?.proposes === true && (
        <p className="text-muted-foreground m-0 text-xs">
          Only Team admins and memory stewards save Workspace memories: Save proposes it to them.
        </p>
      )}
      {candidate.target !== null && (
        <p className="text-muted-foreground m-0 text-xs [overflow-wrap:anywhere]">
          {`Changes a memory you already have: ${visible(candidate.target.statement)}`}
        </p>
      )}
      {row.error !== null && (
        <p role="alert" className="text-destructive m-0 text-sm">
          {row.error}
        </p>
      )}
    </fieldset>
  );
}
