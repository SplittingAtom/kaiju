"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  ASK_INSTRUCTION_MAX_CHARS,
  failingCasesOf,
  improveRequest,
  selectionRequest,
  type DraftRef,
  type ScorecardDetails,
} from "../../../lib/skills/ask-kaiju";
import { Button, Field, Textarea } from "../../ui/console";
import { ActionError } from "./action-error";

/**
 * The builder's way to the conversation's agent (KOBE-964, spec skill-builder SB-13): a request
 * goes into the conversation's composer, marked as from the skill builder, for the member to
 * check and send (never sent by itself, as an app's message). False when no composer took it.
 */
export type Ask = (text: string) => boolean;

export const ASK_SENT =
  "The request is in the chat box: check it, then send it. Kaiju's changes show here as a revision with a diff and Undo.";
const NO_COMPOSER: ApiError = {
  status: 0,
  code: "no_composer",
  message:
    "The chat box of this conversation isn't available (open the conversation, or you can only read it), or the request is too long.",
};

/** The text selected in a file's editor (a textarea or input inside the Files pane). */
export interface FileSelection {
  readonly path: string;
  readonly text: string;
}

/** Reads the selection of the file editor an `onSelect` came from (a text area, never a field). */
export function selectionIn(target: EventTarget | null): string {
  if (!(target instanceof HTMLTextAreaElement)) return "";
  const { selectionStart: start, selectionEnd: end, value } = target;
  return start === null || end === null || end <= start ? "" : value.slice(start, end);
}

/**
 * "Ask Kaiju to change this" (select and ask): select text in the file, say what should change,
 * and the scoped request (draft, file, the selected text, the instruction) goes to the chat box.
 */
export function SelectAndAsk({
  draft,
  selection,
  ask,
  request,
  emptyHint = "Select text in the file first.",
}: {
  readonly draft: DraftRef;
  readonly selection: FileSelection | null;
  readonly ask: Ask;
  /** The request to put in the chat (default: the skill draft's); the agent builder's own. */
  readonly request?: ((selection: FileSelection, instruction: string) => string) | undefined;
  /** What to do first while nothing is selected. */
  readonly emptyHint?: string;
}) {
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const has = selection !== null && selection.text.trim() !== "";
  // The selection went (its text changed): the open form would quote stale text, so it closes.
  useEffect(() => {
    if (!has) setOpen(false);
  }, [has]);

  const send = () => {
    if (!selection || instruction.trim() === "") return;
    const ok = ask(
      request
        ? request(selection, instruction)
        : selectionRequest({ draft, path: selection.path, selection: selection.text, instruction }),
    );
    if (!ok) {
      setError(NO_COMPOSER);
      return;
    }
    setError(null);
    setOpen(false);
    setInstruction("");
    setStatus(ASK_SENT);
    opener.current?.focus();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={opener}
          size="sm"
          aria-disabled={!has}
          aria-describedby={hintId}
          aria-expanded={open}
          onClick={() => {
            // Reachable (aria-disabled), so a keyboard user hears the hint; does nothing yet.
            if (!has) return;
            setStatus("");
            setOpen(true);
          }}
        >
          Ask Kaiju to change this
        </Button>
        <span id={hintId} className="text-sm text-console-muted">
          {has
            ? `${selection.text.length.toLocaleString()} characters of ${selection.path} selected.`
            : emptyHint}
        </span>
      </div>
      {open && has && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <Field label="What should change?">
            <Textarea
              ref={field}
              rows={3}
              maxLength={ASK_INSTRUCTION_MAX_CHARS}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={instruction.trim() === ""}>
              Put the request in the chat
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setOpen(false);
                opener.current?.focus();
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <ActionError error={error} />}
      <p role="status" className="m-0 text-sm">
        {status}
      </p>
    </div>
  );
}

/**
 * "Improve from failures" under an eval's scorecard: the failing cases and why, as a request for
 * the agent to propose edits (each lands as a revision with a diff and Undo).
 */
export function ImproveFromFailures({
  draft,
  card,
  ask,
  of,
  ranOnRev,
  draftRev,
}: {
  readonly draft: DraftRef;
  readonly card: ScorecardDetails;
  readonly ask: Ask;
  /** Which eval this is ("revision 3", "version 2"). */
  readonly of: string;
  /** The draft revision it ran on; null for a saved version's eval. */
  readonly ranOnRev: number | null;
  readonly draftRev: number;
}) {
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState("");
  const failing = failingCasesOf(card);
  const older = ranOnRev === null || ranOnRev < draftRev;
  return (
    <div className="mt-2 flex flex-col gap-1">
      {failing.length > 0 && (
        <div>
          <Button
            size="sm"
            onClick={() => {
              if (!ask(improveRequest({ draft, failing, of }))) {
                setError(NO_COMPOSER);
                return;
              }
              setError(null);
              setStatus(ASK_SENT);
            }}
          >
            Improve from failures
          </Button>{" "}
          <span className="text-sm text-console-muted">
            {failing.length} {failing.length === 1 ? "case" : "cases"} failed in the eval of {of}.
          </span>
          {older && (
            <p className="m-0 mt-1 text-sm">
              {ranOnRev === null
                ? `This eval ran on saved ${of}, not on this draft: the draft may differ.`
                : `This eval ran on revision ${ranOnRev}; the draft is now at revision ${draftRev}. Run evals again to check the current draft first, or improve from these results.`}
            </p>
          )}
        </div>
      )}
      {error && <ActionError error={error} />}
      <p role="status" className="m-0 text-sm">
        {status}
      </p>
    </div>
  );
}
